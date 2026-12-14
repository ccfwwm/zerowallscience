import { existsSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { UvRuntime, type RuntimeConfig } from '../src/host/uv-runtime.js'
import type { ScienceCapability } from '../src/host/science-capabilities.js'

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, rename: vi.fn(actual.rename) }
})

const roots: string[] = []
const instances: UvRuntime[] = []
const releases: (() => void)[] = []
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const lock = 'six==1.17.0 --hash=sha256:' + 'a'.repeat(64) + '\n'

beforeEach(() => {
  for (const key of ['PATH', 'Path', 'VIRTUAL_ENV', 'ZEROWALL_PYTHON_ENV_ROOT', 'ZEROWALL_PYTHON_EXECUTABLE', 'ZEROWALL_PYTHON_SITE_PACKAGES', 'PYTHONHOME', 'PYTHONPATH', 'CONDA_PREFIX', 'CONDA_DEFAULT_ENV', 'ZEROWALL_PYTHON_ROOT', 'ZEROWALL_PYTHON_RUNTIME_ROOT', 'ZEROWALL_PYTHON_MANAGEMENT_ROOT', 'ZEROWALL_MCP_ENVIRONMENT_ROOT']) vi.stubEnv(key, process.env[key])
})
afterEach(async () => {
  for (const release of releases.splice(0)) release()
  await Promise.all(instances.splice(0).map(runtime => runtime.dispose()))
  vi.restoreAllMocks(); vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

function barrier() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve }); releases.push(release); return { promise, release } }

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'python-transaction-')); roots.push(root)
  const assetsRoot = join(root, 'assets'); await mkdir(assetsRoot)
  await writeFile(join(assetsRoot, 'core.lock'), lock); await writeFile(join(assetsRoot, 'core.in'), 'six==1.17.0\n')
  await writeFile(join(assetsRoot, 'runtime.json'), JSON.stringify({ schema: 1, pythonVersion: '3.12.14', platform: process.platform, arch: process.arch, uv: 'uv', uvVersion: '0.13.7', uvSha256: 'unused', requirements: 'core.lock', wheels: 'wheels', revision: digest(lock), imports: ['six'], files: [] }))
  const config: RuntimeConfig = { basePython: join(root, 'carrier-python'), assetsRoot, environmentRoot: join(root, 'dependencies'), uv: 'fixture-uv', indexUrl: 'https://pypi.org/simple', timeoutMs: 20000 }
  let installFailure = false
  let installGate: ReturnType<typeof barrier> | undefined
  let installEntered: ReturnType<typeof barrier> | undefined
  const runtime = new UvRuntime(config); instances.push(runtime)
  const command = vi.spyOn(runtime, 'command').mockImplementation(async (executable, args) => {
    if (args[0] === '--version') return 'uv 0.13.7\n'
    if (args.includes('import platform;print(platform.python_version())')) return '3.12.14\n'
    if (args[0] === 'venv') {
      const directory = args.at(-1)!
      await mkdir(join(directory, process.platform === 'win32' ? 'Scripts' : 'bin'), { recursive: true })
      await mkdir(join(directory, 'site-packages'))
      await writeFile(join(directory, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'), 'fixture interpreter')
      return ''
    }
    if (args.some(value => value.includes('sysconfig.get_path'))) return JSON.stringify(join(dirname(dirname(executable)), 'site-packages'))
    if (args.some(value => value.includes('__import__'))) {
      const failures = existsSync(join(dirname(dirname(executable)), '.damaged')) ? [{ module: 'six', error: 'ModuleNotFoundError', missing: 'six' }] : []
      if (args.some(value => value.includes('DSH_PYTHON_IMPORTS='))) return 'DSH_PYTHON_IMPORTS=' + JSON.stringify(failures) + '\n'
      if (failures.length) throw new Error('Python dependency operation failed (exit 1).')
    }
    if (args[0] === 'pip' && args[1] === 'compile') return lock
    if (args[0] === 'pip' && args[1] === 'install') {
      installEntered?.release(); await installGate?.promise
      if (installFailure) throw new Error('Fixture dependency installation failed.')
    }
    return ''
  })
  const restart = () => {
    const next = new UvRuntime(config); instances.push(next)
    vi.spyOn(next, 'command').mockImplementation(runtime.command)
    return next
  }
  return { root, config, runtime, command, restart, damage: (root: string) => writeFileSync(join(root, '.damaged'), ''), fail: (value: boolean) => { installFailure = value }, pause: () => { installGate = barrier(); installEntered = barrier(); return { entered: installEntered.promise, release: installGate.release } } }
}

async function declareWheel(f: Awaited<ReturnType<typeof fixture>>, directory?: string) {
  const filename = 'six-1.17.0-py2.py3-none-any.whl'; const body = 'fixture locked wheel'
  const manifest = join(f.config.assetsRoot, 'runtime.json')
  const payload = JSON.parse(await readFile(manifest, 'utf8'))
  payload.files = [{ filename, sha256: digest(body), bytes: Buffer.byteLength(body) }]
  await writeFile(manifest, JSON.stringify(payload))
  if (directory) { await mkdir(directory, { recursive: true }); await writeFile(join(directory, filename), body) }
  return { filename, body }
}

it('uses an explicit absolute verified wheelhouse for offline core without changing the carrier interpreter', async () => {
  const f = await fixture(); const wheelhouse = join(f.root, 'carrier wheelhouse 科研')
  await declareWheel(f, wheelhouse); f.config.wheelhouse = wheelhouse
  await writeFile(f.config.basePython, 'immutable carrier interpreter')
  const result = await f.runtime.prepare()
  const calls = f.command.mock.calls.filter(([, args]) => args[0] === 'pip' && args[1] === 'install')
  expect(calls).toHaveLength(1)
  expect(calls[0]![1]).toEqual(expect.arrayContaining(['--require-hashes', '--only-binary', ':all:', '--offline', '--no-index', '--find-links', wheelhouse]))
  expect(calls[0]![1]).not.toContain('--default-index')
  expect(await readFile(join(result.root, 'requirements.lock'), 'utf8')).toBe(lock)
  expect(await readFile(f.config.basePython, 'utf8')).toBe('immutable carrier interpreter')
  expect(f.command.mock.calls.some(([, args]) => args[0] === 'pip' && args[1] === 'compile')).toBe(false)
})

it('keeps user additions while preparing and reusing a newly shipped core lock', async () => {
  const f = await fixture()
  await f.runtime.install(['user-package==2.0.0'])
  const pointer = join(f.config.environmentRoot, 'env', '.runtime.json')
  const previous = await readFile(pointer, 'utf8')
  const oldRoot = (await f.runtime.prepare()).root
  const nextLock = lock.replace('1.17.0', '1.18.0')
  const manifest = join(f.config.assetsRoot, 'runtime.json')
  const payload = JSON.parse(await readFile(manifest, 'utf8'))
  await writeFile(join(f.config.assetsRoot, 'core.lock'), nextLock)
  await writeFile(manifest, JSON.stringify({ ...payload, revision: digest(nextLock) }))
  f.fail(true)
  const restarted = f.restart()
  await expect(restarted.prepare()).rejects.toThrow('Fixture dependency installation failed')
  expect(await readFile(pointer, 'utf8')).toBe(previous)
  f.fail(false)
  const mock = f.command.getMockImplementation()!
  f.command.mockImplementation(async (executable, args) => {
    if (args[0] === 'pip' && args[1] === 'compile') {
      expect(await readFile(args.at(-1)!, 'utf8')).toBe('user-package==2.0.0\n')
      return nextLock
    }
    return mock(executable, args)
  })
  const updated = await f.restart().prepare()
  expect(updated.root).toBe(oldRoot)
  expect(JSON.parse(await readFile(pointer, 'utf8')).requirements).toEqual(['user-package==2.0.0'])
  expect((await readdir(f.config.environmentRoot)).filter(name => name.startsWith('env.'))).toEqual([])
  expect(existsSync(join(updated.root, '.rollback.json'))).toBe(false)
  expect(await f.restart().prepare()).toEqual(updated)
})

it('converts existing verified backups into a single lock and restores a missing active directory after interruption', async () => {
  const f = await fixture()
  const first = await f.runtime.prepare()
  const previous = join(f.config.environmentRoot, 'env.previous')
  const replaced = join(f.config.environmentRoot, 'env.replaced')
  await cp(first.root, previous, { recursive: true })
  await rename(first.root, replaced)
  const restarted = f.restart()
  expect(await restarted.prepare()).toEqual(first)
  expect(await readFile(join(first.root, 'requirements.lock'), 'utf8')).toBe(lock)
  expect(JSON.parse(await readFile(join(first.root, '.rollback.json'), 'utf8'))).toMatchObject({ directory: first.snapshotRoot, lock })
  expect(existsSync(previous)).toBe(false)
  expect(existsSync(replaced)).toBe(false)
  expect(await restarted.rollback()).toEqual(first)
})

it('shares pinned core libraries with ordinary skills and retires superseded independent environments', async () => {
  const f = await fixture()
  const first = await f.runtime.prepare()
  const redundant = await f.runtime.ensureCapability('skill-existing', ['six'])
  const custom = await f.runtime.ensureCapability('skill-custom', ['six==1.16.0'])
  await writeFile(join(f.config.assetsRoot, 'skill-capabilities.json'), JSON.stringify({
    'skill-existing': ['Six'], 'skill-pin': ['six==1.17.0'], 'skill-custom': ['six==1.16.0'], 'skill-extra': ['six[extra]'],
  }))
  f.command.mockClear()
  const next = f.restart()
  expect(await next.prepare()).toEqual(first)
  expect(await next.ensureCapability('skill-existing', ['Six'])).toEqual(first)
  expect(await next.resolveCapability('skill-pin')).toEqual(first)
  expect(existsSync(redundant.root)).toBe(false)
  expect(existsSync(join(f.config.environmentRoot, 'skill-existing.json'))).toBe(false)
  expect(await next.resolveCapability('skill-custom')).toEqual(custom)
  expect(f.command.mock.calls.some(([, args]) => args[0] === 'venv')).toBe(false)
  const changed = await next.ensureCapability('skill-custom', ['six==1.15.0'])
  expect(changed.root).not.toBe(custom.root)
  expect(existsSync(custom.root)).toBe(false)
  expect(await next.resolveCapability('skill-custom')).toEqual(changed)
  expect((await next.ensureCapability('skill-extra', ['six[extra]'])).root).not.toBe(first.root)
})

it('leaves external directories untouched when the topic store redirects elsewhere', async () => {
  const f = await fixture()
  const outside = join(f.root, 'outside')
  const saved = join(outside, '.discarded-11111111-2222-3333-4444-555555555555')
  await mkdir(outside)
  await writeFile(saved, 'keep')
  await mkdir(f.config.environmentRoot)
  await symlink(outside, join(f.config.environmentRoot, 'environments'), process.platform === 'win32' ? 'junction' : 'dir')
  await expect(f.runtime.prepare()).rejects.toThrow('must not redirect')
  expect(await readFile(saved, 'utf8')).toBe('keep')
})

it('keeps the published topic usable if an old directory is busy during cleanup', async () => {
  const f = await fixture()
  const old = await f.runtime.ensureCapability('skill-extra', ['old-package'])
  const move = vi.mocked(rename).getMockImplementation()!
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(rename).mockImplementation((from, to) => from === old.root
    ? Promise.reject(new Error('Fixture busy directory')) : move(from, to))
  const updated = await f.runtime.ensureCapability('skill-extra', ['new-package'])
  expect(warning).toHaveBeenCalledOnce()
  expect(await f.runtime.resolveCapability('skill-extra')).toEqual(updated)
  expect(existsSync(updated.executable)).toBe(true)
})

it('rejects a changed rollback lock before installing and preserves the active environment', async () => {
  const f = await fixture()
  await f.runtime.install(['requests'])
  const active = await f.runtime.prepare()
  const path = join(active.root, '.rollback.json')
  const saved = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({ ...saved, lock: 'modified' }))
  f.command.mockClear()
  await expect(f.runtime.rollback()).rejects.toThrow('rollback metadata')
  expect(f.command).not.toHaveBeenCalled()
  expect(await f.runtime.prepare()).toEqual(active)
})

it('prepares a science capability once and reuses it offline without moving core or rollback pointers', async () => {
  const f = await fixture()
  await f.runtime.prepare()
  const core = await readFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'utf8')
  const spec: ScienceCapability = { id: 'skill-science-fixture', pythonVersion: '3.12.14', revision: 'a'.repeat(64), requirements: ['six==1.17.0'], imports: ['six'] }
  await expect(f.runtime.resolveScienceCapability(spec)).rejects.toMatchObject({ code: 'missing' })
  const [first, second] = await Promise.all([f.runtime.ensureScienceCapability(spec), f.runtime.ensureScienceCapability(spec)])
  expect(second).toEqual(first)
  const creates = f.command.mock.calls.filter(([, args]) => args[0] === 'venv')
  expect(creates).toHaveLength(2)
  expect(await f.runtime.resolveScienceCapability(spec)).toEqual(first)
  expect(await readFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'utf8')).toBe(core)
  await expect(readFile(join(f.config.environmentRoot, 'env.previous', '.runtime.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  f.fail(true)
  const next = { ...spec, revision: 'b'.repeat(64) }
  await expect(f.runtime.ensureScienceCapability(next)).rejects.toThrow('Fixture dependency')
  expect(f.runtime.phase).toBe('ready')
  expect(await f.runtime.resolveScienceCapability(spec)).toEqual(first)
  expect(await readFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'utf8')).toBe(core)
})

it('uses a separately managed Python 3.14 for science without changing the core interpreter', async () => {
  const f = await fixture()
  await f.runtime.prepare()
  const original = f.command.getMockImplementation()!
  const python314 = join(f.config.environmentRoot, 'interpreters', 'python314.exe')
  const scienceRoots = new Set<string>()
  let downloaded = false
  f.command.mockImplementation(async (executable, args, downloads) => {
    if (args[0] === 'python' && args[1] === 'find') {
      if (!downloaded) throw new Error('Not installed')
      return python314
    }
    if (args[0] === 'python' && args[1] === 'install') { expect(downloads).toBe(true); downloaded = true; return '' }
    if (args[0] === 'venv' && args.includes(python314)) scienceRoots.add(args.at(-1)!)
    if (args.includes('import platform;print(platform.python_version())') && (executable === python314 || scienceRoots.has(dirname(dirname(executable))))) return '3.14.0\n'
    return original(executable, args, downloads)
  })
  const spec: ScienceCapability = { id: 'skill-science-py314', pythonVersion: '3.14.0', revision: 'c'.repeat(64), requirements: ['six==1.17.0'], imports: ['six'] }
  const prepared = await f.runtime.ensureScienceCapability(spec)
  expect(await f.runtime.resolveScienceCapability(spec)).toEqual(prepared)
  expect(f.command.mock.calls.find(([, args]) => args[0] === 'pip' && args[1] === 'compile')?.[1]).toContain(python314)
  expect((await f.runtime.prepare()).root).not.toBe(prepared.root)
})

it('downloads the same hash-locked core from the configured index when npm omits the default wheelhouse', async () => {
  const f = await fixture(); await declareWheel(f)
  const result = await f.runtime.prepare()
  const args = f.command.mock.calls.find(([, args]) => args[0] === 'pip' && args[1] === 'install')![1]
  expect(args).toEqual(expect.arrayContaining(['--require-hashes', '--only-binary', ':all:', '--default-index', f.config.indexUrl]))
  expect(args).not.toContain('--offline'); expect(args).not.toContain('--no-index'); expect(args).not.toContain('--find-links')
  expect(await readFile(join(result.root, 'requirements.lock'), 'utf8')).toBe(lock)
  expect(f.command.mock.calls.some(([, args]) => args[0] === 'pip' && args[1] === 'compile')).toBe(false)
})

it('uses an explicitly configured verified wheel directory offline', async () => {
  const f = await fixture(); const directory = join(f.config.assetsRoot, 'wheels'); await declareWheel(f, directory)
  f.config.wheelhouse = directory
  await f.runtime.prepare()
  const args = f.command.mock.calls.find(([, args]) => args[0] === 'pip' && args[1] === 'install')![1]
  expect(args).toEqual(expect.arrayContaining(['--offline', '--no-index', '--find-links', directory]))
  expect(args).not.toContain('--default-index')
})

it.each(['relative', 'missing', 'missing-file', 'checksum', 'bytes'])('fails a %s explicit wheelhouse before executing uv instead of using the index', async kind => {
  const f = await fixture(); const directory = join(f.root, 'explicit-wheels')
  const declared = await declareWheel(f, kind === 'missing' ? undefined : directory)
  f.config.wheelhouse = kind === 'relative' ? 'relative-wheels' : directory
  if (kind === 'missing-file') await rm(join(directory, declared.filename))
  if (kind === 'checksum') await writeFile(join(directory, declared.filename), declared.body.replace('locked', 'broken'))
  if (kind === 'bytes') await writeFile(join(directory, declared.filename), declared.body + 'extra')
  await expect(f.runtime.prepare()).rejects.toThrow()
  expect(f.command).not.toHaveBeenCalled()
  expect(f.runtime.phase).toBe('failed')
  await expect(readFile(join(f.config.environmentRoot, 'env', '.runtime.json'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('retains the committed generation and cleans staging when an addition fails', async () => {
  const f = await fixture(); const first = await f.runtime.prepare()
  const receipt = await readFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'utf8')
  f.fail(true)
  await expect(f.runtime.install(['requests'])).rejects.toThrow('Fixture dependency')
  expect(await readFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'utf8')).toBe(receipt)
  expect(await readdir(join(f.config.environmentRoot, 'environments'))).toEqual([])
  expect(await f.runtime.prepare()).toEqual(first)
  expect(f.runtime.phase).toBe('ready')
  expect(process.env.ZEROWALL_PYTHON_ENV_ROOT).toBe(first.root)
})

it('keeps the shared environment ready while an optional topic prepares', async () => {
  const f = await fixture(); const first = await f.runtime.prepare()
  const gate = f.pause(); const installing = f.runtime.ensureCapability('skill-topic', ['requests'])
  await gate.entered
  expect(f.runtime.phase).toBe('ready')
  expect(await f.runtime.prepare()).toEqual(first)
  gate.release(); const topic = await installing
  expect(topic.root).not.toBe(first.root)
  expect(f.runtime.phase).toBe('ready')
  expect(await f.runtime.resolveCapability('skill-topic')).toEqual(topic)
})

it('keeps active unchanged when receipt persistence fails', async () => {
  const f = await fixture(); const first = await f.runtime.prepare()
  const receipt = await readFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'utf8')
  const move = vi.mocked(rename).getMockImplementation()!
  vi.mocked(rename).mockImplementation((from, to) => from === first.root
    ? Promise.reject(new Error('Fixture replacement failed')) : move(from, to))
  await expect(f.runtime.install(['requests'])).rejects.toThrow()
  expect(await readFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'utf8')).toBe(receipt)
  expect(await f.runtime.prepare()).toEqual(first)
  expect(await readdir(join(f.config.environmentRoot, 'environments'))).toEqual([])
})

it('keeps the active environment and previous lock intact when rollback cannot commit', async () => {
  const f = await fixture(); const first = await f.runtime.prepare(); await f.runtime.install(['requests'])
  const second = await f.runtime.prepare()
  const active = join(first.root, '.runtime.json'); const previous = join(first.root, '.rollback.json')
  expect(JSON.parse(await readFile(previous, 'utf8'))).toMatchObject({ lock, directory: first.snapshotRoot })
  expect((await readdir(f.config.environmentRoot)).filter(name => name.startsWith('env.'))).toEqual([])
  const activeBefore = await readFile(active, 'utf8'); const previousBefore = await readFile(previous, 'utf8')
  vi.mocked(rename).mockRejectedValueOnce(new Error('Fixture receipt commit failed.'))
  await expect(f.runtime.rollback()).rejects.toThrow('Fixture receipt commit')
  expect(await readFile(active, 'utf8')).toBe(activeBefore)
  expect(await readFile(previous, 'utf8')).toBe(previousBefore)
  expect(await f.runtime.prepare()).toEqual(second)
  expect(process.env.ZEROWALL_PYTHON_ENV_ROOT).toBe(second.root)
  expect(await f.runtime.rollback()).toEqual(first)
  expect(await f.runtime.rollback()).toEqual(first)
  expect(await readFile(previous, 'utf8')).toBe(previousBefore)
  await f.runtime.install(['httpx'])
  expect(JSON.parse(await readFile(previous, 'utf8')).directory).toBe(JSON.parse(previousBefore).directory)
})

it('keeps a failed initial attempt failed until an explicit retry', async () => {
  const f = await fixture(); f.fail(true)
  await expect(f.runtime.prepare()).rejects.toThrow('Fixture dependency')
  const calls = f.command.mock.calls.length
  f.fail(false)
  await expect(f.runtime.prepare()).rejects.toThrow('Fixture dependency')
  await expect(f.runtime.resolveCapability('skill-test')).rejects.toThrow('Fixture dependency')
  expect(f.command.mock.calls).toHaveLength(calls)
  expect((await f.runtime.retry()).root).toBe(join(f.config.environmentRoot, 'env'))
  expect(f.runtime.phase).toBe('ready')
})

it('rebuilds unreadable core imports only on explicit retry, retaining exact additions and the healthy rollback target', async () => {
  const f = await fixture(); const first = await f.runtime.prepare()
  const exactLock = lock + '# resolved additional dependencies\n'
  await f.runtime.installLocked(['requests==2.32.5'], exactLock, first.snapshotRoot)
  const broken = await f.runtime.prepare(); f.damage(broken.root)
  const active = join(first.root, '.runtime.json'); const previous = join(first.root, '.rollback.json')
  const previousBefore = await readFile(previous, 'utf8')
  const next = f.restart()
  await expect(next.prepare()).rejects.toThrow()
  expect(next.error).toMatchSnapshot()
  const calls = f.command.mock.calls.length
  await expect(next.prepare()).rejects.toThrow()
  expect(f.command.mock.calls).toHaveLength(calls)
  const repaired = await next.retry()
  expect(repaired.root).toBe(broken.root)
  expect(repaired.snapshotRoot).not.toBe(broken.snapshotRoot)
  expect(await readFile(join(repaired.root, 'requirements.lock'), 'utf8')).toBe(exactLock)
  expect(JSON.parse(await readFile(active, 'utf8')).requirements).toEqual(['requests==2.32.5'])
  expect(await readFile(previous, 'utf8')).toBe(previousBefore)
  expect((await readdir(f.config.environmentRoot)).filter(name => name.startsWith('env.'))).toEqual([])
  expect(f.command.mock.calls.filter(([, args]) => args[1] === 'install').at(-1)![1]).toContain('--no-cache')
  expect(await next.rollback()).toEqual(first)
})

it('retains both receipts and removes a failed repair candidate before a later retry succeeds', async () => {
  const f = await fixture(); await f.runtime.prepare(); await f.runtime.install(['requests'])
  const broken = await f.runtime.prepare(); f.damage(broken.root)
  const active = join(broken.root, '.runtime.json'); const previous = join(broken.root, '.rollback.json')
  const activeBefore = await readFile(active, 'utf8'); const previousBefore = await readFile(previous, 'utf8')
  const next = f.restart(); await expect(next.prepare()).rejects.toThrow()
  f.fail(true); await expect(next.retry()).rejects.toThrow('Fixture dependency')
  expect(await readFile(active, 'utf8')).toBe(activeBefore)
  expect(await readFile(previous, 'utf8')).toBe(previousBefore)
  expect(await readdir(join(f.config.environmentRoot, 'environments'))).toEqual([])
  f.fail(false); await next.retry()
  expect(next.phase).toBe('ready')
})

it('reuses a generation repaired by another Host before retry obtains the writer', async () => {
  const f = await fixture(); const broken = await f.runtime.prepare(); f.damage(broken.root)
  const next = f.restart(); const other = f.restart()
  await expect(next.prepare()).rejects.toThrow(); await expect(other.prepare()).rejects.toThrow()
  const repaired = await other.retry(); const calls = f.command.mock.calls.length
  expect(await next.retry()).toEqual(repaired)
  expect(f.command.mock.calls.slice(calls).some(([, args]) => args[0] === 'venv')).toBe(false)
})

it.each(['private-token', 'no-marker-12345678[]', 'DSH_PYTHON_IMPORTS=[{"module":"six","error":"Exception","missing":"https://user:password@example.org"}]'])('rejects invalid import results without reflecting child output or rebuilding', async output => {
  const f = await fixture(); await f.runtime.prepare()
  const next = f.restart()
  vi.spyOn(next, 'command').mockImplementation((executable, args, downloads) => args.some(value => value.includes('DSH_PYTHON_IMPORTS=')) ? Promise.resolve(output) : f.runtime.command(executable, args, downloads))
  f.command.mockClear()
  await expect(next.prepare()).rejects.toThrow('invalid result')
  await expect(next.retry()).rejects.toThrow('invalid result')
  expect(next.error).not.toContain(output)
  expect(f.command.mock.calls.some(([, args]) => args[0] === 'venv')).toBe(false)
})

it('cancels a repair before publication and retains the damaged generation for diagnostics', async () => {
  const f = await fixture(); const broken = await f.runtime.prepare(); f.damage(broken.root)
  const active = join(f.config.environmentRoot, 'env', '.runtime.json'); const before = await readFile(active, 'utf8')
  const next = f.restart(); await expect(next.prepare()).rejects.toThrow()
  const gate = f.pause(); const retrying = next.retry(); const settled = expect(retrying).rejects.toThrow()
  await gate.entered
  const disposing = next.dispose(); gate.release(); await Promise.all([settled, disposing])
  expect(await readFile(active, 'utf8')).toBe(before)
  const entries = await readdir(f.config.environmentRoot)
  expect(entries).toContain('env')
  expect(entries.filter(name => name.startsWith('.discarded-'))).toHaveLength(1)
})

it('resolves capabilities without starting preparation or installing a missing topic', async () => {
  const f = await fixture()
  await expect(f.runtime.resolveCapability('skill-core')).rejects.toThrow('SKILL_DEPENDENCIES_MISSING')
  expect(f.command).not.toHaveBeenCalled()
  await f.runtime.prepare(); f.command.mockClear()
  await expect(f.runtime.resolveCapability('skill-test')).rejects.toThrow('SKILL_DEPENDENCIES_MISSING')
  expect(f.command).not.toHaveBeenCalled()
})

it('rejects a second writer while the first holds its transaction and preserves both additions on retry', async () => {
  const f = await fixture(); await f.runtime.prepare()
  const second = new UvRuntime(f.config); instances.push(second)
  vi.spyOn(second, 'command').mockImplementation(f.runtime.command)
  await second.prepare()
  const gate = f.pause(); const installing = f.runtime.install(['requests']); await gate.entered
  await expect(second.install(['httpx'])).rejects.toThrow('another Host')
  gate.release(); await installing
  await second.install(['httpx'])
  const saved = JSON.parse(await readFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'utf8'))
  expect(saved.requirements).toEqual(['requests', 'httpx'])
})

it('reclaims a dead writer once without allowing concurrent stale-lock cleanup to remove a new owner', async () => {
  const f = await fixture(); await f.runtime.prepare()
  const second = new UvRuntime(f.config); instances.push(second)
  vi.spyOn(second, 'command').mockImplementation(f.runtime.command); await second.prepare()
  await writeFile(join(f.config.environmentRoot, 'writer.lock'), JSON.stringify({ pid: 2147483000 }))
  const kill = process.kill.bind(process)
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === 2147483000) throw Object.assign(new Error('Fixture owner is gone.'), { code: 'ESRCH' })
    return kill(pid, signal)
  })
  const gate = f.pause()
  const settled = Promise.allSettled([f.runtime.install(['requests']), second.install(['httpx'])])
  await gate.entered
  expect(JSON.parse(await readFile(join(f.config.environmentRoot, 'writer.lock'), 'utf8')).pid).toBe(process.pid)
  gate.release()
  const results = await settled
  expect(results.filter(row => row.status === 'fulfilled')).toHaveLength(1)
  expect(results.filter(row => row.status === 'rejected')).toHaveLength(1)
  const firstFailed = results[0]!.status === 'rejected'
  await (firstFailed ? f.runtime.install(['requests']) : second.install(['httpx']))
  const saved = JSON.parse(await readFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'utf8'))
  expect(saved.requirements.sort()).toEqual(['httpx', 'requests'])
})

it('cancels a staging transaction before pointer publication and refuses new work after disposal', async () => {
  const f = await fixture(); const first = await f.runtime.prepare()
  const receipt = await readFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'utf8')
  const gate = f.pause(); const installing = f.runtime.install(['requests']); const settled = expect(installing).rejects.toThrow()
  await gate.entered
  const disposing = f.runtime.dispose(); gate.release()
  await Promise.all([settled, disposing])
  expect(await readFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'utf8')).toBe(receipt)
  expect(process.env.ZEROWALL_PYTHON_ENV_ROOT).toBe(first.root)
  await expect(f.runtime.prepare()).rejects.toThrow('cancelled')
  const entries = await readdir(f.config.environmentRoot)
  expect(entries).toContain('env')
  expect(entries.filter(name => name.startsWith('.discarded-'))).toHaveLength(1)
  const next = f.restart()
  await next.prepare(); await next.install(['httpx'])
  expect((await readdir(f.config.environmentRoot)).some(name => name.startsWith('.discarded-'))).toBe(false)
})

it.each(['isolated', 'checksum', 'directory'])('rejects a changed %s receipt without installing a replacement', async kind => {
  const f = await fixture(); await f.runtime.prepare()
  const file = join(f.config.environmentRoot, 'env', '.runtime.json'); const saved = JSON.parse(await readFile(file, 'utf8'))
  if (kind === 'isolated') saved.isolated = true
  if (kind === 'checksum') saved.lockSha256 = 'b'.repeat(64)
  if (kind === 'directory') saved.directory = '../outside'
  await writeFile(file, JSON.stringify(saved))
  const second = new UvRuntime(f.config); instances.push(second)
  const command = vi.spyOn(second, 'command').mockImplementation(f.runtime.command)
  await expect(second.prepare()).rejects.toThrow()
  await expect(second.retry()).rejects.toThrow()
  expect(command.mock.calls.some(([, args]) => args[0] === 'venv')).toBe(false)
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(saved)
})

it('rejects an environment directory redirected outside the dependency store', async () => {
  const f = await fixture(); await f.runtime.prepare()
  const directory = join(f.config.environmentRoot, 'env')
  const outside = join(f.root, 'outside'); await mkdir(outside)
  await rm(directory, { recursive: true }); await symlink(outside, directory, process.platform === 'win32' ? 'junction' : 'dir')
  const second = new UvRuntime(f.config); instances.push(second)
  const command = vi.spyOn(second, 'command').mockImplementation(f.runtime.command)
  await expect(second.prepare()).rejects.toThrow('must not redirect')
  expect(command.mock.calls.some(([, args]) => args.some(value => value.includes('sysconfig.get_path')))).toBe(false)
})

it('does not reflect malformed receipt contents in preparation failures', async () => {
  const f = await fixture(); await f.runtime.prepare()
  await writeFile(join(f.config.environmentRoot, 'env', '.runtime.json'), 'private-token-should-not-appear')
  const second = new UvRuntime(f.config); instances.push(second)
  vi.spyOn(second, 'command').mockImplementation(f.runtime.command)
  await expect(second.prepare()).rejects.toThrow('Python environment receipt is invalid')
  expect(second.error).not.toContain('private-token')
})

it('waits for active diagnostic children to exit on disposal and hides their error output', async () => {
  const f = await fixture(); f.command.mockRestore()
  vi.stubEnv('TEST_PYTHON_API_TOKEN', 'secret-value')
  expect(await f.runtime.command(process.execPath, ['-e', 'console.log(process.env.TEST_PYTHON_API_TOKEN ?? "absent")'])).toContain('absent')
  await expect(f.runtime.command(process.execPath, ['-e', 'process.stderr.write("https://user:password@example.org/?token=secret-value");process.exit(1)'])).rejects.toThrow('exit 1')
  const child = f.runtime.command(process.execPath, ['-e', 'setInterval(()=>{},1000)'])
  const settled = expect(child).rejects.toThrow('cancelled')
  await f.runtime.dispose(); await settled
})
