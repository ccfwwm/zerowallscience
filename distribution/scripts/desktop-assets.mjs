/** Collect only allowlisted installer outputs and their compatibility metadata. */
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dump, load } from 'js-yaml'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { desktopTargetBuildPaths } from '../../apps/desktop/scripts/desktop-build-paths.mjs'

const target = process.env.TARGET
const dir = '.artifacts/release'
const paths = desktopTargetBuildPaths(target, process.env)
const mac = target === 'mac-arm64' || target === 'mac-x64'
const output = mac ? paths.artifacts : paths.unsignedArtifacts
const files = await readdir(output)
const read = async file => JSON.parse(await readFile(file, 'utf8'))
const { version } = await read('apps/desktop/package.json')
const releaseNotes = (await readFile('distribution/release-notes/' + version + '.txt', 'utf8')).trim()
if (!releaseNotes) throw new Error('Missing Desktop release notes for ' + version)
const windows = target === 'win-x64'
const extensions = windows ? ['exe', 'exe.blockmap', 'exe.plugins.json', 'cer', 'signing.json'] : target === 'linux-x64' ? ['AppImage'] : ['dmg', 'zip', 'zip.blockmap']
await mkdir(dir, { recursive: true })
let signing
if (mac) {
  if (process.platform !== 'darwin') throw new Error('Signed Mac assets must be checked on macOS')
  const { validateDesktopUploadFiles } = await import('../../apps/desktop/scripts/desktop-upload-plan.ts')
  const { verifyMacOSDiskImage, verifyMacOSNotarizedApplication } = await import('../../apps/desktop/scripts/verify-macos-signature.mjs')
  const environment = { ...process.env, DSH_DESKTOP_UPDATE_PROVIDER: 'qiniu' }
  const plan = await validateDesktopUploadFiles(target, { environment, packagedProductVersion: version, artifactsRoot: output })
  if (plan.version !== version || plan.environment !== 'production' || !plan.commit ||
      (process.env.GITHUB_SHA && (plan.dirty !== false || plan.commit !== process.env.GITHUB_SHA))) {
    throw new Error('Signed Mac build does not match the release checkout')
  }
  const identity = { signingIdentity: 'changfu chen (RW4KSAZTM7)', teamId: 'RW4KSAZTM7' }
  const base = 'zerowall-science-' + version + '-' + target
  verifyMacOSDiskImage(join(output, base + '.dmg'), identity)
  const unpacked = await mkdtemp(join(tmpdir(), 'zerowall-verify-'))
  try {
    execFileSync('/usr/bin/ditto', ['-x', '-k', join(output, base + '.zip'), unpacked])
    const app = join(unpacked, 'ZeroWall Science.app')
    verifyMacOSNotarizedApplication(app, identity)
    const arch = target === 'mac-arm64' ? 'arm64' : 'x64'
    const native = join(app, 'Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin', 'darwin-' + arch)
    const { bundle } = await read(join(native, 'current.json'))
    if (typeof bundle !== 'string' || !/^[a-f0-9]{64}$/u.test(bundle)) throw new Error('Invalid macOS Computer Use receipt')
    const helper = join(native, bundle, 'DSH Computer Use.app')
    verifyMacOSNotarizedApplication(helper, identity)
    execFileSync('/usr/bin/lipo', ['-verify_arch', arch === 'arm64' ? 'arm64' : 'x86_64', join(helper, 'Contents/MacOS/dsh-cua-native')])
    const binary = join(app, 'Contents/MacOS/ZeroWall Science')
    execFileSync('/usr/bin/lipo', ['-verify_arch', target === 'mac-arm64' ? 'arm64' : 'x86_64', binary])
  } finally { await rm(unpacked, { recursive: true, force: true }) }
  const feed = plan.artifacts.find(asset => asset.channelMetadata)
  if (!feed?.contents || feed.filename !== 'stable-mac.yml') throw new Error('Missing stable Mac feed')
  await writeFile(join(dir, 'stable-' + target + '.yml'), dump({ ...load(feed.contents), releaseNotes }, { lineWidth: -1 }))
  signing = { teamId: identity.teamId, notarized: true, dirty: plan.dirty, commit: plan.commit }
}
for (const ext of extensions) {
  const filename = 'zerowall-science-' + version + '-' + target + '.' + ext
  const matches = files.filter(entry => entry.endsWith('.' + ext) && entry.includes(version))
  if (matches.length !== 1) throw new Error('Expected one ' + ext + ' for ' + target + ' in ' + files.join(', '))
  if (mac && matches[0] !== filename) throw new Error('Unexpected Mac artifact name')
  if (windows && matches[0] !== filename) throw new Error('Unexpected Windows artifact name')
  await copyFile(join(output, matches[0]), join(dir, filename))
}
if (windows) {
  const { verifyWindowsSelfSignedAssets } = await import('../../apps/desktop/scripts/zerowall-self-sign.mjs')
  signing = { windowsSigning: await verifyWindowsSelfSignedAssets(output, dir, version) }
}
const { plugins, dsh } = await read(join(paths.dsh, 'bundled-plugins.json'))
const { nodeAbi: abi } = await read(join(paths.runtime, 'versions.json'))
if (!/^\d+$/.test(abi)) throw new Error('Unknown Host Node.js ABI')
const { release } = await read(join(paths.dsh, 'desktop-runtime.json'))
await writeFile(join(dir, target + '.json'), JSON.stringify({ target, version, dsh, plugins, abi,
  hostProtocol: release.hostProtocolVersion, commit: process.env.GITHUB_SHA, preview: false, ...signing }) + '\n')
