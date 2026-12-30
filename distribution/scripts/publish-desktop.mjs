/** Publish verified CI assets. Promotion consumes the signed candidate without invoking a build. */
import { execFileSync } from 'node:child_process'
import { createHash, sign, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { load } from 'js-yaml'
import { stagePlatformFeeds, verifyMacFeed, verifyPluginInventory } from './desktop-inventory.mjs'
import { releaseSigningKey } from './release-signing.mjs'
import { candidateSource, promotionPolicy, verifyExpeditedRun } from './promotion-policy.mjs'
import { catalogIcons, pendingRegistryTags, pluginReleaseTrack } from './release-packages.mjs'
import { openQiniuStore } from '../../apps/desktop/scripts/zerowall-qiniu-store.mjs'
import { stageStableRelease, promoteStableRelease } from '../../apps/desktop/scripts/publish-zerowall-stable.ts'
import { verifyDesktopUpdateIndex } from '../../apps/desktop/src/signed-update-index.ts'

const env = process.env
const repo = 'ccfwwm/zerowallscience'
const tag = env.RC_TAG
const mode = env.OPERATION
const direct = mode === 'qiniu-9.3.1'
const dir = resolve('.artifacts/release')
const read = async path => JSON.parse(await readFile(path, 'utf8'))
const { version } = await read('apps/desktop/package.json')
const { version: dsh } = await read('package.json')
const releaseNotes = (await readFile('distribution/release-notes/' + version + '.txt', 'utf8')).trim()
if (!releaseNotes) throw new Error('Missing Desktop release notes for ' + version)
const stable = 'v' + version
const trust = await read('apps/desktop/config/zerowall-resource-public-key.json')
const targets = ['win-x64', 'linux-x64', 'mac-arm64', 'mac-x64']
if (env.GITHUB_REPOSITORY !== repo || env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
  || !(direct || ['candidate', 'promote'].includes(mode)) || !tag?.startsWith(stable + '-rc.') || !/^v9\.\d+\.\d+-rc\.[1-9]\d*$/.test(tag)) {
  throw new Error('Expected the main-branch release workflow and a matching release candidate')
}
const verifiedSources = new Map()
const store = await openQiniuStore(env, verifiedSources)
if (store.base !== 'https://zerowall.chengxunkeji.cn') throw new Error('Unexpected release origin')
const gh = (...args) => execFileSync('gh', ['release', ...args, '--repo', repo], { encoding: 'utf8' })
const api = path => JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + '/' + path], { encoding: 'utf8' }))
const signed = payload => ({ keyId: trust.keyId, payload, signature: sign(null, Buffer.from(JSON.stringify(payload)), key).toString('base64') })
const file = name => join(dir, name)
async function digest(name, algorithm = 'sha256', format = 'hex') {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file(name))) hash.update(chunk)
  return hash.digest(format)
}
async function upload(name, key, mutable = false) {
  const asset = { path: file(name), key, ...(mutable ? { cacheControl: 'public,max-age=60,must-revalidate' } : {}) }
  const existing = await store.upload(asset, mutable)
  if (!mutable && existing?.sha256) return
  if (mutable) await store.refresh([key])
  await store.verify(asset)
}
async function githubRelease(id, names, preview) {
  const notes = 'ZeroWall Science ' + version + (preview ? ' 候选版' : '') +
    '\n\n' + releaseNotes
  const existing = expedited && JSON.parse(gh('list', '--limit', '100', '--json', 'tagName')).some(row => row.tagName === id)
    ? JSON.parse(gh('view', id, '--json', 'assets,targetCommitish,isDraft,isPrerelease')) : undefined
  if (existing) {
    if (existing.targetCommitish !== sourceCommit || existing.isPrerelease !== preview
      || (!existing.isDraft && api('commits/' + id).sha !== sourceCommit)) throw new Error('Conflicting GitHub release ' + id)
  } else {
    gh('create', id, '--target', sourceCommit, '--draft', '--title', 'ZeroWall Science ' + id, '--notes', notes,
      ...(preview ? ['--prerelease'] : []))
  }
  for (const name of names) {
    const prior = existing?.assets.find(asset => asset.name === name)
    if (prior && prior.digest !== 'sha256:' + await digest(name)) throw new Error('Conflicting release asset ' + name)
    if (!prior && existing?.isDraft === false) throw new Error('Missing published asset ' + name)
    if (!prior) gh('upload', id, file(name))
  }
  const assets = JSON.parse(gh('view', id, '--json', 'assets')).assets
  for (const name of names) {
    if (assets.find(asset => asset.name === name)?.digest !== 'sha256:' + await digest(name)) throw new Error('GitHub digest mismatch ' + name)
  }
  if (existing?.isDraft === false) return
  gh('edit', id, '--draft=false', ...(preview ? ['--prerelease'] : ['--latest']))
}
const candidatePrefix = 'candidates/' + tag + '/'
const manifest = 'release-index.json'
await mkdir(dir, { recursive: true })
const release = mode === 'promote' ? JSON.parse(gh('view', tag, '--json', 'isDraft,isPrerelease,publishedAt')) : undefined
const { commit: sourceCommit, runId } = release ? promotionPolicy(version, tag, env.GITHUB_SHA, release) : candidateSource(version, tag, env.GITHUB_SHA)
const expedited = runId !== undefined
if (direct && !expedited) throw new Error('Direct publication is restricted to the approved 9.3.1 build')
if (!release && sourceCommit !== env.BUILD_COMMIT) throw new Error('Unexpected source revision for the candidate')
if (expedited) {
  const path = 'actions/runs/' + runId
  const github = async route => {
    if (!direct) return api(route)
    const response = await fetch('https://api.github.com/repos/' + repo + '/' + route, {
      headers: { Authorization: 'Bearer ' + env.GH_TOKEN }, signal: AbortSignal.timeout(60_000), redirect: 'error',
    })
    if (!response.ok) throw new Error('Build verification returned HTTP ' + response.status)
    return response.json()
  }
  verifyExpeditedRun(await github(path), (await github(path + '/jobs?filter=all&per_page=100')).jobs)
  if (release && api('commits/' + tag).sha !== sourceCommit) throw new Error('Candidate tag has moved')
  console.log('Verified the original Windows and Linux jobs for ' + tag + ' at ' + sourceCommit)
}
if (release) gh('download', tag, '--dir', dir)
if (release && !expedited) {
  const evidence = await read(file('acceptance.json'))
  if (!/^[a-f0-9]{64}$/.test(env.ACCEPTANCE) || env.ACCEPTANCE !== env.APPROVED_ACCEPTANCE
    || env.ACCEPTANCE !== await digest('acceptance.json') || evidence.commit !== sourceCommit || evidence.tag !== tag
    || evidence.releaseIndex !== await digest(manifest)
    || [...targets, 'windows-8', 'windows-9.1.14-host-9.1.15', 'offline', 'unicode', 'rollback', 'data', 'research', 'models']
      .some(scenario => evidence.passed?.[scenario] !== true)) throw new Error('Missing approved installation and recovery evidence')
}
const installer = target => 'zerowall-science-' + version + '-' + target + (target === 'win-x64' ? '.exe' : '.AppImage')
const archives = direct ? [] : (await read(file('manifest.json'))).packages
if (direct) {
  const dates = await Promise.all(['mac-arm64', 'mac-x64'].map(async target =>
    Date.parse(load(await readFile(file('stable-' + target + '.yml'), 'utf8')).releaseDate)))
  const built = new Date(Math.max(...dates))
  await utimes(file(installer('win-x64')), built, built)
} else if (release && expedited) {
  // GitHub downloads reset mtimes. Retries must produce byte-identical versioned metadata.
  const published = new Date(release.publishedAt)
  await utimes(file(installer('win-x64')), published, published)
}
const releaseDate = (await stat(file(installer('win-x64')))).mtime.toISOString()
const host = await read('apps/desktop-host/package.json')
if (!direct) verifyPluginInventory(archives, host)
const inventory = new Map()
const names = [...(direct ? [] : ['manifest.json', 'installed-validation.json']), installer('win-x64'), installer('win-x64') + '.blockmap',
  installer('win-x64') + '.plugins.json', installer('linux-x64'), ...targets.map(t => t + '.json')]
for (const target of targets) {
  const info = await read(file(target + '.json'))
  if (info.target !== target || info.commit !== sourceCommit || info.version !== version || info.dsh !== dsh
    || !Number.isInteger(info.hostProtocol) || !/^\d+$/.test(info.abi) || !Object.keys(info.plugins).length) throw new Error('Invalid ' + target)
  if (direct) verifyPluginInventory(Object.entries(info.plugins).filter(([name]) => name.startsWith('@zerowall/'))
    .map(([name, version]) => ({ name, version })), host)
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
function stagePlatformDirectories(files) {
  return stagePlatformFeeds({
    inventory, version, commit: sourceCommit, files, releaseDate, releaseNotes,
    size: async name => (await stat(file(name))).size,
    sha512: name => digest(name, 'sha512', 'base64'),
    write: (name, data) => writeFile(file(name), data), upload,
  })
}

async function stageDownloadsOnly() {
  const files = {}
  for (const name of names) files[name] = await digest(name)
  const prefix = 'stable/releases/' + version + '/'
  for (const name of [installer('win-x64'), installer('win-x64') + '.blockmap', installer('linux-x64')]) {
    await upload(name, prefix + name)
    verifiedSources.set(file(name), prefix + name)
  }
  await stagePlatformDirectories(files)
  console.log('Verified versioned installers on Qiniu. No stable feed or signed index changed.')
}

async function signingKey() {
  try { return releaseSigningKey(env.ZEROWALL_APP_UPDATE_PRIVATE_KEY, trust.publicKey) } catch (error) {
    if (direct) {
      console.log('Signing unavailable. Staging qualified immutable files only.')
      await stageDownloadsOnly()
    }
    throw error
  }
}

const key = await signingKey()
const privateKey = key.export({ type: 'pkcs8', format: 'pem' })
if (mode === 'candidate' || direct) {
  const files = {}
  for (const name of names) files[name] = await digest(name)
  const workflow = direct ? { runId, commit: sourceCommit } : { runId: Number(env.GITHUB_RUN_ID), commit: env.GITHUB_SHA }
  await writeFile(file(manifest), JSON.stringify(signed({ tag, commit: sourceCommit, files, workflow })) + '\n')
}
if (mode === 'candidate') {
  for (const name of [...names, manifest]) await upload(name, candidatePrefix + name)
  await githubRelease(tag, [...names, manifest], true)
} else {
  const index = await read(file(manifest))
  if (index.keyId !== trust.keyId || index.payload.tag !== tag || index.payload.commit !== sourceCommit
    || !verify(null, Buffer.from(JSON.stringify(index.payload)), trust.publicKey, Buffer.from(index.signature, 'base64'))) {
    throw new Error('Invalid candidate signature or build identity')
  }
  if (expedited && !direct) {
    const workflow = index.payload.workflow
    if (!Number.isSafeInteger(workflow?.runId) || workflow.runId === runId) throw new Error('Missing signed local Mac import run')
    const path = 'actions/runs/' + workflow.runId
    verifyExpeditedRun(api(path), api(path + '/jobs?filter=all&per_page=100').jobs, workflow)
  }
  if (!direct) await store.verify({ path: file(manifest), key: candidatePrefix + manifest })
  for (const name of names) {
    if (await digest(name) !== index.payload.files[name]) throw new Error('Candidate asset changed ' + name)
    if (direct) continue
    await store.verify({ path: file(name), key: candidatePrefix + name })
    verifiedSources.set(file(name), candidatePrefix + name)
  }
  const prefix = 'stable/releases/' + version + '/'
  const record = await stageStableRelease(file(installer('win-x64')), version, store, resolve('.artifacts/records'),
    { privateKey, keyId: trust.keyId }, undefined, releaseNotes)
  await upload(installer('linux-x64'), prefix + installer('linux-x64'))
  if (direct) {
    await upload(manifest, prefix + manifest)
    for (const name of [installer('win-x64'), installer('win-x64') + '.blockmap', installer('linux-x64')]) {
      verifiedSources.set(file(name), prefix + name)
    }
  }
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
  pointers.push(...await stagePlatformDirectories(index.payload.files))
  const publishDesktop = () => githubRelease(stable, [...new Set([...names, manifest, ...pointers.map(([name]) => name)])], false)
  async function switchDesktopFeeds() {
    if (expedited) {
      const current = await fetch(store.base + '/stable/releases/latest.json?check=' + Date.now(),
        { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30_000) })
      if (!current.ok || !['9.3.0', version].includes((await current.json()).version)) {
        throw new Error('Unexpected stable version before expedited promotion')
      }
    }
    for (const [name, path] of pointers) await upload(name, path, true)
    await promoteStableRelease(record, store)
    console.log('Verified all ten stable and newui feeds for ' + version)
  }
  if (direct) {
    await switchDesktopFeeds()
  } else {
    await publishWithCatalog()
  }
  async function publishWithCatalog() {
    const track = pluginReleaseTrack(dsh)
    const catalog = await readFile(track.index)
    const icons = await catalogIcons(process.cwd(), JSON.parse(catalog.toString('utf8')).plugins)
    if (expedited) {
      await publishDesktop()
      await switchDesktopFeeds()
    }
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
    if (!expedited) await publishDesktop()
    await writeFile(file('plugins.json'), catalog)
    await upload('plugins.json', track.prefix + 'plugins.json', true)
    if (!expedited) await switchDesktopFeeds()
  }
}
