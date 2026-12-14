/** uv stages and verifies dependency changes before replacing the one shared core environment. */
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { pythonRuntimeEnvironment, type PythonRuntimePaths } from '../shared/runtime-path.js'
import { clearDiscardedEnvironments, discardEnvironment, renameEnvironment } from './discarded-environments.js'
import { acquireRuntimeWriter } from '../shared/runtime-leases.js'
import { ScienceCapabilityError, type ScienceCapability } from './science-capabilities.js'

const hash = (body: string | Buffer) => createHash('sha256').update(body).digest('hex')
const Payload = z.object({ schema: z.literal(1), pythonVersion: z.string(), platform: z.string(), arch: z.string(), uv: z.string(), uvVersion: z.string(), uvSha256: z.string(), requirements: z.string(), wheels: z.string(), revision: z.string(), imports: z.array(z.string()), files: z.array(z.object({ filename: z.string(), sha256: z.string(), bytes: z.number() })) })
const Receipt = z.object({ schema: z.literal(1), identity: z.string().regex(/^[a-f0-9]{24}$/u), directory: z.uuid(), requirements: z.array(z.string()), lockSha256: z.string().regex(/^[a-f0-9]{64}$/u), isolated: z.boolean() })
const Rollback = Receipt.extend({ lock: z.string() })
const ModuleName = z.string().max(200).regex(/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/u)
const ImportFailures = z.array(z.object({ module: ModuleName, error: z.enum(['ModuleNotFoundError', 'ImportError', 'Exception']), missing: ModuleName.nullable() }))

class PythonImportError extends Error {}
type Receipt = z.infer<typeof Receipt>
type Payload = z.infer<typeof Payload>
/** Locations come from the carrier or profile, independently of installation directories. */
export interface RuntimeConfig { basePython: string; environmentRoot: string; assetsRoot: string; uv: string; indexUrl: string; timeoutMs: number; wheelhouse?: string; downloadAttempts?: number }
/** The active core path stays fixed. Replacements wait for running consumers to release it. */
export class UvRuntime {
  private readonly controller = new AbortController()
  private pending: Promise<PythonRuntimePaths> | undefined
  private active: PythonRuntimePaths | undefined
  private running: Promise<void> = Promise.resolve()
  private readonly commands = new Set<Promise<string>>()
  private payload: Payload | undefined
  private executable: string | undefined
  private wheelhouse: string | undefined
  private base = ''
  private identity = ''
  private readonly coreTopics = new Set<string>()
  phase: 'idle' | 'checking' | 'downloading' | 'installing' | 'verifying' | 'ready' | 'failed' = 'idle'
  error: string | undefined
  constructor(readonly config: RuntimeConfig) {}

  /** Wait for startup preparation. A failed attempt is retried only by an explicit retry action. */
  prepare(): Promise<PythonRuntimePaths> {
    if (this.controller.signal.aborted) return Promise.reject(new Error('Python dependency preparation was cancelled.'))
    if (this.active) return Promise.resolve(this.active)
    return this.pending ??= this.prepareCore()
  }

  /** Retry failed preparation, rebuilding invalid imports from the saved lock in a fresh generation. */
  retry(): Promise<PythonRuntimePaths> {
    if (!this.controller.signal.aborted && !this.active && this.phase === 'failed') this.pending = this.prepareCore(true)
    return this.prepare()
  }

  private asset(path: string): string {
    const result = resolve(this.config.assetsRoot, path)
    const local = relative(this.config.assetsRoot, result)
    if (!local || isAbsolute(local) || local === '..' || local.startsWith('../') || local.startsWith('..\\')) throw new Error('Invalid Python resource path.')
    return result
  }

  private async prepareCore(repair = false): Promise<PythonRuntimePaths> {
    this.phase = 'checking'; this.error = undefined
    try {
      const manifest = await readFile(join(this.config.assetsRoot, 'runtime.json'), 'utf8')
      let payload: Payload
      try { payload = Payload.parse(JSON.parse(manifest)) }
      catch (error) { throw new Error('Python dependency resource manifest is invalid. Restore matching resources before retrying.') }
      if (payload.platform !== process.platform || payload.arch !== process.arch) throw new Error('Python dependency resources do not match this platform.')
      const core = await readFile(this.asset(payload.requirements), 'utf8')
      if (hash(core) !== payload.revision) throw new Error('Python core lock checksum mismatch.')
      await this.loadCoreTopics(core)
      this.executable = this.config.uv || await verifiedUvExecutable(this.asset(payload.uv), payload.uvSha256, this.config.environmentRoot)
      this.payload = payload
      this.wheelhouse = await this.resolveWheelhouse(payload)
      if ((await this.command(this.uv(), ['--version'])).trim().split(' ').slice(0, 2).join(' ') !== `uv ${payload.uvVersion}`) throw new Error('The configured uv version does not match the dependency payload.')
      this.base = this.config.basePython || await this.fallbackPython(payload)
      if (!isAbsolute(this.base)) throw new Error('DSH_PYTHON_EXECUTABLE must be an absolute interpreter path.')
      const version = await this.command(this.base, ['-I', '-B', '-c', 'import platform;print(platform.python_version())'])
      if (version.trim() !== payload.pythonVersion) throw new Error('Python dependency resources must match the bundled interpreter version.')
      this.identity = hash(this.base + '\0' + (process.env.ZEROWALL_PYTHON_BASE_REVISION ?? '') + '\0' + payload.revision).slice(0, 24)
      const paths = await this.withWriter(async () => {
        await this.recoverCore()
        const saved = await this.readEnvironment('active')
        if (!saved) {
          const previous = await this.readReceipt('active')
          if (previous?.isolated) throw new Error('Python environment receipt does not match the requested environment.')
          const additions = previous?.requirements ?? []
          this.validateRequirements(additions)
          return this.createEnvironment('active', additions, false)
        }
        try { await this.probe(saved, payload.imports) }
        catch (error) {
          if (!repair || !(error instanceof PythonImportError)) throw error
          const receipt = (await this.readReceipt('active'))!
          return this.createEnvironment('active', receipt.requirements, false, await readFile(join(saved.root, 'requirements.lock'), 'utf8'), true)
        }
        await this.cleanupAfterCommit()
        return saved
      })
      this.publish(paths)
      return paths
    } catch (error) {
      this.phase = 'failed'; this.error = error instanceof Error ? error.message : String(error)
      throw error
    }
  }

  private async loadCoreTopics(core: string): Promise<void> {
    this.coreTopics.clear()
    const filename = this.asset('skill-capabilities.json')
    let body: string
    try { body = await readFile(filename, 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
    const normalize = (name: string) => name.toLowerCase().replace(/[._-]+/gu, '-')
    const packages = new Map<string, string>()
    for (const match of core.matchAll(/^([\w.-]+)==([\w.+-]+)(?=[ \t]*(?:\\|--hash=|\r?$))/gmu)) {
      packages.set(normalize(match[1]!), match[2]!)
    }
    const topics = z.record(z.string(), z.array(z.string())).parse(JSON.parse(body))
    for (const [id, requirements] of Object.entries(topics)) {
      if (id.startsWith('skill-science-') || !/^skill-[a-z0-9][a-z0-9-]*$/u.test(id)) continue
      if (requirements.every(requirement => {
        const match = /^([\w.-]+)(?:==([\w.+-]+))?$/u.exec(requirement)
        if (!match) return false
        const version = packages.get(normalize(match[1]!))
        return version !== undefined && (!match[2] || version === match[2])
      })) this.coreTopics.add(id)
    }
  }

  /** @returns The version reported by the verified uv executable. */
  async uvVersion(): Promise<string> { await this.prepare(); return (await this.command(this.uv(), ['--version'])).trim() }

  private uv(): string {
    if (!this.executable) throw new Error('Python dependency preparation has not verified uv.')
    return this.executable
  }

  private async resolveWheelhouse(payload: Payload): Promise<string | undefined> {
    const configured = this.config.wheelhouse
    if (!configured) return undefined
    if (configured && !isAbsolute(configured)) throw new Error('ZEROWALL_PYTHON_WHEELHOUSE must be an absolute wheel directory.')
    const directory = configured
    let directoryInfo
    try { directoryInfo = await stat(directory) }
    catch (error) {
      throw new Error('The configured Python wheel directory is unavailable. Restore it before retrying dependency preparation.')
    }
    if (!directoryInfo.isDirectory()) throw new Error('The Python wheel location must be a directory.')
    for (const file of payload.files) {
      this.controller.signal.throwIfAborted()
      if (basename(file.filename) !== file.filename) throw new Error('Invalid wheel resource path.')
      let body: Buffer
      try { body = await readFile(join(directory, file.filename)) }
      catch (error) { throw new Error('A locked Python wheel is missing or unreadable. Restore the wheel directory before retrying.') }
      if (body.length !== file.bytes || hash(body) !== file.sha256) throw new Error('Python wheel checksum mismatch. Restore the wheel directory before retrying.')
    }
    this.controller.signal.throwIfAborted()
    return directory
  }

  private async fallbackPython(payload: Payload): Promise<string> {
    const directory = join(this.config.environmentRoot, 'interpreters')
    await this.command(this.uv(), ['python', 'install', '--no-config', '--no-bin', ...(process.platform === 'win32' ? ['--no-registry'] : []), '--install-dir', directory, payload.pythonVersion], true)
    return (await this.command(this.uv(), ['python', 'find', '--no-config', '--managed-python', '--no-python-downloads', payload.pythonVersion])).trim()
  }

  private async paths(root: string, snapshotRoot = root): Promise<PythonRuntimePaths> {
    const resolvedRoot = await realpath(root)
    if (relative(await realpath(dirname(root)), resolvedRoot) !== basename(root)) throw new Error('Python environment directory must not redirect to another location.')
    const executable = join(root, ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']))
    const output = await this.command(executable, ['-I', '-B', '-X', 'utf8', '-c', 'import sysconfig,json;print(json.dumps(sysconfig.get_path("purelib")))'])
    let sitePackages: string
    try { sitePackages = z.string().parse(JSON.parse(output)) }
    catch (error) { throw new Error('Python did not report a valid dependency directory.') }
    const local = relative(root, sitePackages)
    const resolvedLocal = relative(resolvedRoot, await realpath(sitePackages))
    if (!local || isAbsolute(local) || local === '..' || local.startsWith('../') || local.startsWith('..\\') || !(await stat(sitePackages)).isDirectory() || isAbsolute(resolvedLocal) || resolvedLocal === '..' || resolvedLocal.startsWith('../') || resolvedLocal.startsWith('..\\')) throw new Error('Invalid uv dependency directory.')
    return { root, executable, sitePackages, snapshotRoot }
  }

  private fixedRoot(topic: 'active' | 'previous' | 'staging' | 'replaced'): string {
    return join(this.config.environmentRoot, topic === 'active' ? 'env' : `env.${topic}`)
  }

  private async fixedReceipt(topic: 'active' | 'previous' | 'replaced'): Promise<Receipt | undefined> {
    const root = this.fixedRoot(topic)
    let info
    try { info = await lstat(root) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error }
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Python environment directory must not redirect to another location.')
    const receipt = await this.parseReceipt(join(root, '.runtime.json'))
    if (!receipt) throw new Error('Python environment receipt is missing. Restore its saved metadata before retrying.')
    return receipt
  }

  private async recoverCore(): Promise<void> {
    const active = this.fixedRoot('active')
    const replaced = await this.fixedReceipt('replaced')
    if (!await this.fixedReceipt('active')) {
      const source = replaced ? 'replaced' : await this.fixedReceipt('previous') ? 'previous' : undefined
      if (source === undefined) return
      const release = await acquireRuntimeWriter(active, undefined, this.controller.signal)
      try { await renameEnvironment(this.fixedRoot(source), active) }
      finally { await release() }
    }
  }

  private async saveRollback(root: string, previous: string, receipt: Receipt): Promise<void> {
    const lock = await readFile(join(previous, 'requirements.lock'), 'utf8')
    if (hash(lock) !== receipt.lockSha256 || receipt.isolated) throw new Error('Python environment receipt checksum mismatch.')
    await writeFile(join(root, '.rollback.json'), JSON.stringify({ ...receipt, lock }) + '\n', { flag: 'wx', flush: true })
  }

  /** A committed replacement must remain usable even when Windows still has an old DLL open. */
  private async cleanupAfterCommit(old?: Receipt): Promise<void> {
    try {
      if (old) await this.retireTopic(old)
      else await this.retirePreviousCore()
    } catch (error) {
      if (!this.controller.signal.aborted) console.warn('Python environment cleanup incomplete. Close running Python tasks and restart.', (error as NodeJS.ErrnoException).code)
    }
  }

  /** Reclaim only verified, app-owned copies after a successful install or a verified restart. */
  private async retirePreviousCore(): Promise<void> {
    for (const name of ['previous', 'replaced'] as const) {
      const receipt = await this.fixedReceipt(name)
      if (!receipt || receipt.isolated) continue
      const path = this.fixedRoot(name)
      if (hash(await readFile(join(path, 'requirements.lock'))) !== receipt.lockSha256) continue
      if (name === 'previous' && receipt.identity === this.identity && !await this.rollbackMetadata()) {
        await this.saveRollback(this.fixedRoot('active'), path, receipt)
      }
      await discardEnvironment(path, this.controller.signal)
    }
    for (const name of await readdir(this.config.environmentRoot)) {
      if (!name.endsWith('.json')) continue
      const topic = name.slice(0, -5)
      if (!this.coreTopics.has(topic)) continue
      const receipt = await this.readReceipt(topic)
      if (!receipt?.isolated) continue
      if (await this.retireTopic(receipt)) await rm(this.pointer(topic))
    }
  }

  private async retireTopic(receipt: Receipt): Promise<boolean> {
    const parent = join(this.config.environmentRoot, 'environments')
    const root = join(parent, receipt.directory)
    if (!(await lstat(parent)).isDirectory() || !(await lstat(root)).isDirectory()) return false
    if (hash(await readFile(join(root, 'requirements.lock'))) !== receipt.lockSha256) return false
    const release = await acquireRuntimeWriter(root, undefined, this.controller.signal)
    try { await discardEnvironment(root, this.controller.signal); return true }
    finally { await release() }
  }

  private async rollbackMetadata(): Promise<z.infer<typeof Rollback> | undefined> {
    let text: string
    try { text = await readFile(join(this.fixedRoot('active'), '.rollback.json'), 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error }
    let previous: z.infer<typeof Rollback>
    try { previous = Rollback.parse(JSON.parse(text)) }
    catch (error) { throw new Error('Python rollback metadata is invalid. Check the saved dependency lock.') }
    if (previous.identity !== this.identity || previous.isolated || hash(previous.lock) !== previous.lockSha256) {
      throw new Error('Python rollback metadata does not match the current runtime or saved dependency lock.')
    }
    this.validateRequirements(previous.requirements)
    return previous
  }

  private pointer(topic: string): string { return join(this.config.environmentRoot, `${topic}.json`) }

  private async readReceipt(topic: string): Promise<Receipt | undefined> {
    if (topic === 'active') {
      const fixed = await this.fixedReceipt(topic)
      if (fixed) return fixed
    }
    return this.parseReceipt(this.pointer(topic))
  }

  private async parseReceipt(file: string): Promise<Receipt | undefined> {
    let body: string
    try { body = await readFile(file, 'utf8') }
    catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined; throw error }
    try { return Receipt.parse(JSON.parse(body)) }
    catch (error) { throw new Error('Python environment receipt is invalid. Restore its saved metadata before retrying.') }
  }

  private async readEnvironment(topic: string): Promise<PythonRuntimePaths | undefined> {
    const core = topic === 'active'
    const receipt = core ? await this.fixedReceipt(topic) : await this.readReceipt(topic)
    if (!receipt || receipt.identity !== this.identity) return undefined
    if (receipt.isolated === core) throw new Error('Python environment receipt does not match the requested environment.')
    this.validateRequirements(receipt.requirements)
    const root = core ? this.fixedRoot(topic) : join(this.config.environmentRoot, 'environments', receipt.directory)
    const paths = await this.paths(root, core ? receipt.directory : root)
    if (hash(await readFile(join(paths.root, 'requirements.lock'))) !== receipt.lockSha256) throw new Error('Python environment receipt checksum mismatch.')
    return paths
  }

  private async createEnvironment(topic: string, requirements: readonly string[], isolated: boolean, suppliedLock?: string, repair = false, science?: { python: string; identity: string; imports: readonly string[] }, restore?: z.infer<typeof Rollback>): Promise<PythonRuntimePaths> {
    const payload = this.payload!
    const directory = restore?.directory ?? randomUUID()
    const root = topic === 'active'
      ? this.fixedRoot('staging')
      : join(this.config.environmentRoot, 'environments', directory)
    await mkdir(dirname(root), { recursive: true })
    try {
    if (topic === 'active') await discardEnvironment(root, this.controller.signal)
    if (!this.active) this.phase = 'installing'
    await this.command(this.uv(), ['venv', '--no-config', '--python', science?.python ?? this.base, '--no-python-downloads',
      ...(!isolated ? ['--system-site-packages', '--relocatable'] : []), root])
    const paths = await this.paths(root)
    const lockPath = join(root, 'requirements.lock')
    if (suppliedLock !== undefined) {
      await writeFile(lockPath, suppliedLock)
    } else if (!requirements.length && !isolated) {
      await writeFile(lockPath, await readFile(this.asset(payload.requirements)))
    } else {
      await writeFile(lockPath, await this.compile(requirements, isolated, science?.python))
    }
    const source = !requirements.length && !isolated && this.wheelhouse ? ['--offline', '--no-index', '--find-links', this.wheelhouse] : [...(this.wheelhouse ? ['--find-links', this.wheelhouse] : []), '--default-index', this.config.indexUrl]
    if (!this.active) this.phase = this.wheelhouse ? 'installing' : 'downloading'
    await this.command(this.uv(), ['pip', 'install', '--no-config', '--python', paths.executable, '--no-python-downloads', '--require-hashes', '--only-binary', ':all:', ...(repair ? ['--no-cache'] : []), ...source, '-r', lockPath])
    if (!this.active) this.phase = 'verifying'
    await this.command(this.uv(), ['pip', 'check', '--no-config', '--python', paths.executable])
    if (!isolated) await this.probe(paths, payload.imports)
    if (science) await this.probe(paths, science.imports)
    const receipt: Receipt = { schema: 1, identity: science?.identity ?? this.identity, directory, requirements: [...requirements], isolated, lockSha256: hash(await readFile(lockPath)) }
    if (topic === 'active') {
      const current = await this.fixedReceipt('active')
      if (current?.identity === this.identity) {
        if (restore || repair) {
          const rollback = restore ?? await this.rollbackMetadata()
          if (rollback) await writeFile(join(root, '.rollback.json'), JSON.stringify(rollback) + '\n', { flag: 'wx', flush: true })
        } else await this.saveRollback(root, this.fixedRoot('active'), current)
      }
      await writeFile(join(root, '.runtime.json'), JSON.stringify(receipt) + '\n', { flag: 'wx', flush: true })
      const published = await this.publishCore(root, receipt)
      await this.cleanupAfterCommit()
      return published
    }
    const old = await this.readReceipt(topic)
    await this.writeReceipt(topic, receipt)
    if (old?.isolated) await this.cleanupAfterCommit(old)
    return paths
    } catch (error) {
      try { await discardEnvironment(root, this.controller.signal) }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], `${error instanceof Error ? error.message : 'Python preparation failed.'} The staging directory could not be cleaned. Close any Python processes and retry.`) }
      throw error
    }
  }

  private async publishCore(staged: string, receipt: Receipt): Promise<PythonRuntimePaths> {
    const active = this.fixedRoot('active')
    const previous = this.fixedRoot('replaced')
    const release = await acquireRuntimeWriter(active, undefined, this.controller.signal)
    try {
      const replacing = await this.fixedReceipt('active') !== undefined
      if (replacing) {
        if (await this.fixedReceipt('replaced')) await discardEnvironment(previous, this.controller.signal)
        await renameEnvironment(active, previous)
      }
      let paths: PythonRuntimePaths
      try {
        await renameEnvironment(staged, active)
        paths = await this.paths(active, receipt.directory)
        await this.probe(paths, this.payload!.imports)
      } catch (error) {
        if (await this.fixedReceipt('active')) await renameEnvironment(active, staged)
        if (replacing) await renameEnvironment(previous, active)
        throw error
      }
      return paths
    } finally { await release() }
  }

  private async writeReceipt(topic: string, receipt: Receipt): Promise<void> {
    this.controller.signal.throwIfAborted()
    await mkdir(this.config.environmentRoot, { recursive: true })
    const temporary = join(this.config.environmentRoot, `receipt-${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 })
      this.controller.signal.throwIfAborted()
      await rename(temporary, this.pointer(topic))
    } finally { await rm(temporary, { force: true }) }
  }

  private async compile(requirements: readonly string[], isolated: boolean, python = this.base): Promise<string> {
    const input = join(this.config.environmentRoot, `requirements-${randomUUID()}.in`)
    await writeFile(input, requirements.join('\n') + '\n', { flag: 'wx' })
    try {
      return await this.command(this.uv(), ['pip', 'compile', '--no-config', '--python', python, '--no-python-downloads', '--generate-hashes', '--no-annotate', '--no-header', '--only-binary', ':all:', '--default-index', this.config.indexUrl, ...(!isolated ? ['--constraint', this.asset(this.payload!.requirements), this.asset('core.in')] : []), input])
    } finally { await rm(input, { force: true }) }
  }

  /** Resolve an installed topic without downloading or installing dependencies. */
  async resolveCapability(id: string): Promise<PythonRuntimePaths> {
    this.controller.signal.throwIfAborted()
    if (this.pending) await this.pending
    if (!this.active) throw new Error('SKILL_DEPENDENCIES_MISSING: prepare Python dependencies in Python settings before enabling this topic.')
    if (id === 'skill-core' || this.coreTopics.has(id)) return this.active
    this.validateTopic(id)
    const paths = await this.readEnvironment(id)
    if (!paths) throw new Error('SKILL_DEPENDENCIES_MISSING: prepare this topic in Skills settings before enabling it.')
    return paths
  }

  /** Reuse the verified core when its exact pins already cover the declared topic. */
  ensureCapability(id: string, requirements: readonly string[]): Promise<PythonRuntimePaths> {
    this.validateTopic(id); this.validateRequirements(requirements)
    return this.serial(async () => {
      await this.prepare()
      if (!requirements.length || id === 'skill-core' || this.coreTopics.has(id)) return this.active!
      return this.withWriter(async () => {
        const receipt = await this.readReceipt(id)
        if (receipt?.identity === this.identity && JSON.stringify(receipt.requirements) === JSON.stringify(requirements)) return (await this.readEnvironment(id))!
        return this.createEnvironment(id, requirements, true)
      })
    })
  }

  private scienceIdentity(spec: ScienceCapability): string {
    return hash(JSON.stringify({ base: this.identity, id: spec.id, python: spec.pythonVersion, revision: spec.revision, requirements: spec.requirements, imports: spec.imports })).slice(0, 24)
  }

  private async scienceEnvironment(spec: ScienceCapability): Promise<PythonRuntimePaths | undefined> {
    const receipt = await this.readReceipt(spec.id)
    if (!receipt || receipt.identity !== this.scienceIdentity(spec)) return undefined
    if (!receipt.isolated || JSON.stringify(receipt.requirements) !== JSON.stringify(spec.requirements)) throw new Error('Science environment receipt does not match its dependency declaration.')
    const paths = await this.paths(join(this.config.environmentRoot, 'environments', receipt.directory))
    if (hash(await readFile(join(paths.root, 'requirements.lock'))) !== receipt.lockSha256) throw new Error('Science environment lock checksum mismatch.')
    const version = (await this.command(paths.executable, ['-I', '-B', '-c', 'import platform;print(platform.python_version())'])).trim()
    if (version !== spec.pythonVersion) throw new ScienceCapabilityError('incompatible', 'The science interpreter version differs from its declaration.', 'Prepare this science capability again with matching plugin resources.')
    await this.probe(paths, spec.imports)
    return paths
  }

  /**
   * Resolve a prepared science environment without downloading or changing core state.
   * @param spec - Declaration supplied by the owning plugin.
   * @returns Existing verified environment; rejects when absent or incompatible.
   */
  async resolveScienceCapability(spec: ScienceCapability): Promise<PythonRuntimePaths> {
    this.controller.signal.throwIfAborted()
    if (this.pending) await this.pending
    if (!this.active) throw new ScienceCapabilityError('missing', 'Core Python is not ready.', 'Prepare Python dependencies in Python settings, then retry.')
    const paths = await this.scienceEnvironment(spec)
    if (!paths) throw new ScienceCapabilityError('missing', 'This science capability has not been prepared for the installed revision.', 'Run prepare_capability for this capability id.')
    return paths
  }

  /**
   * Prepare one isolated science generation under the shared writer lock.
   * @param spec - Validated plugin-owned requirements and interpreter version.
   * @returns Verified environment; a failure retains every committed generation and pointer.
   */
  ensureScienceCapability(spec: ScienceCapability): Promise<PythonRuntimePaths> {
    this.validateTopic(spec.id); this.validateRequirements(spec.requirements)
    return this.serial(async () => {
      await this.prepare()
      return this.withWriter(async () => {
        const existing = await this.scienceEnvironment(spec)
        if (existing) return existing
        let python = this.base
        if (spec.pythonVersion !== this.payload!.pythonVersion) {
          const directory = join(this.config.environmentRoot, 'interpreters')
          try {
            python = (await this.command(this.uv(), ['python', 'find', '--no-config', '--managed-python', '--no-python-downloads', spec.pythonVersion])).trim()
          } catch (error) {
            this.controller.signal.throwIfAborted()
            await this.command(this.uv(), ['python', 'install', '--no-config', '--no-bin', ...(process.platform === 'win32' ? ['--no-registry'] : []), '--install-dir', directory, spec.pythonVersion], true)
            python = (await this.command(this.uv(), ['python', 'find', '--no-config', '--managed-python', '--no-python-downloads', spec.pythonVersion])).trim()
          }
          if (!isAbsolute(python)) throw new Error('Managed science interpreter must be an absolute path.')
        }
        const version = (await this.command(python, ['-I', '-B', '-c', 'import platform;print(platform.python_version())'])).trim()
        if (version !== spec.pythonVersion) throw new ScienceCapabilityError('incompatible', 'The selected Python version is incompatible with this science capability.', 'Restore matching Python resources and prepare the capability again.')
        return this.createEnvironment(spec.id, spec.requirements, true, undefined, false, { python, identity: this.scienceIdentity(spec), imports: spec.imports })
      })
    })
  }

  /** Shared additions compile against core pins and commit a new generation after validation. */
  install(requirements: readonly string[], dryRun = false): Promise<string> {
    this.validateRequirements(requirements)
    return this.serial(async () => {
      await this.prepare()
      return this.withWriter(async () => {
        const receipt = await this.readReceipt('active')
        const requested = [...new Set([...(receipt?.identity === this.identity ? receipt.requirements : []), ...requirements])]
        const lock = await this.compile(requested, false)
        if (dryRun) return lock
        const paths = await this.createEnvironment('active', requested, false, lock)
        this.publish(paths)
        return lock
      })
    })
  }

  /** Apply exactly the resolution shown in a preview, rejecting stale shared state. */
  installLocked(requirements: readonly string[], lock: string, expectedSnapshot: string): Promise<void> {
    this.validateRequirements(requirements)
    return this.serial(async () => {
      if ((await this.prepare()).snapshotRoot !== expectedSnapshot) throw new Error('Dependency plan is stale; preview it again.')
      const paths = await this.withWriter(async () => {
        if ((await this.readEnvironment('active'))?.snapshotRoot !== expectedSnapshot) throw new Error('Another Host changed the dependency environment; preview again.')
        const receipt = await this.readReceipt('active')
        return this.createEnvironment('active', [...new Set([...(receipt?.requirements ?? []), ...requirements])], false, lock)
      })
      this.publish(paths)
    })
  }

  /** Restore the preceding dependency lock without keeping a duplicate Python installation. */
  rollback(): Promise<PythonRuntimePaths> {
    return this.serial(async () => {
      await this.prepare()
      return this.withWriter(async () => {
        const previous = await this.rollbackMetadata()
        if (!previous) throw new Error('No previous environment is available.')
        if (previous.directory === this.active?.snapshotRoot) return this.active
        const restored = await this.createEnvironment('active', previous.requirements, false, previous.lock, false, undefined, previous)
        this.publish(restored)
        return restored
      })
    })
  }

  private validateTopic(id: string): void { if (!/^skill-[a-z0-9][a-z0-9-]*$/u.test(id)) throw new Error('Invalid Python capability identifier.') }
  private validateRequirements(values: readonly string[]): void {
    if (!values.every(value => /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\[[A-Za-z0-9_,.-]+\])?(?:[<>=!~]=?[A-Za-z0-9*+!.,<>=~_-]+)?(?:;sys_platform(?:==|!=)'(?:win32|linux|darwin)')?$/u.test(value))) throw new Error('Invalid Python dependency specification.')
  }
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.running.then(() => { this.controller.signal.throwIfAborted(); return operation() })
    this.running = run.then(() => undefined, () => undefined)
    return run
  }
  private async withWriter<T>(operation: () => Promise<T>): Promise<T> {
    this.controller.signal.throwIfAborted()
    await mkdir(this.config.environmentRoot, { recursive: true })
    const path = join(this.config.environmentRoot, 'writer.lock')
    const acquire = () => open(path, 'wx')
    const lock = await acquire().catch(async error => {
      if (error.code !== 'EEXIST') throw error
      const recoveryPath = join(this.config.environmentRoot, 'writer-recovery.lock')
      const recovery = await open(recoveryPath, 'wx', 0o600).catch(failure => {
        if (failure.code === 'EEXIST') throw new Error('Python dependency preparation is running in another Host. Retry after it finishes.')
        throw failure
      })
      try {
        let saved: { pid: number }
        try { saved = z.object({ pid: z.number().int().positive() }).parse(JSON.parse(await readFile(path, 'utf8'))) }
        catch (failure) {
          if (failure instanceof Error && 'code' in failure && failure.code === 'ENOENT') return acquire()
          throw new Error('Python dependency writer metadata is unavailable. Retry after the other Host finishes; inspect writer.lock if the problem persists.')
        }
        try { process.kill(saved.pid, 0) }
        catch (failure) {
          if (failure instanceof Error && 'code' in failure && failure.code === 'ESRCH') { await rm(path); return acquire() }
          throw failure
        }
        throw new Error('Python dependency preparation is running in another Host. Retry after it finishes.')
      } finally {
        await recovery.close(); await rm(recoveryPath, { force: true })
      }
    })
    try {
      await lock.writeFile(JSON.stringify({ pid: process.pid }))
      await clearDiscardedEnvironments(this.config.environmentRoot, this.controller.signal)
      const topics = join(this.config.environmentRoot, 'environments')
      await mkdir(topics, { recursive: true })
      if (!(await lstat(topics)).isDirectory()) throw new Error('Python environment directory must not redirect to another location.')
      await clearDiscardedEnvironments(topics, this.controller.signal)
      this.controller.signal.throwIfAborted()
      return await operation()
    }
    finally { await lock.close(); await rm(path, { force: true }) }
  }
  private async probe(paths: PythonRuntimePaths, imports: readonly string[]): Promise<void> {
    const script = `import json
failures = []
for name in ${JSON.stringify(imports)}:
    try:
        __import__(name)
    except ModuleNotFoundError as error:
        failures.append({"module": name, "error": "ModuleNotFoundError", "missing": error.name})
    except ImportError:
        failures.append({"module": name, "error": "ImportError", "missing": None})
    except Exception:
        failures.append({"module": name, "error": "Exception", "missing": None})
print("DSH_PYTHON_IMPORTS=" + json.dumps(failures))`
    const output = await this.command(paths.executable, ['-I', '-B', '-X', 'utf8', '-c', script])
    let failures: z.infer<typeof ImportFailures>
    try {
      const marker = output.lastIndexOf('DSH_PYTHON_IMPORTS=')
      if (marker < 0) throw new Error('Missing import results.')
      failures = ImportFailures.parse(JSON.parse(output.slice(marker + 'DSH_PYTHON_IMPORTS='.length).trim()))
      if (failures.some(failure => !imports.includes(failure.module))) throw new Error('Unexpected module.')
    } catch (error) { throw new Error('Python dependency verification returned an invalid result. Check the configured interpreter in Python settings.') }
    if (failures.length) {
      const detail = failures.map(failure => `${failure.module} (${failure.missing ? `missing ${failure.missing}` : failure.error})`).join(', ')
      throw new PythonImportError(`Python dependency imports failed: ${detail}. Retry in Python settings to rebuild the environment from its saved lock.`)
    }
  }
  private publish(paths: PythonRuntimePaths): void {
    const environment = pythonRuntimeEnvironment(paths)
    for (const key of ['PYTHONHOME', 'PYTHONPATH', 'CONDA_PREFIX', 'CONDA_DEFAULT_ENV', 'ZEROWALL_PYTHON_ROOT', 'ZEROWALL_PYTHON_RUNTIME_ROOT', 'ZEROWALL_PYTHON_MANAGEMENT_ROOT', 'ZEROWALL_MCP_ENVIRONMENT_ROOT']) delete process.env[key]
    Object.assign(process.env, environment)
    this.active = paths; this.phase = 'ready'
  }

  /** Execute bounded children with explicit cancellation, platform and package-source isolation. */
  command(executable: string, args: string[], downloads = false): Promise<string> {
    this.controller.signal.throwIfAborted()
    const operation = new Promise<string>((resolveResult, reject) => {
      const env: NodeJS.ProcessEnv = { ...process.env }
      for (const key of Object.keys(env)) if (/^(?:UV_|PIP_|PYTHON|CONDA|VIRTUAL_ENV$)/u.test(key) || /KEY|SECRET|TOKEN|PASSWORD/iu.test(key)) delete env[key]
      Object.assign(env, { PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', UV_PYTHON_DOWNLOADS: downloads ? 'automatic' : 'never', UV_HTTP_RETRIES: String(this.config.downloadAttempts ?? 3), UV_NO_PROGRESS: '1', UV_NO_CONFIG: '1', UV_CACHE_DIR: join(this.config.environmentRoot, 'cache'), UV_PYTHON_INSTALL_DIR: join(this.config.environmentRoot, 'interpreters') })
      const child = spawn(executable, args, { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] })
      let output = ''; let errors = ''; let timedOut = false; let failure: Error | undefined
      const kill = () => { if (process.platform === 'win32' && child.pid) { const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); killer.on('error', () => child.kill()) } else child.kill('SIGKILL') }
      const abort = () => kill()
      this.controller.signal.addEventListener('abort', abort, { once: true })
      const timer = setTimeout(() => { timedOut = true; kill() }, this.config.timeoutMs)
      child.stdout.on('data', chunk => { output = (output + String(chunk)).slice(-2_000_000) })
      child.stderr.on('data', chunk => { errors = (errors + String(chunk)).slice(-20_000) })
      child.once('error', error => { failure = error })
      child.once('close', code => {
        clearTimeout(timer); this.controller.signal.removeEventListener('abort', abort)
        if (this.controller.signal.aborted) reject(new Error('Python dependency preparation was cancelled.'))
        else if (timedOut) reject(new Error('Python dependency preparation timed out. Retry in Python settings.'))
        else if (failure) reject(new Error('Unable to start the Python dependency command. Check the configured executable in Python settings.'))
        else if (code === 0) resolveResult(output || errors)
        else reject(new Error(`Python dependency operation failed (exit ${code}). Check the package specification and index in Python settings, then retry.`))
      })
      if (this.controller.signal.aborted) kill()
    })
    this.commands.add(operation)
    void operation.then(() => this.commands.delete(operation), () => this.commands.delete(operation))
    return operation
  }

  /** Stop dependent work before releasing the plugin. */
  async dispose(): Promise<void> { this.controller.abort(); await Promise.allSettled([this.pending, this.running, ...this.commands]) }
}

/**
 * Select the installed architecture in a universal npm package or the single Desktop payload.
 * @param root - Root directory of the Python resources.
 * @param target - Node platform and CPU architecture.
 * @returns The matching runtime directory. A missing platform in a universal package fails on manifest read.
 */
export function runtimeAssetsRoot(root: string, target: string): string {
  const targets = join(root, 'targets')
  if (target === 'win32-x64' || !existsSync(targets)) return root
  return join(targets, target)
}

/** @returns Resources for this Host, including unpacked Electron files. */
export function defaultAssetsRoot(): string {
  const root = fileURLToPath(new URL('../resources/runtime/', import.meta.url)).replace(/\.asar([\\/])/u, '.asar.unpacked$1')
  return runtimeAssetsRoot(root, process.platform + '-' + process.arch)
}

/**
 * Keep read-only npm installations usable when the archive lost its Unix execute bits.
 * @param source - Packaged uv file.
 * @param digest - Expected SHA-256 of the executable.
 * @param environmentRoot - Private Python dependency directory.
 * @returns A verified executable path.
 */
export async function verifiedUvExecutable(source: string, digest: string, environmentRoot: string): Promise<string> {
  const bytes = await readFile(source)
  if (hash(bytes) !== digest) throw new Error('uv executable checksum mismatch.')
  if (process.platform === 'win32' || ((await stat(source)).mode & 0o100) !== 0) return source
  const directory = join(environmentRoot, 'bin')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const executable = join(directory, 'uv-' + digest)
  const temporary = join(directory, randomUUID())
  try {
    await writeFile(temporary, bytes, { mode: 0o700, flag: 'wx', flush: true })
    await rename(temporary, executable)
  } finally {
    await rm(temporary, { force: true })
  }
  return executable
}
