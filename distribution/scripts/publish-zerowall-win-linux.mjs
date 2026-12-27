/** Publish Windows and Linux 9.x artifacts without rebuilding an existing macOS release. */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { dump } from 'js-yaml'
import { openQiniuStore } from '../../apps/desktop/scripts/zerowall-qiniu-store.mjs'

const root = resolve('.artifacts/release')
const origin = 'https://zerowall.chengxunkeji.cn'
const repository = 'ccfwwm/zerowallscience'
const version = JSON.parse(await readFile('apps/desktop/package.json', 'utf8')).version
const releaseNotes = (await readFile('distribution/release-notes/' + version + '.txt', 'utf8')).trim()
if (!releaseNotes) throw new Error('Missing Desktop release notes for ' + version)
const commit = process.env.GITHUB_SHA
const expectedTag = 'v' + version
if (version !== '9.3.0' || !/^[a-f0-9]{40}$/u.test(commit ?? '')) throw new Error('Expected a clean 9.3.0 GitHub build')

const digest = async (path, algorithm = 'sha256', encoding = 'hex') => {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest(encoding)
}
const file = name => join(root, name)
const bytes = async path => (await stat(path)).size
const store = await openQiniuStore(process.env)
if (store.base !== origin) throw new Error('Unexpected Qiniu release origin')

const targets = [
  { name: 'win-x64', extension: 'exe', feed: 'stable.yml', files: ['.exe.blockmap', '.exe.plugins.json'] },
  { name: 'linux-x64', extension: 'AppImage', feed: 'stable-linux.yml', files: [] },
]
const uploaded = []
const githubAssets = []
for (const target of targets) {
  const base = `zerowall-science-${version}-${target.name}`
  const installer = file(`${base}.${target.extension}`)
  const targetMetadata = JSON.parse(await readFile(file(`${target.name}.json`), 'utf8'))
  if (targetMetadata.target !== target.name || targetMetadata.version !== version || targetMetadata.commit !== commit) {
    throw new Error(`Invalid ${target.name} build metadata`)
  }
  const artifactNames = [installer, ...target.files.map(suffix => file(`${base}${suffix}`))]
  for (const path of artifactNames) {
    if ((await bytes(path)) <= 0) throw new Error(`Missing ${path}`)
  }
  const prefix = `newui/releases/${version}/${target.name}`
  const releaseFiles = []
  for (const path of artifactNames) {
    const name = path.split(/[\\/]/u).at(-1)
    const asset = { path, key: `${prefix}/${name}` }
    console.log(`Preparing upload: ${asset.key}`)
    await store.upload(asset)
    await store.verify(asset)
    releaseFiles.push({ key: asset.key, bytes: await bytes(path), sha256: await digest(path) })
    uploaded.push(asset.key)
    githubAssets.push(path)
  }
  const releasePath = file(`${target.name}-release.json`)
  await writeFile(releasePath, JSON.stringify({ version, target: target.name, commit, files: releaseFiles }, null, 2) + '\n')
  const releaseAsset = { path: releasePath, key: `${prefix}/release.json` }
  console.log(`Preparing upload: ${releaseAsset.key}`)
  await store.upload(releaseAsset)
  await store.verify(releaseAsset)
  uploaded.push(releaseAsset.key)

  const installerName = installer.split(/[\\/]/u).at(-1)
  const releaseDate = new Date().toISOString()
  const feed = {
    version,
    files: [{ url: `${origin}/${prefix}/${installerName}`, sha512: await digest(installer, 'sha512', 'base64'), size: await bytes(installer) }],
    path: `${origin}/${prefix}/${installerName}`,
    sha512: await digest(installer, 'sha512', 'base64'),
    releaseDate,
    releaseNotes,
  }
  const feedPath = file(target.feed)
  await writeFile(feedPath, dump(feed))
  const immutableFeed = { path: feedPath, key: `${prefix}/${target.feed}` }
  console.log(`Preparing upload: ${immutableFeed.key}`)
  await store.upload(immutableFeed)
  await store.verify(immutableFeed)
  const pointer = { path: feedPath, key: `newui/stable/${target.name}/${target.feed}`, cacheControl: 'public,max-age=60,must-revalidate' }
  console.log(`Updating release pointer: ${pointer.key}`)
  await store.upload(pointer, true)
  await store.refresh([pointer.key])
  await store.verify(pointer)
  uploaded.push(pointer.key)
  githubAssets.push(file(`${target.name}.json`), feedPath)
}

const checksumPath = file('SHA256SUMS-win-linux.txt')
const checksumLines = []
for (const path of githubAssets) checksumLines.push(`${await digest(path)}  ${path.split(/[\\/]/u).at(-1)}`)
await writeFile(checksumPath, checksumLines.join('\n') + '\n')
githubAssets.push(checksumPath)
try {
  execFileSync('gh', ['release', 'view', expectedTag, '--repo', repository], { stdio: 'ignore' })
}
catch (error) {
  throw new Error(`GitHub release ${expectedTag} does not exist`, { cause: error })
}
execFileSync('gh', ['release', 'upload', expectedTag, ...githubAssets, '--repo', repository, '--clobber'], { stdio: 'inherit' })
console.log(JSON.stringify({ version, commit, uploaded, githubAssets: githubAssets.map(path => path.split(/[\\/]/u).at(-1)) }, null, 2))
