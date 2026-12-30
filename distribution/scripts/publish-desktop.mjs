/** Publish verified CI assets. Promotion consumes the signed candidate without invoking a build. */
import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { stagePlatformFeeds, verifyMacFeed, verifyPluginInventory } from './desktop-inventory.mjs'
import { catalogIcons, pendingRegistryTags, pluginReleaseTrack } from './release-packages.mjs'
import { openQiniuStore } from '../../apps/desktop/scripts/zerowall-qiniu-store.mjs'
import { stageStableRelease, promoteStableRelease } from '../../apps/desktop/scripts/publish-zerowall-stable.ts'
import { verifyDesktopUpdateIndex } from '../../apps/desktop/src/signed-update-index.ts'

const env = process.env
const repo = 'ccfwwm/zerowallscience'
const tag = env.RC_TAG
const mode = env.OPERATION
const dir = resolve('.artifacts/release')
const read = async path => JSON.parse(await readFile(path, 'utf8'))
const { version } = await read('apps/desktop/package.json')
const { version: dsh } = await read('package.json')
const track = pluginReleaseTrack(dsh)
const catalog = await readFile(track.index)
const icons = await catalogIcons(process.cwd(), JSON.parse(catalog.toString('utf8')).plugins)
const releaseNotes = (await readFile('distribution/release-notes/' + version + '.txt', 'utf8')).trim()
if (!releaseNotes) throw new Error('Missing Desktop release notes for ' + version)
const stable = 'v' + version
const trust = await read('apps/desktop/config/zerowall-resource-public-key.json')
const targets = ['win-x64', 'linux-x64', 'mac-arm64', 'mac-x64']
if (env.GITHUB_REPOSITORY !== repo || env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
  || !['candidate', 'promote'].includes(mode) || !tag?.startsWith(stable + '-rc.') || !/^v9\.\d+\.\d+-rc\.[1-9]\d*$/.test(tag)) {
  throw new Error('Expected the main-branch release workflow and a matching release candidate')
}
const privateKey = env.ZEROWALL_APP_UPDATE_PRIVATE_KEY?.replaceAll('\\n', '\n')
const key = createPrivateKey(privateKey)
if (key.asymmetricKeyType !== 'ed25519' || !createPublicKey(key).equals(createPublicKey(trust.publicKey))) {
  throw new Error('Release key does not match the installed stable-4 trust key. No release changes made.')
}
const store = await openQiniuStore(env)
if (store.base !== 'https://zerowall.chengxunkeji.cn') throw new Error('Unexpected release origin')
const gh = (...args) => execFileSync('gh', ['release', ...args, '--repo', repo], { encoding: 'utf8' })
const signed = payload => ({ keyId: trust.keyId, payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), key).toString('base64') })
const file = name => join(dir, name)
async function digest(name, algorithm = 'sha256', format = 'hex') {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file(name))) hash.update(chunk)
  return hash.digest(format)
}
async function upload(name, key, mutable = false) {
  const asset = { path: file(name), key, ...(mutable ? { cacheControl: 'public,max-age=60,must-revalidate' } : {}) }
  await store.upload(asset, mutable)
  if (mutable) await store.refresh([key])
  await store.verify(asset)
}
async function githubRelease(id, names, preview) {
  const notes = 'ZeroWall Science ' + version + (preview ? ' 候选版' : '') +
    '\n\n' + releaseNotes
  gh('create', id, '--target', env.GITHUB_SHA, '--draft', '--title', 'ZeroWall Science ' + id, '--notes', notes,
    ...(preview ? ['--prerelease'] : []))
  for (const name of names) gh('upload', id, file(name))
  const assets = JSON.parse(gh('view', id, '--json', 'assets')).assets
  for (const name of names) {
    if (assets.find(asset => asset.name === name)?.digest !== 'sha256:' + await digest(name)) throw new Error('GitHub digest mismatch ' + name)
  }
  gh('edit', id, '--draft=false', ...(preview ? ['--prerelease'] : ['--latest']))
}
const candidatePrefix = 'candidates/' + tag + '/'
const manifest = 'release-index.json'
await mkdir(dir, { recursive: true })
if (mode === 'promote') {
  const release = JSON.parse(gh('view', tag, '--json', 'isDraft,isPrerelease,publishedAt'))
  const age = Date.now() - Date.parse(release.publishedAt)
  if (release.isDraft || !release.isPrerelease || !Number.isFinite(age) || age < 48 * 3600_000) throw new Error('Candidate must be live for 48 hours')
  gh('download', tag, '--dir', dir)
  const evidence = await read(file('acceptance.json'))
  if (!/^[a-f0-9]{64}$/.test(env.ACCEPTANCE) || env.ACCEPTANCE !== env.APPROVED_ACCEPTANCE
    || env.ACCEPTANCE !== await digest('acceptance.json') || evidence.commit !== env.GITHUB_SHA || evidence.tag !== tag
    || evidence.releaseIndex !== await digest(manifest)
    || [...targets, 'windows-8', 'windows-9.1.14-host-9.1.15', 'offline', 'unicode', 'rollback', 'data', 'research', 'models']
      .some(scenario => evidence.passed?.[scenario] !== true)) throw new Error('Missing approved installation and recovery evidence')
}
const installer = target => 'zerowall-science-' + version + '-' + target + (target === 'win-x64' ? '.exe' : '.AppImage')
const archives = (await read(file('manifest.json'))).packages
const releaseDate = (await stat(file(installer('win-x64')))).mtime.toISOString()
verifyPluginInventory(archives, await read('apps/desktop-host/package.json'))
const inventory = new Map()
const names = ['manifest.json', 'installed-validation.json', installer('win-x64'), installer('win-x64') + '.blockmap',
  installer('win-x64') + '.plugins.json', installer('linux-x64'), ...targets.map(t => t + '.json')]
for (const target of targets) {
  const info = await read(file(target + '.json'))
  if (info.target !== target || info.commit !== env.GITHUB_SHA || info.version !== version || info.dsh !== dsh
    || !Number.isInteger(info.hostProtocol) || !/^\d+$/.test(info.abi) || !Object.keys(info.plugins).length) throw new Error('Invalid ' + target)
  inventory.set(target, info)
  if (target.startsWith('mac-')) {
    const base = 'zerowall-science-' + version + '-' + target
    const feed = 'stable-' + target + '.yml'
    const binaries = ['dmg', 'zip', 'zip.blockmap'].map(ext => base + '.' + ext)
    verifyMacFeed(info, await readFile(file(feed), 'utf8'),
      (await stat(file(base + '.zip'))).size, await digest(base + '.zip', 'sha512', 'base64'))
    names.push(...binaries, feed)
  }
}
for (const item of archives) {
  if (!/^@zerowall\/[a-z0-9-]+$/.test(item.name)
    || item.file !== item.name.slice(1).replace('/', '-') + '-' + item.version + '.tgz'
    || 'sha512-' + await digest(item.file, 'sha512', 'base64') !== item.integrity) throw new Error('Plugin archive mismatch')
  names.push(item.file)
}
if (mode === 'candidate') {
  const files = {}
  for (const name of names) files[name] = await digest(name)
  await writeFile(file(manifest), JSON.stringify(signed({ tag, commit: env.GITHUB_SHA, files })) + '\n')
  for (const name of [...names, manifest]) await upload(name, candidatePrefix + name)
  await githubRelease(tag, [...names, manifest], true)
} else {
  const index = await read(file(manifest))
  if (index.keyId !== trust.keyId || index.payload.tag !== tag || index.payload.commit !== env.GITHUB_SHA
    || !verify(null, Buffer.from(JSON.stringify(index.payload)), trust.publicKey, Buffer.from(index.signature, 'base64'))) {
    throw new Error('Invalid candidate signature or build identity')
  }
  for (const name of names) {
    if (await digest(name) !== index.payload.files[name]) throw new Error('Candidate asset changed ' + name)
    await store.verify({ path: file(name), key: candidatePrefix + name })
  }
  const prefix = 'stable/releases/' + version + '/'
  const record = await stageStableRelease(file(installer('win-x64')), version, store, resolve('.artifacts/records'),
    { privateKey, keyId: trust.keyId }, undefined, releaseNotes)
  await upload(installer('linux-x64'), prefix + installer('linux-x64'))
  const pointers = []
  for (const target of ['win-x64', 'linux-x64']) {
    const name = installer(target)
    const info = await read(file(target + '.json'))
    const envelope = signed({ ...info, schema: 2, platform: target, channel: 'stable', releaseDate,
      releaseNotes, installer: { url: store.base + '/' + prefix + name,
        mirror: 'https://github.com/' + repo + '/releases/download/' + stable + '/' + name,
        bytes: (await stat(file(name))).size, sha256: await digest(name), sha512: await digest(name, 'sha512', 'base64') } })
    verifyDesktopUpdateIndex(envelope, trust, target)
    const filename = 'update-' + target + '.json'
    await writeFile(file(filename), JSON.stringify(envelope) + '\n')
    await upload(filename, prefix + filename)
    pointers.push([filename, 'stable/updates/v2/' + target + '.json'])
  }
  pointers.push(...await stagePlatformFeeds({
    inventory, version, commit: env.GITHUB_SHA, files: index.payload.files, releaseDate, releaseNotes,
    size: async name => (await stat(file(name))).size,
    sha512: name => digest(name, 'sha512', 'base64'),
    write: (name, data) => writeFile(file(name), data), upload,
  }))
  const npm = args => execFileSync('npm', args, { encoding: 'utf8', env: { ...env, NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org' } })
  for (const item of archives) {
    const response = await fetch('https://registry.npmjs.org/' + encodeURIComponent(item.name) + '/' + item.version)
    if (response.status === 404) npm(['publish', file(item.file), '--access', 'public', '--tag', track.tag, '--ignore-scripts'])
    else if (!response.ok || (await response.json()).dist?.integrity !== item.integrity) throw new Error('npm version collision ' + item.name)
    if (npm(['view', item.name + '@' + item.version, 'dist.integrity']).trim() !== item.integrity) throw new Error('npm digest mismatch')
  }
  for (const item of archives) {
    const readTags = () => JSON.parse(npm(['view', item.name, 'dist-tags', '--json', '--prefer-online']))
    for (const tag of pendingRegistryTags(track.tag, item.version, readTags())) {
      npm(['dist-tag', 'add', item.name + '@' + item.version, tag])
    }
    if (pendingRegistryTags(track.tag, item.version, readTags()).length) throw new Error('Registry tag mismatch ' + item.name)
  }
  for (const [icon, bytes] of icons) {
    await mkdir(file('icons'), { recursive: true })
    await writeFile(file(icon), bytes)
    await upload(icon, track.prefix + icon)
  }
  await githubRelease(stable, [...new Set([...names, manifest, ...pointers.map(([name]) => name)])], false)
  await writeFile(file('plugins.json'), catalog)
  await upload('plugins.json', track.prefix + 'plugins.json', true)
  for (const [name, path] of pointers) await upload(name, path, true)
  await promoteStableRelease(record, store)
}
