import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gt, parse } from 'semver'
import { RETIRED_DESKTOP_PLUGINS as retiredPackages } from '../../packages/util/official-bundles/src/bundles.ts'

export { retiredPackages }

/**
 * Select one catalog for validation and stable publication, including prerelease builds of DSH.
 * @param {string} version - Packaged Harness version.
 * @returns {{ tag: string, index: string, prefix: string }} Registry tag, checked-in catalog and remote directory.
 */
export function pluginReleaseTrack(version) {
  const parsed = parse(version)
  if (!parsed) throw new Error('Invalid Harness version for the plugin catalog')
  const tag = 'dsh-' + parsed.major + '.' + parsed.minor
  return { tag, index: 'market/' + tag + '/index.json', prefix: 'stable/catalog/' + tag + '/' }
}

/**
 * Require public access to the packaged plugin versions before switching Desktop feeds.
 * @param {string} catalogUrl - HTTPS market URL for this Harness series.
 * @param {object} host - Validated Desktop Host manifest including shared services.
 * @param {Array<{name: string, integrity: string}>} archives - Verified npm archives, empty during Desktop-only promotion.
 * @param {typeof fetch} request - Anonymous HTTP client.
 * @returns {Promise<void>} Resolves after the catalog and all exact npm metadata pass.
 */
export async function verifyPublishedPlugins(catalogUrl, host, archives, request = fetch) {
  const read = async url => {
    const response = await request(url, { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(30_000) })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    return response.json()
  }
  const pins = { ...host.dependencies, ...host.optionalDependencies }
  const expected = new Map(archives.map(item => [item.name, item.integrity]))
  const checks = new Map()
  checks.set(catalogUrl, async () => {
    const catalog = await read(catalogUrl)
    if (catalog?.format !== 1 || !Array.isArray(catalog.plugins)) throw new Error('Invalid public plugin catalog')
    for (const name of host.dsh.installation.profileOverrides) {
      if (!name.startsWith('@zerowall/')) continue
      const rows = catalog.plugins.filter(row => row.name === name)
      if (rows.length !== 1 || !rows[0].versions?.some(item => item.version === pins[name] && item.source?.type === 'npm')) {
        throw new Error('Expected one catalog entry offering ' + name + '@' + pins[name] + ' through npm')
      }
    }
  })
  for (const [name, version] of Object.entries(pins)) {
    if (!name.startsWith('@zerowall/')) continue
    checks.set(name + '@' + version, async () => {
      const item = await read('https://registry.npmjs.org/' + encodeURIComponent(name) + '/' + version)
      if (item?.name !== name || item.version !== version || !item.dist?.integrity
        || (archives.length && item.dist.integrity !== expected.get(name))) throw new Error('npm identity or integrity mismatch')
    })
  }
  const failures = await Promise.all([...checks].map(async ([label, verify]) => {
    try {
      await verify()
    } catch (error) {
      return label + ' (' + error.message + ')'
    }
  }))
  if (failures.some(Boolean)) throw new Error('Desktop feeds unchanged. Repair public plugin distribution and retry: ' + failures.filter(Boolean).join(', '))
}

/**
 * Plan stable registry tags without moving an existing tag to an older version.
 * @param {string} series - Harness compatibility tag.
 * @param {string} version - Verified npm package version.
 * @param {Record<string, string>} tags - Current npm distribution tags.
 * @returns {string[]} Tags to add after checking the package integrity.
 */
export function pendingRegistryTags(series, version, tags) {
  return [series, 'latest'].filter(tag => {
    const current = tags[tag]
    if (current && gt(current, version)) throw new Error('Registry tag points to a newer version: ' + tag)
    return current !== version
  })
}

/**
 * Resolve the immutable icon files referenced by the desktop catalog.
 * @param {string} root - Repository directory.
 * @param {Array<{icon?: string}>} plugins - Published catalog rows.
 * @returns {Promise<Map<string, Buffer>>} Relative names and verified file contents.
 */
export async function catalogIcons(root, plugins) {
  const icons = new Map()
  for (const { icon } of plugins) {
    if (icon === undefined || icons.has(icon)) continue
    if (!/^icons\/[a-f0-9]{16}\.png$/.test(icon)) throw new Error('Invalid catalog icon path')
    const bytes = await readFile(join(root, 'market', icon))
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    if (icon !== 'icons/' + hash + '.png') throw new Error('Catalog icon digest mismatch for ' + icon)
    icons.set(icon, bytes)
  }
  return icons
}

/**
 * Enumerate the same live package roots for release validation and archive creation.
 * @param {string} root - Repository directory.
 * @returns {Promise<string[]>} Plugin directories followed by their Science bundle.
 */
export async function releasePackageDirectories(root) {
  const plugins = join(root, 'distribution', 'plugins')
  const entries = await readdir(plugins, { withFileTypes: true })
  // Older checkouts can still have ignored build outputs in retired plugin directories.
  const directories = entries
    .filter(entry => entry.isDirectory() && !retiredPackages.has(entry.name) && !retiredPackages.has('@zerowall/' + entry.name))
    .map(entry => join(plugins, entry.name))
  return [...directories, join(root, 'distribution', 'science')]
}
