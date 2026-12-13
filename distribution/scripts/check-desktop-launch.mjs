/** Exercise the actual installer outputs with a fresh profile on an ephemeral hosted runner. */
import { execFileSync, spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('Installer qualification requires an ephemeral GitHub-hosted runner')
}
const target = process.env.TARGET
const release = resolve('.artifacts/release')
const { version } = JSON.parse(await readFile('apps/desktop/package.json', 'utf8'))
const base = join(release, 'zerowall-science-' + version + '-' + target)
const root = await mkdtemp(join(process.env.RUNNER_TEMP, '科研 安装-'))
const journal = join(root, 'evidence')
await mkdir(journal)
const install = (file, args) => execFileSync(file, args, { cwd: root, windowsHide: true, timeout: 240_000, stdio: 'ignore' })
let executable
if (target === 'win-x64') {
  const dir = join(root, 'ZeroWall Science')
  install(base + '.exe', ['/S', '/D=' + dir])
  executable = join(dir, 'ZeroWallScience.exe')
} else if (target === 'linux-x64') {
  await chmod(base + '.AppImage', 0o755)
  install(base + '.AppImage', ['--appimage-extract'])
  executable = join(root, 'squashfs-root', 'AppRun')
} else if (target === 'mac-arm64' || target === 'mac-x64') {
  install('ditto', ['-x', '-k', base + '.zip', root])
  executable = join(root, 'ZeroWall Science.app', 'Contents', 'MacOS', 'ZeroWall Science')
} else throw new Error('Unexpected installer target')

const env = { ...process.env, DSH_HOME: join(root, '用户 数据'), DSH_DESKTOP_UPDATE_JOURNAL_DIR: journal }
delete env.NODE_OPTIONS
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(executable, [], { cwd: root, env, stdio: 'ignore', windowsHide: true })
const closed = once(child, 'close')
let error
child.once('error', reason => { error = reason })
void closed.catch(reason => { error = reason })
try {
  const events = new Set()
  const deadline = Date.now() + 150_000
  while (Date.now() < deadline) {
    if (error) throw error
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Installed desktop quit before startup')
    for (const file of await readdir(journal)) {
      if (!file.endsWith('.jsonl')) continue
      const lines = (await readFile(join(journal, file), 'utf8')).split('\n')
      for (const line of lines.slice(0, -1)) {
        const record = JSON.parse(line)
        if (record.version !== version) throw new Error('Installed version mismatch')
        events.add(record.event)
      }
    }
    if (events.has('workspace-failed') || events.has('renderer-failed')) throw new Error('Installed desktop reported startup failure')
    if (events.has('workspace-ready') && events.has('renderer-ready')) break
    await delay(500)
  }
  if (!events.has('workspace-ready') || !events.has('renderer-ready')) {
    throw new Error('Installed desktop did not reach the workspace. Events received ' + [...events].join(', '))
  }
  console.log('Installed Host and desktop renderer started on ' + target + ' in a Unicode path with spaces.')
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill()
  await Promise.race([closed, delay(10_000, undefined, { ref: false })])
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}
