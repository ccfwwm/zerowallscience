/** Collect only allowlisted installer outputs and their compatibility metadata. */
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { desktopTargetBuildPaths, preparedElectronExecutable } from '../../apps/desktop/scripts/desktop-build-paths.mjs'
import { execFileSync } from 'node:child_process'

const target = process.env.TARGET
const dir = '.artifacts/release'
const paths = desktopTargetBuildPaths(target, process.env)
const files = await readdir(paths.unsignedArtifacts)
const read = async file => JSON.parse(await readFile(file, 'utf8'))
const { version } = await read('apps/desktop/package.json')
const windows = target === 'win-x64'
const extensions = windows ? ['exe', 'exe.blockmap', 'exe.plugins.json'] : target === 'linux-x64' ? ['AppImage'] : ['dmg', 'zip']
await mkdir(dir, { recursive: true })
for (const ext of extensions) {
  const filename = 'zerowall-science-' + version + '-' + target + '.' + ext
  const matches = files.filter(entry => entry.endsWith('.' + ext) && entry.includes(version))
  if (matches.length !== 1) throw new Error('Expected one ' + ext + ' for ' + target + ' in ' + files.join(', '))
  await copyFile(join(paths.unsignedArtifacts, matches[0]), join(dir, filename))
}
const { plugins, dsh } = await read(join(paths.dsh, 'bundled-plugins.json'))
const abi = execFileSync(preparedElectronExecutable(paths.electron, process.platform), ['-p', 'process.versions.modules'], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8',
}).trim()
if (!/^\d+$/.test(abi)) throw new Error('Unknown Electron ABI')
const { release } = await read(join(paths.dsh, 'desktop-runtime.json'))
await writeFile(join(dir, target + '.json'), JSON.stringify({ target, version, dsh, plugins, abi,
  hostProtocol: release.hostProtocolVersion, commit: process.env.GITHUB_SHA, preview: target.startsWith('mac-') }) + '\n')
if (windows) {
  for (const file of await readdir('.artifacts/zerowall-npm')) {
    if (file.endsWith('.tgz') || file === 'manifest.json' || file === 'installed-validation.json') {
      await copyFile(join('.artifacts/zerowall-npm', file), join(dir, file))
    }
  }
}
