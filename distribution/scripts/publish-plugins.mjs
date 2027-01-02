/** Publish one validated ZeroWall archive set independently of the desktop update feeds. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { satisfies } from 'semver'
import { packedManifest } from '../../scripts/release/tarball.ts'
import { verifyPluginInventory } from './desktop-inventory.mjs'
import { catalogIcons, pendingRegistryTags, pluginReleaseTrack, verifyPublishedPlugins } from './release-packages.mjs'
import { openQiniuStore } from '../../apps/desktop/scripts/zerowall-qiniu-store.mjs'

const registry = 'https://registry.npmjs.org/'
const origin = 'https://zerowall.chengxunkeji.cn'
const read = async file => JSON.parse(await readFile(file, 'utf8'))

/**
 * Order owned runtime dependencies and peers before their consumers.
 * @param {object[]} packages - Validated package manifests and corresponding archive paths.
 * @returns {object[]} One entry per package, with the Science bundle last.
 */
export function publicationOrder(packages) {
  const remaining = new Map(packages.map(item => [item.name, item]))
  const ordered = []
  const visiting = new Set()
  function visit(item) {
    if (!remaining.has(item.name)) return
    if (visiting.has(item.name)) throw new Error('Circular ZeroWall dependency at ' + item.name)
    visiting.add(item.name)
    for (const section of [item.dependencies, item.optionalDependencies, item.peerDependencies]) {
      for (const [name, range] of Object.entries(section ?? {})) {
        if (!name.startsWith('@zerowall/')) continue
        const target = packages.find(pkg => pkg.name === name)
        if (!target || !satisfies(target.version, range)) throw new Error('Missing dependency ' + name + '@' + range)
        visit(target)
      }
    }
    visiting.delete(item.name)
    remaining.delete(item.name)
    ordered.push(item)
  }
  for (const item of packages) visit(item)
  return ordered
}

const interruptedReads = new Set(['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'])

/**
 * Retry interrupted public metadata reads within the caller's deadline. The caller validates every response.
 * @param {string} url - Public registry, catalog or stable version URL.
 * @param {RequestInit} options - GET settings and overall timeout.
 * @param {object} transport - Request and backoff functions.
 * @returns {Promise<Response>} Response for normal status, version and integrity checks.
 */
export async function fetchReleaseMetadata(url, options, { request = fetch, wait = delay } = {}) {
  if ((options.method && options.method !== 'GET') || options.body != null) throw new Error('Expected a metadata GET')
  const { signal } = options
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted()
    try {
      const response = await request(url, options)
      if (attempt === 5 || ![408, 502, 503, 504].includes(response.status)) return response
      await response.body?.cancel()
    } catch (error) {
      const code = error.cause?.code ?? error.code
      if (signal?.aborted || !interruptedReads.has(code)) throw error
      if (attempt === 5) throw new Error('Metadata read failed for ' + new URL(url).hostname + ' after five attempts: ' + code)
    }
    await wait(500 * 2 ** (attempt - 1), undefined, { signal })
  }
}

async function metadata(name) {
  const response = await fetchReleaseMetadata(registry + encodeURIComponent(name), {
    cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error('Cannot read npm package ' + name + ' (HTTP ' + response.status + ')')
  const body = await response.json()
  if (body.name !== name || !body.versions || !body['dist-tags']) throw new Error('Invalid registry metadata for ' + name)
  return body
}

function npm(args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:QINIU_|ZEROWALL_APP_UPDATE_PRIVATE_KEY$|GH_TOKEN$|GITHUB_TOKEN$)/.test(key)))
  execFileSync('npm', [...args, '--registry=' + registry, '--ignore-scripts', '--loglevel=warn'], { env, stdio: 'inherit' })
}

/**
 * Check every existing digest and tag before the first write. Retries reuse matching immutable versions.
 * @param {object[]} ordered - Checked archives in dependency order.
 * @param {string} tag - DSH series tag.
 * @param {object} options - Anonymous metadata reader, npm CLI and wait function.
 * @returns {Promise<void>} Resolves after the registry serves both release tags and every digest.
 */
export async function publishRegistry(ordered, tag, { lookup = metadata, run = npm, wait = delay } = {}) {
  async function inspect(item) {
    const data = await lookup(item.name)
    const version = data.versions[item.version]
    if (version && (version.name !== item.name || version.version !== item.version || version.dist?.integrity !== item.integrity)) {
      throw new Error('npm version collision ' + item.name + '@' + item.version)
    }
    return { exists: Boolean(version), pending: pendingRegistryTags(tag, item.version, data['dist-tags']) }
  }
  async function confirmAll(requireTags) {
    let pending = ordered
    for (let attempt = 0; attempt <= 60; attempt++) {
      if (attempt) await wait(30_000)
      const states = await Promise.all(pending.map(inspect))
      pending = pending.filter((_, index) => !states[index].exists || (requireTags && states[index].pending.length))
      if (!pending.length) return
      if (attempt % 2 === 0) console.log('Waiting for npm ' + (requireTags ? 'tags' : 'scanning') + ': ' + pending.map(item => item.name).join(', '))
    }
    throw new Error('npm has not confirmed ' + pending.map(item => item.name + '@' + item.version).join(', ') + '. Check the registry before retrying with the same archives.')
  }
  const initial = await Promise.all(ordered.map(inspect))
  for (const [index, item] of ordered.entries()) {
    if (initial[index].exists) continue
    console.log('Publishing ' + item.name + '@' + item.version)
    await run(['publish', item.archive, '--access', 'public', '--tag', tag])
  }
  await confirmAll(false)
  for (const item of ordered) {
    const state = await inspect(item)
    if (!state.exists) throw new Error('npm version unavailable before tagging ' + item.name)
    for (const pending of state.pending) await run(['dist-tag', 'add', item.name + '@' + item.version, pending])
  }
  await confirmAll(true)
  console.log('Verified npm digests and tags for ' + ordered.length + ' packages')
}

/**
 * Bind the npm source link to the repository that signs the release and the owning package directory.
 * @param {object} manifest - Source or packed ZeroWall package manifest.
 */
export function verifyPluginRepository({ name, repository }) {
  const directory = name === '@zerowall/dsh-bundle-science' ? 'distribution/science' : 'distribution/plugins/' + name.split('/')[1]
  if (repository?.type !== 'git' || repository.url !== 'git+https://github.com/ccfwwm/zerowallscience.git' ||
    repository.directory !== directory) throw new Error('Wrong GitHub source for npm trusted publishing: ' + name)
}

/**
 * Validate the exact archive and isolated installation inventories before publishing.
 * @param {string} directory - Directory containing the packed and installed manifests and tarballs.
 * @param {object} host - Desktop Host manifest with exact plugin pins.
 * @returns {Promise<object[]>} Validated registry records in dependency order.
 */
export async function validatedArchives(directory, host) {
  const { packages } = await read(join(directory, 'manifest.json'))
  const installed = await read(join(directory, 'installed-validation.json'))
  verifyPluginInventory(packages, host)
  verifyPluginInventory(installed.packages, host)
  if (installed.dshVersions?.length !== 1 || installed.dshVersions[0] !== host.version) throw new Error('Isolated DSH version mismatch')
  const manifests = []
  for (const { name, version, file, integrity } of packages) {
    if (!/^@zerowall\/[a-z0-9-]+$/.test(name) || file !== name.slice(1).replace('/', '-') + '-' + version + '.tgz') {
      throw new Error('Invalid plugin archive path for ' + name)
    }
    const archive = join(directory, file)
    if ('sha512-' + createHash('sha512').update(await readFile(archive)).digest('base64') !== integrity) {
      throw new Error('Plugin archive digest mismatch for ' + name)
    }
    const manifest = packedManifest(archive)
    verifyPluginRepository(manifest)
    if (manifest.name !== name || manifest.version !== version || manifest.publishConfig?.registry !== registry ||
      manifest.publishConfig.access !== 'public' || manifest.publishConfig.tag !== 'latest' || manifest.private) {
      throw new Error('Unexpected npm package identity or destination for ' + name)
    }
    manifests.push({ ...manifest, archive, integrity })
  }
  return publicationOrder(manifests)
}

/**
 * Verify icon bytes and upload the DSH series catalog only after all icons are available.
 * @param {object} track - Local catalog index and public series prefix.
 * @param {object} store - Qiniu store for the production origin.
 * @returns {Promise<void>} Resolves after public verification.
 */
export async function publishCatalog(track, store) {
  if (store.base !== origin) throw new Error('Unexpected plugin catalog origin')
  const { plugins } = await read(track.index)
  const icons = await catalogIcons(process.cwd(), plugins)
  for (const name of icons.keys()) {
    const asset = { path: join('market', name), key: track.prefix + name }
    if (!(await store.upload(asset, false))?.sha256) await store.verify(asset)
  }
  const asset = { path: track.index, key: track.prefix + 'plugins.json', cacheControl: 'public,max-age=60,must-revalidate' }
  await store.upload(asset, true)
  await store.refresh([asset.key])
  await store.verify(asset)
}

/**
 * Confirm public registry versions and tags without using local archives or npm credentials.
 * @param {object[]} packages - Pinned names, versions and optional expected archive digests.
 * @param {string} tag - DSH series tag.
 * @param {Function} lookup - Anonymous registry reader.
 * @returns {Promise<void>} Resolves only if both tags point to the expected public bytes.
 */
export async function verifyRegistry(packages, tag, lookup = metadata) {
  const failed = []
  await Promise.all(packages.map(async ({ name, version, integrity }) => {
    const data = await lookup(name)
    const item = data.versions[version]
    if (item?.name !== name || item.version !== version || !item.dist?.integrity ||
      (integrity && item.dist.integrity !== integrity) || pendingRegistryTags(tag, version, data['dist-tags']).length) {
      failed.push(name + '@' + version)
    }
  }))
  if (failed.length) throw new Error('Missing npm versions, digests or tags: ' + failed.sort().join(', '))
}

async function main(operation) {
  const host = await read('apps/desktop-host/package.json')
  const track = pluginReleaseTrack(host.version)
  const catalog = origin + '/' + track.prefix + 'plugins.json'
  if (operation === 'status') {
    const packages = Object.entries({ ...host.dependencies, ...host.optionalDependencies })
      .filter(([name]) => name.startsWith('@zerowall/')).map(([name, version]) => ({ name, version }))
    await verifyRegistry(packages, track.tag)
    await verifyPublishedPlugins(catalog, host, [], fetchReleaseMetadata)
    console.log('Verified public catalog and npm releases for ' + packages.length + ' packages on ' + track.tag)
    return
  }
  const archives = await validatedArchives(resolve('.artifacts/zerowall-npm'), host)
  if (operation === 'check') {
    console.log('Verified publication order:', archives.map(item => item.name).join(', '))
  } else if (operation === 'npm') {
    await publishRegistry(archives, track.tag)
  } else if (operation === 'catalog') {
    const report = await read('.artifacts/zerowall-npm/registry-validation.json')
    verifyPluginInventory(report.packages, host)
    await verifyRegistry(archives, track.tag)
    const store = await openQiniuStore(process.env)
    await publishCatalog(track, store)
    await verifyPublishedPlugins(catalog, host, archives, fetchReleaseMetadata)
  } else {
    throw new Error('Expected status, check, npm or catalog')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2])
