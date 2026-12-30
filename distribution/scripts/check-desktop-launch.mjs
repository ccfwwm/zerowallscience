/** Exercise installer outputs with a 9.1.14 profile that has lost its selected bundles. */
import { execFileSync, spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { checkCellGemma } from './check-cellgemma.mjs'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'

const target = process.env.TARGET
const macZip = process.platform === 'darwin' && (target === 'mac-arm64' || target === 'mac-x64')
if (!macZip && (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted')) {
  throw new Error('Installer qualification requires an ephemeral GitHub-hosted runner')
}
const release = resolve('.artifacts/release')
const { version } = JSON.parse(await readFile('apps/desktop/package.json', 'utf8'))
const base = join(release, 'zerowall-science-' + version + '-' + target)
const root = await mkdtemp(join(process.env.RUNNER_TEMP, '科研 安装-'))
const journal = join(root, 'evidence')
if (macZip) console.log('Checking signed ZIP in ' + root)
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

const resources = target.startsWith('mac-') ? join(dirname(executable), '../Resources') : join(dirname(executable), 'resources')
const plugins = join(resources, 'app.asar.unpacked/dsh/node_modules/@zerowall')
const host = JSON.parse(await readFile('apps/desktop-host/package.json', 'utf8'))
const modules = dirname(plugins)
for (const [name, version] of Object.entries(host.dependencies)) {
  if (!name.startsWith('@zerowall/') && !host.dsh.installation.profileOverrides.includes(name)) continue
  const installed = JSON.parse(await readFile(join(modules, name, 'package.json'), 'utf8'))
  if (installed.version !== version) throw new Error('Installed plugin version mismatch for ' + name)
}
const license = await readFile(join(modules, 'dsh-free-search/LICENSE'), 'utf8')
if (!license.includes('LicenseRef-MITNC-1.0')) throw new Error('Missing bundled search license')
const accountClient = await readFile(join(plugins, 'dsh-plugin-ai-cloud/lib/client.js'), 'utf8')
for (const id of ['presenton', 'canvas', 'compainexus', 'sidebar.right.pane.tab', 'desktopBrowserLogin']) {
  if (!accountClient.includes(id)) throw new Error('Missing cloud project integration ' + id)
}
await checkCellGemma(join(plugins, 'dsh-plugin-skills'), join(plugins, 'dsh-plugin-mcp'))

const home = join(root, '用户 数据')
const profile = join(home, 'profiles', 'desktop')
const science = JSON.parse(await readFile('distribution/science/package.json', 'utf8'))
await mkdir(profile, { recursive: true })
await writeFile(join(profile, 'package.json'), JSON.stringify({
  private: true, name: 'dsh-profile-desktop', dependencies: {},
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
  zerowall: { defaultBundles: [...science.zerowall.defaultBundles, 'dsh-wechat', science.name] },
}))
await writeFile(join(profile, 'cordis.patch.yml'), '- id: "@ccfwwm/dsh-plugin-ai-cloud"\n  disabled: true\n')
const env = { ...process.env, ...(macZip ? { HOME: root, CFFIXED_USER_HOME: root } : {}), DSH_HOME: home, DSH_DESKTOP_UPDATE_JOURNAL_DIR: journal, ZEROWALL_VERIFY_DESKTOP: '1' }
delete env.NODE_OPTIONS
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(executable, macZip ? ['--user-data-dir=' + join(root, 'electron')] : [], { cwd: root, env, stdio: 'ignore', windowsHide: true })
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
  const selected = JSON.parse(await readFile(join(profile, 'package.json'), 'utf8')).dsh.profile.bundles
  for (const name of [science.name, '@zerowall/dsh-plugin-brand-ui', '@zerowall/dsh-plugin-ai-cloud', 'dsh-free-search', 'dsh-better-sidebar']) {
    if (selected.filter(item => item === name).length !== 1) throw new Error('Required Desktop plugin selection failed for ' + name)
  }
  console.log('Installed Host and desktop renderer started after 9.1.14 profile repair on ' + target + ' in a Unicode path with spaces.')
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill()
  await Promise.race([closed, delay(10_000, undefined, { ref: false })])
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}
