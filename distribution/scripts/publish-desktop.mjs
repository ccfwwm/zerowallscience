/** Publish verified CI assets. Promotion consumes the signed candidate without invoking a build. */
import { execFile, execFileSync } from 'node:child_process'
import { createHash, sign, verify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, realpath, stat, utimes, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { load } from 'js-yaml'
import { stagePlatformFeeds, verifyMacFeed, verifyPluginInventory } from './desktop-inventory.mjs'
import { releaseSigningKey } from './release-signing.mjs'
import { candidateSource, promotionPolicy, reviewedInstallers, verifyExpeditedRun } from './promotion-policy.mjs'
import { fetchReleaseMetadata, publishCatalog, publishRegistry, validatedArchives, verifyRegistry } from './publish-plugins.mjs'
import { pluginReleaseTrack, verifyPublishedPlugins } from './release-packages.mjs'
import { openQiniuStore } from '../../apps/desktop/scripts/zerowall-qiniu-store.mjs'
import { loadZeroWallQiniuEnvironment } from '../../apps/desktop/scripts/publish-zerowall.ts'
import { stageStableRelease, promoteStableRelease } from '../../apps/desktop/scripts/publish-zerowall-stable.ts'
import { verifyDesktopUpdateIndex } from '../../apps/desktop/src/signed-update-index.ts'

const env = process.env
const repo = 'ccfwwm/zerowallscience'
const mode = env.OPERATION
const direct = mode === 'qiniu-9.3.1'
const staged = mode === 'release-9.3.6'
const local = direct || staged
const dir = resolve('.artifacts/release')
const read = async path => JSON.parse(await readFile(path, 'utf8'))
const { version } = await read('apps/desktop/package.json')
const { version: dsh } = await read('package.json')
const releaseNotes = (await readFile('distribution/release-notes/' + version + '.txt', 'utf8')).trim()
if (!releaseNotes) throw new Error('Missing Desktop release notes for ' + version)
const stable = 'v' + version
const tag = staged ? stable : env.RC_TAG
const validTag = staged ? !env.RC_TAG : tag?.startsWith(stable + '-rc.') && /^v9\.\d+\.\d+-rc\.[1-9]\d*$/.test(tag)
const trust = await read('apps/desktop/config/zerowall-resource-public-key.json')
const targets = ['win-x64', 'linux-x64', 'mac-arm64', 'mac-x64']
if (env.GITHUB_REPOSITORY !== repo || env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
  || !(local || ['candidate', 'promote'].includes(mode)) || !validTag) {
  throw new Error('Expected the main-branch release workflow and a matching release tag')
}
const verifiedSources = new Map()
const settings = staged ? await loadZeroWallQiniuEnvironment({
  ZEROWALL_QINIU_ENV_FILE: await realpath(env.PUBLISH_SETTINGS), QINIU_REQUEST_TIMEOUT_MS: env.QINIU_REQUEST_TIMEOUT_MS,
}) : env
const store = await openQiniuStore(settings, verifiedSources)
if (store.base !== 'https://zerowall.chengxunkeji.cn') throw new Error('Unexpected release origin')
const gh = (...args) => execFileSync('gh', ['release', ...args, '--repo', repo], { encoding: 'utf8' })
const api = path => JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + '/' + path], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }))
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
async function githubRelease(id, names, preview, draftOnly = false) {
  const notes = 'ZeroWall Science ' + version + (preview ? ' 候选版' : '') +
    '\n\n' + releaseNotes
  const findRelease = () => api('releases?per_page=100').find(row => row.tag_name === id)
  const existing = expedited || staged ? findRelease() : undefined
  if (existing) {
    if (existing.target_commitish !== sourceCommit || existing.prerelease !== preview
      || (!existing.draft && api('commits/' + id).sha !== sourceCommit)) throw new Error('Conflicting GitHub release ' + id)
  } else {
    gh('create', id, '--target', sourceCommit, '--draft', '--title', 'ZeroWall Science ' + id, '--notes', notes,
      ...(preview ? ['--prerelease'] : []))
  }
  const hashes = new Map()
  for (const name of names) hashes.set(name, 'sha256:' + await digest(name))
  let assets = existing?.assets ?? []
  for (let attempt = 1; attempt <= 4; attempt++) {
    const pending = []
    for (const [name, hash] of hashes) {
      const prior = assets.find(asset => asset.name === name)
      if (prior && prior.digest !== hash) throw new Error('Conflicting release asset ' + name)
      if (!prior && existing?.draft === false) throw new Error('Missing published asset ' + name)
      if (!prior) pending.push(name)
    }
    if (!pending.length) break
    console.log('Uploading ' + pending.length + ' GitHub release assets for ' + id)
    try {
      await promisify(execFile)('gh', ['release', 'upload', id, ...pending.map(file), '--repo', repo])
    } catch (error) {
      if (attempt === 4) throw error
      await delay(5000 * attempt)
    }
    assets = findRelease().assets
  }
  for (const [name, hash] of hashes) {
    if (assets.find(asset => asset.name === name)?.digest !== hash) throw new Error('GitHub digest mismatch ' + name)
  }
  if (draftOnly) return
  if (staged && assets.some(asset => !hashes.has(asset.name))) throw new Error('Unexpected GitHub release assets')
  if (existing?.draft !== false) gh('edit', id, '--draft=false', ...(preview ? ['--prerelease'] : ['--latest']))
  if (api('commits/' + id).sha !== sourceCommit) throw new Error('Published tag does not match the verified build')
}
const candidatePrefix = 'candidates/' + tag + '/'
const manifest = 'release-index.json'
await mkdir(dir, { recursive: true })
const release = mode === 'promote' ? JSON.parse(gh('view', tag, '--json', 'isDraft,isPrerelease,publishedAt')) : undefined
const build = staged ? env.BUILD_COMMIT : env.GITHUB_SHA
const { commit: sourceCommit, runId } = release ? promotionPolicy(version, tag, build, release) : candidateSource(version, tag, build)
if (staged && (!/^[0-9a-f]{40}$/.test(build) || env.GITHUB_JOB !== 'release-staged')) throw new Error('Missing verified build')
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
if (local) {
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
const signingFiles = staged ? ['cer', 'signing.json'].map(ext => 'zerowall-science-' + version + '-win-x64.' + ext) : []
const names = [...signingFiles, ...(direct ? [] : ['manifest.json', 'installed-validation.json']), installer('win-x64'), installer('win-x64') + '.blockmap',
  installer('win-x64') + '.plugins.json', installer('linux-x64'), ...targets.map(t => t + '.json')]
for (const target of targets) {
  const info = await read(file(target + '.json'))
  if (info.target !== target || info.commit !== sourceCommit || info.version !== version || info.dsh !== dsh
    || !Number.isInteger(info.hostProtocol) || !/^\d+$/.test(info.abi) || !Object.keys(info.plugins).length) throw new Error('Invalid ' + target)
  if (staged && info.preview !== false) throw new Error('Preview installer cannot be promoted')
  if (local) verifyPluginInventory(Object.entries(info.plugins).filter(([name]) => name.startsWith('@zerowall/'))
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

async function stageDesktop(files) {
  const prefix = 'stable/releases/' + version + '/'
  const record = await stageStableRelease(file(installer('win-x64')), version, store, resolve('.artifacts/records'),
    { privateKey, keyId: trust.keyId }, undefined, releaseNotes)
  await upload(installer('linux-x64'), prefix + installer('linux-x64'))
  if (local) {
    for (const name of signingFiles) await upload(name, prefix + name)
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
  pointers.push(...await stagePlatformDirectories(files))
  return { record, pointers }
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
  if (staged) {
    if (settings.ZEROWALL_RESOURCE_KEY_ID !== trust.keyId) throw new Error('Unexpected local signing identity')
    return releaseSigningKey(await readFile(settings.ZEROWALL_RESOURCE_PRIVATE_KEY_FILE, 'utf8'), trust.publicKey)
  }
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
if (mode === 'candidate' || local) {
  const files = {}
  for (const name of names) files[name] = await digest(name)
  let workflow = { runId: Number(env.GITHUB_RUN_ID), commit: env.GITHUB_SHA }
  if (direct) workflow = { runId, commit: sourceCommit }
  if (staged) {
    const request = await read('distribution/npm-release.json')
    const reviewed = reviewedInstallers({ version, tag, request, files })
    workflow = { runId: request.run, commit: sourceCommit, archiveRun: request.archiveRun, archiveDigest: request.archiveDigest }
    const track = pluginReleaseTrack(dsh)
    await verifyRegistry(await validatedArchives(dir, host), track.tag)
    await verifyPublishedPlugins(store.base + '/' + track.prefix + 'plugins.json', host, archives, fetchReleaseMetadata)
    console.log('Verified reviewed installers, npm archives and public catalog')
    for (const name of names) {
      if (reviewed.includes(name) || name.endsWith('.zip') || name.endsWith('.zip.blockmap')) {
        verifiedSources.set(file(name), 'candidates/' + version + '/' + sourceCommit + '/' + name)
      }
    }
  }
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
  if (!local) await store.verify({ path: file(manifest), key: candidatePrefix + manifest })
  for (const name of names) {
    if (await digest(name) !== index.payload.files[name]) throw new Error('Candidate asset changed ' + name)
    if (local) continue
    await store.verify({ path: file(name), key: candidatePrefix + name })
    verifiedSources.set(file(name), candidatePrefix + name)
  }
  if (staged) await checkStableVersion()
  const [storage, draft] = await Promise.allSettled([
    stageDesktop(index.payload.files),
    staged ? githubRelease(stable, [...names, manifest], false, true) : undefined,
  ])
  if (storage.status === 'rejected') throw storage.reason
  if (draft.status === 'rejected') throw draft.reason
  const { record, pointers } = storage.value
  const publishDesktop = () => githubRelease(stable, [...new Set([...names, manifest, ...pointers.map(([name]) => name)])], false)
  async function checkStableVersion() {
    if (expedited || staged) {
      const previous = staged ? '9.3.5' : '9.3.0'
      const current = await fetchReleaseMetadata(store.base + '/stable/releases/latest.json?check=' + Date.now(),
        { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30_000) })
      if (!current.ok || ![previous, version].includes((await current.json()).version)) {
        throw new Error('Unexpected stable version before expedited promotion')
      }
    }
  }
  async function switchDesktopFeeds() {
    await checkStableVersion()
    for (const [name, path] of pointers) await upload(name, path, true)
    await promoteStableRelease(record, store)
    console.log('Verified all ten stable and newui feeds for ' + version)
  }
  const track = pluginReleaseTrack(dsh)
  if (!local) {
    await publishRegistry(await validatedArchives(dir, host), track.tag)
    await publishCatalog(track, store)
  }
  await verifyPublishedPlugins(store.base + '/' + track.prefix + 'plugins.json', host, archives, fetchReleaseMetadata)
  if (!direct) {
    await checkStableVersion()
    await publishDesktop()
  }
  await switchDesktopFeeds()
}
