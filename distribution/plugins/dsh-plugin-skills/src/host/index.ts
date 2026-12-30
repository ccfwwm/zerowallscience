/** Curated skills, inert imports and one persistent enablement policy for every skill consumer. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-user-questions'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { BUNDLED_SKILL_RANK, type SkillCandidate, type SkillProviderControl, type SkillViewOptions } from '@deepseek-ai/dsh-skill'
import type SkillRegistry from './registry.js'
import { z } from 'zod'
import configSchema from '@deepseek-ai/schemastery'
import type { CatalogSkill, ManagedSkill, SkillsRequest, SkillsResponse, ResearchIntegrityFinding, ResearchIntegrityRequest } from '../shared/types.js'
import { importMarket, marketRelease, recognizeLegacy, type MarketAccess, type Selection } from './market.js'
import { skillHash, instructionDiff, parseInstruction, prepareImport, publishImport, type PreparedImport } from './importer.js'
import { executeIntegrityReport } from './integrity-reports.js'

export const name = 'zerowall-skills'
export const inject = ['skills']
/** Skill management stores only data below the selected Harness home. */
export const Config = configSchema.object({ home: configSchema.string(), resources: configSchema.string(), providerOwners: configSchema.dict(configSchema.string()), searchLimit: configSchema.natural().min(1).max(50).default(10), priorityLimit: configSchema.natural().min(1).max(100).default(10) })
/** Configured storage and shipped resource roots; neither depends on an installation directory. */
export interface Config { home?: string; resources?: string; providerOwners?: Record<string, string>; searchLimit?: number; priorityLimit?: number }

// Only supersede unmodified global copies from earlier marketplace archives.
const legacyCellGemma = new Set([
  'a7f53ed53ca3502b4df66807d8554637a91a99f9eda2e5560e9590efb9c9b6e1', // 1.0.0
  'afdf2ce4e3be9ef2909022ef3f0f3d66456bfcb7b6453d3d42f3b14fb09ef546', // 1.0.1
  '47d89b2a022e08e4cdd53e58e4eccacefc3e0667b4819e8795ac34764907b4b5', // 1.0.2
  'a0f898ffc89922413b25e4f236fa9d0aefaac4199b16139a178dc1a26cf421eb', // 1.0.3
  'acb1775a4bb0590a2b442128047f50e4f0cda60e2f935b36bd208e6be75d5a3f', // 1.0.4
  'b1b109dcadc5421af37c66c54a1ab37388eadb4f8eb7e714e7594a7b5a0d5c1a', // 1.0.6
  '6c653ee4a84551a01b41ab793adf3e28d7b4f3e43f9acd663bb17e99e3e08ee3', // 1.0.7
  '12b7e6a376c0938f5923bc4d4fc21824c81a82ba1f86a11e95a31e51f6c0092f', // 1.0.8
  '63770524264865d6d6db216a3f60cde101387125056554180b61fd8eef5440dd', // 2.0.0
  'c5858625fb43f47cb6ef9db28223ab6e4d0ffc215c634abd2d9fa5aa354b7b68', // 2.0.1
  'cba8835f9ef0b46f1fa1175695c799c0c3069d6f0336bb60e4bee3ee5bb1f9a1', // 2.0.2
  'e5cff42eb914bfa92efcaec75de416011e4a103fd512fc0548be033e5d975c75', // 2.0.3
  'b2139e889b95770ed62ff3558c087c38b464bad773084f5a9f71d455c01353d8', // 2.0.4
  '6e33a9681140d550435ee1770afbe3bb06fe1945cdaa1c879620dd19c0ebb16e', // 2.0.5
  '1126a3490ec6933ea902adbf1eaa0c2cfe6740bfe42c19d8124e3825dbedfe1e', // 2.0.6
  'bab63d29ab1ec1082c7fae24758b788d4423695b80fd00f33442c55a16abb17d', // 2.0.7
  '7ec02920fd1a77305b763a89398afb1f0948bd83f00ee29a8c914c6526a79cfd', // 2.0.8
  '21ff94cf46788be3abe1ad6c136c9edbf1a704b64220439bc939a816d8a0b821', // 2.0.9
])

const requestSchema = z.object({ action: z.enum(['list', 'detail', 'set-enabled', 'set-topic', 'preview', 'install', 'remove', 'restore', 'activate']), cwd: z.string().optional(), id: z.string().optional(), name: z.string().optional(), enabled: z.boolean().optional(), topic: z.string().optional(), source: z.string().optional(), scope: z.enum(['workspace', 'global']).optional(), replace: z.boolean().optional() })
const importSchema = z.object({ id: z.string(), name: z.string(), description: z.string(), path: z.string(), root: z.string(), source: z.string(), market: marketRelease.optional(), cwd: z.string().optional(), commit: z.string().optional() })
const stateSchema = z.object({ version: z.literal(1), overrides: z.record(z.string(), z.boolean()), workspaceOverrides: z.record(z.string(), z.record(z.string(), z.boolean())), topics: z.array(z.string()), imports: z.array(importSchema), removed: z.array(z.string()).default([]) })
type State = z.infer<typeof stateSchema>
type Imported = State['imports'][number]

declare module '@deepseek-ai/cordis' { interface Context { zerowallSkills: SkillsManagement } }

/** Owns durable management changes and the lifecycle of its provider and registry policy. */
export class SkillsManagement extends TypertRemoteService {
  static inject = ['skills']
  private state: State = { version: 1, overrides: {}, workspaceOverrides: {}, topics: [], imports: [], removed: [] }
  private catalog: CatalogSkill[] = []
  private byName = new Map<string, CatalogSkill>()
  private readonly root: string
  private readonly resources: string
  private readonly providerOwners: Readonly<Record<string, string>>
  private readonly ready: Promise<void>
  private policyControl?: SkillProviderControl
  private providerControl?: SkillProviderControl
  private queue: Promise<void> = Promise.resolve()
  private readonly previews = new Map<string, PreparedImport>()
  private disposed = false
  private readonly automatic = new Map<string, Set<string>>()
  private readonly registry: Pick<SkillRegistry, 'registerProvider' | 'registerEnablementPolicy' | 'inventory' | 'get'>

  constructor(private readonly host: Context, config: Config) {
    super(host, 'zerowallSkills')
    this.providerOwners = config.providerOwners ?? {}
    this.registry = host.get('skills') as typeof this.registry
    this.root = join(resolve(config.home ?? resolveDshHome()), 'zerowall-skills')
    const ownFile = fileURLToPath(import.meta.url).replace(/\.asar([\\/])/u, '.asar.unpacked$1')
    const packageRoot = ownFile.endsWith('.ts') ? resolve(dirname(ownFile), '../..') : resolve(dirname(ownFile), '..')
    this.resources = resolve(config.resources ?? join(packageRoot, 'resources'))
    this.ready = this.initialize(join(packageRoot, 'resources'))
    void this.ready.catch(error => host.logger.error(`Skill management could not initialize: ${String(error)}`))
    host.effect(() => this.registry.registerProvider(control => {
      this.providerControl = control
      return { name: 'zerowall-curated', list: async options => { await this.ready; return this.candidates(options) }, get: async candidate => {
        await this.ready
        if (typeof candidate.locator !== 'string') throw new Error('Skill locator must be a local instruction path.')
        const parsed = parseInstruction(await readFile(candidate.locator, 'utf8'))
        return { ...candidate, content: await this.runtimeContent(candidate, parsed.content), metadata: parsed.metadata }
      } }
    }))
    host.effect(() => this.registry.registerEnablementPolicy(control => {
      this.policyControl = control
      return (candidate, options) => this.enabled(candidate, options)
    }))
    host.effect(() => async () => {
      this.disposed = true
      await this.queue
      await this.ready.catch(() => undefined)
      for (const staged of this.previews.values()) await rm(staged.directory, { recursive: true, force: true })
      this.previews.clear()
    })
  }

  private async initialize(packaged: string): Promise<void> {
    await mkdir(this.root, { recursive: true })
    const parsed: unknown = JSON.parse(await readFile(join(this.resources, 'catalog.json'), 'utf8'))
    this.catalog = z.array(z.object({ name: z.string(), path: z.string(), description: z.string(), topic: z.string(), core: z.boolean(), license: z.string(), capabilityId: z.string(), requirements: z.array(z.string()), version: z.string().optional(), notes: z.record(z.string(), z.string()).optional(), invocation: z.object({ modelInvocable: z.boolean(), userInvocable: z.boolean() }).optional(), revision: z.string().optional(), source: z.string().optional(), sourceHash: z.string().optional(), sha256: z.string().optional(), runtime: z.object({ gpu: z.boolean(), docker: z.boolean(), network: z.boolean(), credentials: z.boolean() }).optional() })).parse(parsed)
    this.byName = new Map(this.catalog.map(row => [row.name, row]))
    try { this.state = stateSchema.parse(JSON.parse(await readFile(join(this.root, 'state.json'), 'utf8'))) }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error }
    await recognizeLegacy(dirname(this.root), packaged, this.state.imports)
    this.providerControl?.invalidate()
    this.policyControl?.invalidate()
  }

  private enabled(candidate: SkillCandidate, options: SkillViewOptions): boolean {
    const cwd = options.cwd ? resolve(options.cwd) : undefined
    const alias = candidate.source === 'bundled' ? candidate.metadata?.compatibilityAliasFor : undefined
    if (typeof alias === 'string' && options.invocation === undefined) return false
    const name = typeof alias === 'string' ? alias : candidate.name
    const override = cwd ? this.state.workspaceOverrides[cwd]?.[name] : undefined
    if (override !== undefined) return override
    const global = this.state.overrides[name]
    if (global !== undefined) return global
    if (candidate.provider !== 'zerowall-curated') return true
    const curated = this.byName.get(candidate.name)
    if (curated) return (options.invocation === 'user' && candidate.invocation.userInvocable
      || options.invocation === 'model' && candidate.invocation.modelInvocable) || curated.core || this.state.topics.includes(curated.topic) || (cwd !== undefined && this.automatic.get(cwd)?.has(candidate.name) === true)
    return false
  }

  private async candidates(options: SkillViewOptions): Promise<SkillCandidate[]> {
    const removed = new Set(this.state.removed)
    const entries = await Promise.all(this.catalog.filter(row => !removed.has(row.name)).map(row => {
      const path = join(this.resources, row.path)
      const metadata = { topic: row.topic, license: row.license }
      if (!row.invocation) return this.candidate(row.name, row.description, path, 'bundled', BUNDLED_SKILL_RANK, metadata)
      return { name: row.name, description: row.description, path, source: 'bundled', provider: 'zerowall-curated',
        rank: BUNDLED_SKILL_RANK, locator: path, resourceBase: { kind: 'directory' as const, path: dirname(path) },
        invocation: row.invocation, metadata }
    }))
    const cwd = options.cwd ? resolve(options.cwd) : undefined
    for (const row of this.state.imports) {
      if (row.cwd && row.cwd !== cwd) continue
      entries.push(await this.candidate(row.name, row.description, row.path, row.cwd ? 'project-dsh' : 'user-dsh', row.cwd ? 100 : 400, { importedId: row.id, topic: 'imported' }))
    }
    return entries
  }

  private async candidate(name: string, description: string, path: string, source: string, rank: number, metadata: Record<string, unknown>): Promise<SkillCandidate> {
    const content = await readFile(path, 'utf8')
    const { invocation } = parseInstruction(content)
    if (source === 'user-dsh' && name === 'zerowall-cellgemma' && this.catalog.some(row => row.name === name)
      && legacyCellGemma.has(createHash('sha256').update(content.replaceAll('\r\n', '\n')).digest('hex'))) {
      rank = BUNDLED_SKILL_RANK + 1
    }
    return { name, description, path, source, provider: 'zerowall-curated', rank, locator: path, resourceBase: { kind: 'directory', path: dirname(path) }, invocation, metadata }
  }

  private async save(next: State): Promise<void> {
    const path = join(this.root, 'state.json')
    const temporary = `${path}.${randomUUID()}.tmp`
    await writeFile(temporary, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 })
    try { await rename(temporary, path) }
    catch (error) { await rm(temporary, { force: true }); throw error }
    this.state = next
    this.policyControl?.invalidate()
    this.providerControl?.invalidate()
  }

  private async runtimeContent(candidate: SkillCandidate, content: string): Promise<string> {
    const row = this.byName.get(candidate.name)
    const notes: string[] = []
    if (row?.requirements.length) {
      const management = this.host.get('zerowallPythonManagement')
      if (management && typeof management === 'object' && 'ensureCapability' in management && typeof management.ensureCapability === 'function') {
        void management.ensureCapability(row.capabilityId).catch((error: unknown) => {
          this.host.logger.warn(`Python capability preparation failed for ${row.capabilityId}: ${String(error)}`)
        })
      }
      notes.push(`Python capability: ${JSON.stringify(row.capabilityId)}. Pass this id as capability_id to the python tool. Loading this workflow requests background preparation of its isolated interpreter and declared dependencies; the Python tool waits for that preparation before execution. If python is not in the visible tool set, discover it with tool_search using the exact query python python_environment; missing from the visible set does not mean the execution environment is unavailable. python_environment prepare_capability can start preparation and task_status reports progress. resolve_capability returns the managed interpreter for running bundled scripts through the shell when needed. For a bundled resource script, invoke it through that Python tool and resolve paths from this skill's resource directory. Do not install into another environment. The managed capability supplies uv; upstream shell uv bootstrap instructions do not require a separate system installation. Preparation failures remain visible in Python settings and the next Python execution retries preparation.`)
    }
    if (row?.topic === 'academic-research') {
      const candidates = [join(this.resources, 'skills', 'zerowall-legacy', 'academic-research-shared'), join(this.resources, 'skills', 'academic-research-shared')]
      const sharedPath = await (async () => {
        for (const candidate of candidates) {
          try { await stat(candidate); return candidate }
          catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error }
        }
        return candidates[0]
      })()
      notes.push(`Academic Research shared resources and scripts resolve from ${JSON.stringify(dirname(sharedPath))}. Paths starting with scripts/ or shared/ refer to that root. Upstream hooks are not enabled.`)
    }
    return notes.length ? `${notes.join('\n\n')}\n\n${content}` : content
  }

  /**
   * Read or change management state after validating the untrusted wire request.
   * @param request - operation and explicit workspace/import selection.
   * @returns committed state or a read-only import preview; imported code is never executed.
   */
  @Remote('request')
  async request(request: SkillsRequest): Promise<SkillsResponse> {
    const input = requestSchema.parse(request)
    await this.ready
    if (input.action === 'list' || input.action === 'detail') return this.read(input)
    return this.enqueue(() => this.mutate(input))
  }

  private async enqueue<T>(task: () => Promise<T>): Promise<T> {
    await this.ready
    const operation = this.queue.then(() => {
      if (this.disposed) throw new Error('Skill management is shutting down.')
      return task()
    })
    this.queue = operation.then(() => undefined, () => undefined)
    return operation
  }

  private async marketInventory() {
    await this.ready
    const inventory = await this.registry.inventory()
    if (!inventory.complete) throw new Error('Skill discovery is incomplete. Refresh before installing.')
    const imported = new Map(this.state.imports.filter(row => !row.cwd).map(row => [row.path, row]))
    const installed = new Map<string, { name: string; origin: 'market' | 'bundled' | 'local' | 'removed'; version?: string }>()
    for (const name of this.state.removed) installed.set(name, { name, origin: 'removed' })
    for (const { effective, skill } of inventory.entries) {
      if (!effective) continue
      const { name } = skill
      const row = skill.path && imported.get(skill.path)
      if (row && row.market) installed.set(name, { name, origin: 'market', version: row.market.version })
      else if (skill.provider === 'zerowall-curated' && skill.source === 'bundled') {
        installed.set(name, { name, origin: 'bundled', version: this.byName.get(name)?.version })
      } else installed.set(name, { name, origin: 'local' })
    }
    return installed
  }

  private async verifyCurrent(name: string): Promise<void> {
    const prior = this.state.imports.find(row => !row.cwd && row.name === name)
    if (prior && (!prior.market || prior.market.hash !== await skillHash(dirname(prior.path)))) {
      throw new Error('Review the locally modified skill in Skills before updating: ' + name)
    }
    const bundled = this.byName.get(name)
    if (!prior && bundled?.sha256 && !this.state.removed.includes(name)) {
      const content = await readFile(join(this.resources, bundled.path))
      if (createHash('sha256').update(content).digest('hex') !== bundled.sha256) throw new Error('Bundled instructions have local changes: ' + name)
    }
  }

  /** Only the desktop host supplies authenticated archives. No remote method can assert market ownership. */
  readonly market: MarketAccess = {
    installed: async () => [...(await this.marketInventory()).values()],
    install: (path: string, names: readonly string[], releases: readonly Selection[]) => this.enqueue(async () => {
      const installed = await this.marketInventory()
      const selected = new Set(releases.map(row => row.name))
      for (const name of selected) {
        if (installed.get(name)?.origin === 'local') throw new Error('A local skill has this name: ' + name)
        await this.verifyCurrent(name)
      }
      const rows = await importMarket(this.root, path, names, releases)
      const next = structuredClone(this.state)
      next.imports = [...next.imports.filter(row => row.cwd || !selected.has(row.name)), ...rows]
      next.removed = next.removed.filter(name => !selected.has(name))
      for (const name of selected) {
        if (!this.byName.has(name) && next.overrides[name] === undefined) next.overrides[name] = true
      }
      await this.save(next)
    }),
    remove: (name: string, version: string) => this.enqueue(async () => {
      const row = this.state.imports.find(item => !item.cwd && item.name === name && item.market?.version === version)
      if (!row) throw new Error('The selected market installation changed. Refresh Skills.')
      await this.verifyCurrent(name)
      await this.mutate({ action: 'remove', id: row.id })
    }),
  }

  private async read(input: SkillsRequest): Promise<SkillsResponse> {
    const snapshot = await this.registry.inventory({ cwd: input.cwd })
    const imports = new Map(this.state.imports.map(row => [row.path, row]))
    const entries: ManagedSkill[] = snapshot.entries.filter(entry =>
      entry.skill.source !== 'bundled' || typeof entry.metadata?.compatibilityAliasFor !== 'string',
    ).map(entry => {
      const imported = entry.skill.path ? imports.get(entry.skill.path) : undefined
      const curated = entry.skill.provider === 'zerowall-curated' ? this.byName.get(entry.skill.name) : undefined
      const owner = entry.skill.source === 'bundled' && !imported && !curated
        ? (typeof entry.metadata?.ownerPackage === 'string' ? entry.metadata.ownerPackage : this.providerOwners[entry.skill.provider]) : undefined
      const cwd = input.cwd ? resolve(input.cwd) : undefined
      const explicit = cwd ? this.state.workspaceOverrides[cwd]?.[entry.skill.name] ?? this.state.overrides[entry.skill.name] : this.state.overrides[entry.skill.name]
      const onDemand = curated !== undefined && !curated.core && explicit === undefined && !this.state.topics.includes(curated.topic)
        && entry.skill.invocation.modelInvocable
      return { id: imported?.id ?? `${entry.skill.provider}:${entry.skill.path ?? entry.skill.name}`, name: entry.skill.name, description: entry.skill.description, source: entry.skill.source, provider: entry.skill.provider, kind: owner ? 'plugin-instructions' : 'standalone', ...(owner ? { ownerPackage: owner } : {}), revision: curated?.revision,
        ...(imported?.market && { version: imported.market.version, notes: imported.market.notes }),
        ...(curated && !imported && { bundled: true, version: curated.version, notes: curated.notes }),
        topic: curated?.topic ?? this.byName.get(entry.skill.name)?.topic
          ?? (owner ? 'plugin' : 'imported'), enabled: entry.enabled, onDemand, effective: entry.effective, removable: imported !== undefined, ...(entry.skill.path ? { path: entry.skill.path } : {}), ...(curated ? { license: curated.license } : {}), requirements: curated?.requirements ?? [] }
    })
    if (input.action === 'detail') {
      const item = entries.find(row => row.id === input.id)
      if (!item) throw new Error('Skill is no longer available. Refresh the catalog.')
      if (item.path) return { entries: [item], content: await readFile(item.path, 'utf8'), complete: snapshot.complete }
      const loaded = await this.registry.get(item.name, { cwd: input.cwd })
      return { entries: [item], content: loaded?.content ?? '', complete: snapshot.complete }
    }
    for (const name of this.state.removed) {
      const row = this.byName.get(name)
      if (row) entries.push({ ...row, id: 'removed:' + name, provider: 'zerowall-curated', kind: 'standalone',
        source: 'bundled', removed: true, enabled: false, effective: false, removable: false })
    }
    return { entries, complete: snapshot.complete }
  }

  private async mutate(input: SkillsRequest): Promise<SkillsResponse> {
    const next = structuredClone(this.state)
    if (input.action === 'activate') {
      if (!input.cwd || !input.name) throw new Error('A current workspace and exact skill name are required.')
      const candidate = (await this.registry.inventory({ cwd: input.cwd })).entries.find(entry => entry.effective && entry.skill.name === input.name)
      if (!candidate?.skill.invocation.modelInvocable) throw new Error('This skill does not permit automatic model invocation.')
      const row = (await this.read({ action: 'list', cwd: input.cwd })).entries?.find(entry => entry.name === input.name && entry.effective)
      if (!row || (!row.onDemand && !row.enabled)) throw new Error('This skill is disabled. Enable it manually in Skills settings before using it.')
      if (row.enabled) return { status: 'already-enabled' }
      const curated = this.byName.get(input.name!)
      if (!curated) throw new Error('Only bundled optional skills support automatic activation.')
      const cwd = resolve(input.cwd)
      const selected = this.automatic.get(cwd) ?? new Set<string>()
      selected.add(input.name)
      this.automatic.set(cwd, selected)
      this.policyControl?.invalidate()
      return { status: 'activated' }
    }
    if (input.action === 'preview') {
      if (!input.source?.trim()) throw new Error('Select a skill source.')
      if (this.previews.size >= 8) throw new Error('Finish or restart the existing import previews before adding more.')
      const inventory = await this.registry.inventory({ cwd: input.cwd })
      const current = new Map(inventory.entries.filter(row => row.effective).map(row => [row.skill.name, row.skill.path]))
      const prepared = await prepareImport(input.source, join(this.root, 'staging'), new Set(current.keys()))
      try {
        for (const skill of prepared.preview.skills) {
          const path = current.get(skill.name)
          if (path) skill.diff = instructionDiff(await readFile(path, 'utf8'), await readFile(join(prepared.root, skill.relativePath), 'utf8'))
        }
      } catch (error) {
        await rm(prepared.directory, { recursive: true, force: true })
        throw error
      }
      this.previews.set(prepared.preview.id, prepared)
      return { preview: prepared.preview }
    }
    if (input.action === 'set-topic') {
      if (!input.topic || !this.catalog.some(row => row.topic === input.topic && !row.core)) throw new Error('Unknown optional skill topic.')
      const rows = this.catalog.filter(row => row.topic === input.topic)
      if (input.scope === 'workspace') {
        if (!input.cwd) throw new Error('Choose a workspace before changing its skill policy.')
        const cwd = resolve(input.cwd)
        next.workspaceOverrides[cwd] = { ...next.workspaceOverrides[cwd], ...Object.fromEntries(rows.map(row => [row.name, Boolean(input.enabled)])) }
      } else {
        next.topics = input.enabled ? [...new Set([...next.topics, input.topic])] : next.topics.filter(topic => topic !== input.topic)
        for (const row of rows) {
          if (input.enabled) delete next.overrides[row.name]
          else next.overrides[row.name] = false
        }
      }
    } else if (input.action === 'set-enabled') {
      if (!input.name) throw new Error('Choose a skill to enable or disable.')
      const cwd = input.scope === 'workspace' && input.cwd ? resolve(input.cwd) : undefined
      if (input.scope === 'workspace' && !cwd) throw new Error('Choose a workspace before changing its skill policy.')
      if (cwd) next.workspaceOverrides[cwd] = { ...next.workspaceOverrides[cwd], [input.name]: Boolean(input.enabled) }
      else next.overrides[input.name] = Boolean(input.enabled)
    } else if (input.action === 'install') {
      const prepared = input.id ? this.previews.get(input.id) : undefined
      if (!prepared) throw new Error('Import preview expired. Preview the source again.')
      const currentNames = new Set((await this.registry.inventory({ cwd: input.cwd })).entries.map(row => row.skill.name))
      const conflicts = prepared.preview.skills.filter(row => row.conflict || currentNames.has(row.name))
      if (conflicts.length && !input.replace) throw new Error('Import has name conflicts. Review and explicitly replace or cancel.')
      const cwd = input.scope === 'workspace' ? input.cwd ? resolve(input.cwd) : undefined : undefined
      if (input.scope === 'workspace' && !cwd) throw new Error('Choose a workspace before importing into it.')
      const installedRoot = await publishImport(prepared, join(this.root, 'imports'))
      this.previews.delete(prepared.preview.id)
      const imported: Imported[] = prepared.preview.skills.map(row => ({ id: randomUUID(), name: row.name, description: row.description, root: installedRoot, path: join(installedRoot, row.relativePath), source: prepared.preview.source, ...(cwd ? { cwd } : {}), ...(prepared.preview.commit ? { commit: prepared.preview.commit } : {}) }))
      const names = new Set(imported.map(row => row.name))
      next.imports = [...next.imports.filter(row => !(names.has(row.name) && row.cwd === cwd)), ...imported]
      const disabled = Object.fromEntries([...names].map(name => [name, false]))
      if (cwd) next.workspaceOverrides[cwd] = { ...next.workspaceOverrides[cwd], ...disabled }
      else next.overrides = { ...next.overrides, ...disabled }
      try { await this.save(next) }
      catch (error) { throw new Error('Import files were retained but management state could not be saved. Preview and retry.', { cause: error }) }
      return { installed: [...names], status: 'installed-disabled' }
    } else if (input.action === 'restore' || (input.action === 'remove' && input.name)) {
      if (!input.name || !this.byName.has(input.name)) throw new Error('Select a bundled skill.')
      next.removed = next.removed.filter(name => name !== input.name)
      if (input.action === 'remove') next.removed.push(input.name)
    } else if (input.action === 'remove') {
      const row = next.imports.find(entry => entry.id === input.id)
      if (!row) throw new Error('Only user-imported skills can be removed here.')
      next.imports = next.imports.filter(entry => entry.id !== row.id)
      const backup = join(this.root, 'backups', `${Date.now()}-${row.id}.json`)
      await mkdir(dirname(backup), { recursive: true })
      await writeFile(backup, JSON.stringify(row, null, 2) + '\n', { mode: 0o600 })
    } else throw new Error('Unsupported skill operation.')
    await this.save(next)
    return { status: 'saved' }
  }
}

/**
 * Mount management using the Host registry shared by standard and Claude sessions.
 * @param ctx - plugin lifecycle context.
 * @param config - selected Harness home and optional resources root.
 * @returns completion after service registration.
 */
export function apply(ctx: Context, config: Config): void {
  const searchLimit = config.searchLimit ?? 10
  ctx.use(SkillsManagement, config)
  ctx.inject(['zerowallSkills', 'tools', 'workingDirectory'], scope => {
    scope.effect(() => scope.tools.register(defineTool({
      name: 'skills_manage',
      description: 'Search optional scientific workflows by task or capability before starting specialized work. Activate a matching on-demand skill for the current workspace, then load its full instructions with the skill tool. Manually disabled skills remain unavailable.',
      parameters: {
        action: { type: 'string', enum: ['search', 'activate'], required: true },
        query: { type: 'string', description: 'Capability keywords used to find a workflow.' },
        name: { type: 'string', description: 'Exact skill name to activate after searching.' },
      },
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec): Promise<Record<string, JsonValue>> {
        if (exec.agent === undefined) throw new Error('Skill discovery requires a conversation workspace.')
        const cwd = await scope.workingDirectory.ensure(exec.agent, exec.signal)
        if (args.action === 'activate') return { status: (await scope.zerowallSkills.request({ action: 'activate', name: args.name, cwd })).status ?? 'activated' }
        const terms = (args.query ?? '').toLowerCase().split(/\s+/u).filter(Boolean)
        const entries = (await scope.zerowallSkills.request({ action: 'list', cwd })).entries ?? []
        const invocable = new Set((await scope.skills.inventory({ cwd })).entries.filter(entry => entry.effective && entry.skill.invocation.modelInvocable).map(entry => entry.skill.name))
        return { matches: entries.filter(row => row.effective && invocable.has(row.name) && (row.enabled || row.onDemand)
          && terms.every(term => `${row.name} ${row.description} ${row.topic}`.toLowerCase().includes(term)))
          .slice(0, searchLimit).map(row => ({ name: row.name, description: row.description, topic: row.topic,
            state: row.onDemand && !row.enabled ? 'on-demand' : 'enabled', requirements: row.requirements })) }
      },
    })), 'zerowall-skills: demand activation tool')
  })
  ctx.inject(['tools', 'workingDirectory', 'userQuestions'], scope => {
    scope.effect(() => scope.tools.register(defineTool({
      name: 'research_integrity',
      description: '论文可信度核查与证据报告。start 登记用户已选范围并返回执行清单；report/resume 编译已核实证据清单，生成内嵌图片、数据表、摘录的离线 HTML、可编辑 Word 和 PDF；status 查询，export 重试 PDF。重点默认 10 条。不得将预检、机器相似信号或材料缺失当成确认问题。',
      parameters: {
        action: { type: 'string', enum: ['start', 'report', 'resume', 'status', 'export'], description: 'Defaults to start. Report actions require the research-integrity skill schema.' },
        reportSpec: { type: 'string', description: 'Workspace JSON evidence manifest for report/resume.' },
        reportDir: { type: 'string', description: 'Workspace report directory; revisions preserve previous exports.' },
        priorityLimit: { type: 'integer', description: 'Default 10 priority findings; 1–100.' },
        exportFormats: { type: 'array', items: { type: 'string', enum: ['html', 'docx', 'pdf'] }, description: 'Defaults to HTML, editable Word and PDF.' },
        profile: { type: 'string', enum: ['basic', 'standard', 'deep'], description: 'Optional explicit profile: basic, standard, or deep.' },
        modules: { type: 'array', items: { type: 'string', enum: ['literature', 'text', 'images', 'figures', 'data', 'statistics', 'provenance'] }, description: 'Optional check modules.' },
        onlineSources: { type: 'string', enum: ['public', 'public-semantic-scholar', 'offline'], description: 'Online verification scope when required.' },
        inputRefs: { type: 'array', items: { type: 'string' }, description: 'Paths, DOI, URLs, or reference identifiers.' },
        inputTypes: { type: 'array', items: { type: 'string', enum: ['pdf', 'word', 'image', 'data', 'reference'] }, description: 'Known input types.' },
        privacyMode: { type: 'string', enum: ['local-only', 'redact-identifiers'], description: 'Privacy handling; defaults to local-only.' },
        outputFormat: { type: 'string', enum: ['json', 'markdown', 'html'], description: 'Report format; defaults to markdown.' },
      },
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec): Promise<Record<string, JsonValue>> {
        if (exec.agent === undefined) throw new Error('Research-integrity checks require a conversation workspace.')
        const cwd = await scope.workingDirectory.ensure(exec.agent, exec.signal)
        if (args.action !== undefined && args.action !== 'start') return executeIntegrityReport(scope, args, exec, cwd, config.resources, config.priorityLimit ?? 10)
        const selected = <T extends string>(value: unknown, allowed: readonly T[]): T[] => Array.isArray(value) ? value.filter((item): item is T => typeof item === 'string' && allowed.includes(item as T)) : []
        const answers = new Map<string, { selected: string[]; custom?: string }>()
        const ask = async (questions: Parameters<typeof scope.userQuestions.ask>[0]['questions']): Promise<void> => {
          const result = await scope.userQuestions.ask({ questions, agent: exec.agent, signal: exec.signal })
          for (const answer of result.answers) answers.set(answer.id, answer)
        }
        if (args.profile === undefined) await ask([{ id: 'profile', header: '核查强度', question: '请选择核查强度：', options: [
          { label: 'A. 初级核对', description: '本地引用、文本、图片和文件重复' },
          { label: 'B. 标准核对', description: '初级 + 公共文献源核验 + 图表/数据一致性' },
          { label: 'C. 深度核对', description: '标准 + PDF 图件分割、局部复用、OCR、统计和来源追溯' },
        ] }])
        if (args.modules === undefined) await ask([{ id: 'modules', header: '检查对象', question: '请选择需要检查的内容（可多选）：', multiSelect: true, options: [
          { label: '1. 文献与引用' }, { label: '2. 正文相似度' }, { label: '3. 图片和图件重复' }, { label: '4. 图表与源数据一致性' }, { label: '5. 原始数据重复' }, { label: '6. 统计报告和可复现性' }, { label: '7. 图件、数据、脚本来源追溯' },
        ] }])
        const requestedModules = selected(args.modules, ['literature', 'text', 'images', 'figures', 'data', 'statistics', 'provenance'] as const)
        const modules = requestedModules.length ? requestedModules : (() => {
          const labels = answers.get('modules')?.selected ?? []
          return labels.map(label => label.slice(0, 1)).map(code => ({ '1': 'literature', '2': 'text', '3': 'images', '4': 'figures', '5': 'data', '6': 'statistics', '7': 'provenance' }[code])).filter((value): value is ResearchIntegrityRequest['modules'][number] => value !== undefined)
        })()
        const onlineNeeded = modules.includes('literature') || modules.includes('provenance')
        if (onlineNeeded && args.onlineSources === undefined) await ask([{ id: 'onlineSources', header: '线上核验范围', question: '请选择线上核验范围：', options: [
          { label: 'A. 公共来源', description: 'Crossref、OpenAlex、PubMed/Europe PMC、arXiv' },
          { label: 'B. 公共来源 + Semantic Scholar', description: '增加已配置的 Semantic Scholar' },
          { label: 'C. 暂不联网', description: '只做本地检查' },
        ] }])
        if ((!Array.isArray(args.inputRefs) || args.inputRefs.length === 0) && args.inputTypes === undefined) await ask([{ id: 'inputTypes', header: '输入类型', question: '请选择输入类型：', options: [
          { label: 'A. PDF' }, { label: 'B. Word' }, { label: 'C. 图片/图表' }, { label: 'D. 数据文件' }, { label: 'E. DOI、URL 或文献条目' },
        ], multiSelect: true }])
        const profileLabel = typeof args.profile === 'string' ? args.profile : answers.get('profile')?.selected[0]?.slice(0, 1)
        const profile: ResearchIntegrityRequest['profile'] = profileLabel === 'C' || profileLabel === 'deep' ? 'deep' : profileLabel === 'B' || profileLabel === 'standard' ? 'standard' : 'basic'
        const onlineLabel = typeof args.onlineSources === 'string' ? args.onlineSources : answers.get('onlineSources')?.selected[0]?.slice(0, 1)
        const onlineSources: ResearchIntegrityRequest['onlineSources'] = onlineLabel === 'B' || onlineLabel === 'public-semantic-scholar' ? 'public-semantic-scholar' : onlineLabel === 'C' || onlineLabel === 'offline' ? 'offline' : 'public'
        const inputTypes = selected(args.inputTypes, ['pdf', 'word', 'image', 'data', 'reference'] as const)
        const answeredTypes = (answers.get('inputTypes')?.selected ?? []).map(label => label.slice(0, 1)).map(code => ({ A: 'pdf', B: 'word', C: 'image', D: 'data', E: 'reference' }[code])).filter((value): value is ResearchIntegrityRequest['inputTypes'][number] => value !== undefined)
        const inputRefs = Array.isArray(args.inputRefs) ? args.inputRefs.filter((item): item is string => typeof item === 'string') : []
        const requestId = randomUUID()
        const profileData: ResearchIntegrityRequest = { profile, modules, onlineSources, inputRefs, inputTypes: inputTypes.length ? inputTypes : answeredTypes, privacyMode: args.privacyMode === 'redact-identifiers' ? 'redact-identifiers' : 'local-only', outputFormat: args.outputFormat === 'json' || args.outputFormat === 'html' ? args.outputFormat : 'markdown' }
        exec.agent.session.append('research-integrity/requested', { ...profileData, requestId })
        const findings: ResearchIntegrityFinding[] = modules.map(module => ({
          status: inputRefs.length ? 'review_required' : 'unverifiable', severity: 'info', module,
          evidence: inputRefs.length ? `已登记 ${String(inputRefs.length)} 个输入，等待对应检查器执行。` : '未提供可检查的本地材料或文献标识。',
          source: module === 'literature' ? 'nature-ref-verifier / nature-academic-search' : module === 'images' ? 'zerowall-image-dup' : module === 'provenance' ? 'figure-provenance / nature-data' : module === 'statistics' ? 'stats-integrity / nature-statistics' : module === 'figures' ? 'zerowall-image-dup / figure-provenance' : module === 'data' ? 'nature-data / zerowall-image-dup' : 'citation-reviewer',
          metric: 'preflight', limitation: '本次结果是范围和依赖预检；相似度、来源缺失或检测失败不等于已证实造假。', suggested_action: inputRefs.length ? '继续运行对应模块并保存原始证据、来源和限制。' : '提供 PDF、Word、图片、数据文件或 DOI/URL 后继续。',
        }))
        // This route registers a request and performs dependency/input preflight only. A
        // completed event is reserved for an actual detector run that has saved evidence.
        const report: Record<string, JsonValue> = { requestId, cwd, task: { status: 'ready', profile, modules, onlineSources, next: 'run selected modules with their owning skills and save evidence' }, profile: profileData, findings,
          ...(profileData.outputFormat === 'markdown' ? { report: `# 科研可信度核查\n\n请求 ${requestId} 已登记，当前为执行前预检；未生成检测结论。` } : profileData.outputFormat === 'html' ? { report: `<h1>科研可信度核查</h1><p>请求 ${requestId} 已登记，当前为执行前预检；未生成检测结论。</p>` } : {}) }
        return report
      },
    })), 'zerowall-skills: conversational research-integrity route')
  })
}
