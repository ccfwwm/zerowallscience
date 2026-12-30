/** Transfer only completed local Mac releases. GitHub has no Mac build or signing step. */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const read = async path => JSON.parse(await readFile(path, 'utf8'))

function releaseFiles(target, version) {
  return [target + '.json', 'stable-' + target + '.yml',
    ...['dmg', 'zip', 'zip.blockmap'].map(ext => 'zerowall-science-' + version + '-' + target + '.' + ext)]
}

async function hashes(root, prefix = '') {
  const result = {}
  const entries = await readdir(join(root, prefix), { withFileTypes: true })
  for (const entry of entries) {
    const name = join(prefix, entry.name)
    if (entry.isDirectory()) Object.assign(result, await hashes(root, name))
    else if (entry.isFile()) {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(join(root, name))) hash.update(chunk)
      result[name] = hash.digest('hex')
    } else throw new Error('Non-regular file in local release: ' + name)
  }
  return result
}

/**
 * Reject incomplete transfers, modified files, or packages from another checkout or signing team.
 * @param {object} expected - Required target, revision and desktop version.
 * @param {object} metadata - Platform record produced after verifying the signed application.
 * @param {object} receipt - Record from the completed local checks.
 * @param {Record<string, string>} files - Recomputed digests for all files to transfer.
 */
export function validateLocalMac(expected, metadata, receipt, files) {
  const { target, commit, version } = expected
  if (!['mac-arm64', 'mac-x64'].includes(target) || !/^[a-f0-9]{40}$/.test(commit)
    || !/^9\.\d+\.\d+$/.test(version) || metadata.target !== target || metadata.commit !== commit
    || metadata.version !== version || metadata.teamId !== 'RW4KSAZTM7' || metadata.notarized !== true
    || metadata.dirty !== false || metadata.preview !== false || receipt.commit !== commit
    || receipt.target !== target || receipt.version !== version || receipt.tests !== 'passed') {
    throw new Error('Local Mac release has no matching signed build and test record')
  }
  const science = releaseFiles(target, version)
  const required = [...science.map(name => 'science/' + name), 'python/runtime.json', 'python/uv', 'python/core.lock']
  if (required.some(name => !files[name]) || Object.keys(files).length !== Object.keys(receipt.files).length ||
    Object.keys(files).some(name => (!name.startsWith('python/') && !required.includes(name))
      || !/^[a-f0-9]{64}$/.test(files[name]) || files[name] !== receipt.files[name])) {
    throw new Error('Local Mac release file or digest mismatch')
  }
}

async function verify(directory, expected) {
  const { target, version } = expected
  const data = join(directory, 'files')
  const info = await read(join(data, 'science', target + '.json'))
  validateLocalMac(expected, info, await read(join(directory, 'receipt.json')), await hashes(data))
  const runtime = await read(join(data, 'python/runtime.json'))
  if (runtime.platform !== 'darwin' || 'mac-' + runtime.arch !== target) throw new Error('Mismatched Mac Python runtime')
  const base = join(data, 'science', 'zerowall-science-' + version + '-' + target)
  const unpacked = await mkdtemp(join(tmpdir(), 'zerowall-signatures-'))
  try {
    execFileSync('/usr/bin/ditto', ['-x', '-k', base + '.zip', unpacked])
    const app = join(unpacked, 'ZeroWall Science.app')
    for (const file of [base + '.dmg', app]) {
      execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--deep', '-R=anchor apple generic and certificate leaf[subject.OU] = "RW4KSAZTM7"', file])
      execFileSync('/usr/bin/xcrun', ['stapler', 'validate', file])
    }
    execFileSync('/usr/bin/lipo', ['-verify_arch', target === 'mac-arm64' ? 'arm64' : 'x86_64', join(app, 'Contents/MacOS/ZeroWall Science')])
    const appVersion = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(app, 'Contents/Info.plist')], { encoding: 'utf8' })
    if (appVersion.trim() !== version) throw new Error('Local Mac application version differs from the candidate')
  } finally { await rm(unpacked, { recursive: true, force: true }) }
  console.log('Verified signed, notarized local release', target, version, expected.commit)
}

async function main() {
  const [operation, target, commit] = process.argv.slice(2)
  if (process.platform !== 'darwin' || !['stage', 'verify'].includes(operation)
    || !['mac-arm64', 'mac-x64'].includes(target) || !/^[a-f0-9]{40}$/.test(commit)) throw new Error('Expected stage or verify, Mac target, commit')
  const { version } = await read('apps/desktop/package.json')
  const expected = { target, commit, version }
  const parent = join(homedir(), 'dsh-ci/local-releases', commit)
  const directory = join(parent, target)
  if (operation === 'verify') return verify(directory, expected)
  if (process.env.GITHUB_ACTIONS || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== commit) {
    throw new Error('Run local qualification on the Mac that built this revision')
  }
  const run = (command, args) => execFileSync(command, args, { stdio: 'inherit', env: { ...process.env, TARGET: target, RUNNER_TEMP: tmpdir() } })
  run(process.execPath, ['distribution/scripts/check-desktop-launch.mjs'])
  run('pnpm', ['exec', 'vitest', 'run', ...['upgrade-backup', 'project-manager', 'main-startup', 'signed-update-index',
    'resumable-installer', 'update-http-executor', 'update-coordinator', 'update-settings', 'settings'].map(test => 'apps/desktop/tests/' + test + '.spec.ts'),
  'packages/client/ui-plugin-manager/tests/manager-store.client.spec.ts'])
  await mkdir(parent, { recursive: true })
  const stage = await mkdtemp(join(parent, target + '-'))
  const data = join(stage, 'files')
  await mkdir(data)
  const info = await read('.artifacts/release/' + target + '.json')
  for (const name of releaseFiles(target, version)) {
    await cp(join('.artifacts/release', name), join(data, 'science', name))
  }
  await cp('distribution/plugins/dsh-plugin-python/resources/runtime', join(data, 'python'),
    { recursive: true, filter: source => !source.endsWith('/targets') })
  const files = await hashes(data)
  const receipt = { ...expected, tests: 'passed', files }
  validateLocalMac(expected, info, receipt, files)
  await writeFile(join(stage, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
  await verify(stage, expected)
  await rename(stage, directory)
  console.log('Local release ready:', directory)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main()
