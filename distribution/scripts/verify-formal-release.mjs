/** Verify the complete formal ZeroWall package closure without touching the registry. */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assertMinimumCompatibility } from './plugin-compatibility.mjs'

const root = new URL('../..', import.meta.url).pathname.replace(/^\/(?:[A-Za-z]:)/u, match => match.slice(1))
const pluginRoot = join(root, 'distribution', 'plugins')
const desktop = JSON.parse(await readFile(join(root, 'apps/desktop/package.json'), 'utf8'))
const host = JSON.parse(await readFile(join(root, 'apps/desktop-host/package.json'), 'utf8'))
const science = JSON.parse(await readFile(join(root, 'distribution/science/package.json'), 'utf8'))
const release = JSON.parse(await readFile(join(root, 'apps/desktop/config/zerowall-release.json'), 'utf8'))
const dsh = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version
if (host.version !== dsh || release.hostRuntime.version !== desktop.version) throw new Error('Desktop release versions disagree')
const pins = { ...host.dependencies, ...host.optionalDependencies }
const formalVersions = new Map(Object.entries(pins).filter(([name]) => name.startsWith('@zerowall/')))
if (desktop.devDependencies[science.name] !== science.version || pins[science.name] !== science.version) throw new Error('Science version mismatch')
for (const name of ['dsh-wechat', '@zerowall/dsh-plugin-online-catalog']) {
  if (pins[name] || science.zerowall.defaultBundles.includes(name) || science.peerDependencies[name]) throw new Error('Retired plugin ' + name)
}
const directories = await readdir(pluginRoot, { withFileTypes: true })
const packagePaths = []
for (const directory of directories) {
  if (directory.isDirectory() && directory.name !== 'dsh-plugin-online-catalog') packagePaths.push(join(pluginRoot, directory.name, 'package.json'))
}
packagePaths.push(join(root, 'distribution', 'science', 'package.json'))

const packages = []
for (const path of packagePaths) {
  const source = JSON.parse(await readFile(path, 'utf8'))
  if (source.engines.dsh !== '>=' + dsh) throw new Error(source.name + ' DSH mismatch')
  if (typeof source.name !== 'string' || !source.name.startsWith('@zerowall/')) continue
  assertMinimumCompatibility(source)
  if (source.version !== formalVersions.get(source.name) || source.publishConfig?.tag !== 'latest') {
    throw new Error(`${source.name} must use its declared formal release on latest`)
  }
  if (source.zerowall?.profiles?.includes('preview')) {
    throw new Error(`${source.name} must not declare preview as a release profile`)
  }
  for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, version] of Object.entries(source[section] ?? {})) {
      if (name.startsWith('@zerowall/') && !/^\d+\.\d+\.\d+$/u.test(version.replace(/^>=/u, ''))) throw new Error(`${source.name} has ${name}@${version}`)
    }
  }
  const manifestPath = join(path, '..', 'zerowall.plugin.json')
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    assertMinimumCompatibility(manifest)
    if (manifest.version !== formalVersions.get(source.name)) throw new Error(`${source.name} plugin manifest has an unexpected formal version`)
    if (manifest.profiles?.includes('preview')) throw new Error(`${source.name} plugin metadata declares a preview release profile`)
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error && error.code === 'ENOENT')) throw error
  }
  packages.push(source.name)
}
if (packages.length !== formalVersions.size || new Set(packages).size !== packages.length) throw new Error('Incomplete plugin set')
const market = JSON.parse(await readFile(join(root, 'market/dsh-0.3/index.json'), 'utf8'))
const expected = new Set(host.dsh.installation.profileOverrides)
for (const plugin of market.plugins) {
  const entry = plugin.versions[0]
  if (plugin.versions.length > 1) {
    for (const locale of ['en', 'zh']) {
      const note = entry.releaseNotes?.[locale]
      if (typeof note !== 'string' || !note.trim()) throw new Error('Missing ' + locale + ' release notes for ' + plugin.name)
    }
    if (plugin.versions.slice(1).some(previous => previous.publishTimestamp > entry.publishTimestamp)) {
      throw new Error('Release timestamp predates an earlier version of ' + plugin.name)
    }
  }
  if (!expected.delete(plugin.name) || entry.version !== pins[plugin.name] || entry.engines.dsh !== '>=' + dsh) {
    throw new Error('Catalog mismatch for ' + plugin.name)
  }
}
if (expected.size) throw new Error('Missing catalog entries ' + [...expected].join(', '))
console.log('Verified ' + packages.length + ' ZeroWall packages on DSH ' + dsh)
