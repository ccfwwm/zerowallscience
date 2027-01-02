import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService, createDetachedSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { type Session, SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ModelSelection } from '@deepseek-ai/dsh-agent/types'
import { ReasoningEffortId, createUserMessage, isAgentLoopRequest, markAgentLoopRequest, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SkillsProjectionApi, McpServerProjectionInput } from '../src/host/projection.js'
import type { ClaudeSelection, ClaudeRequestHeader } from '../src/host/route.js'
import type { SubagentProvider, SubagentRun } from '@deepseek-ai/dsh-subagent'
import type { ClaudeCodeTurn } from '../src/shared/types.js'

const broker = vi.hoisted(() => ({ get: vi.fn() }))
// Transport registration is outside this unit boundary. Run the real Host,
// route resolver and projectors against explicit session-scoped Host services.
vi.mock('@deepseek-ai/dsh-typert-protocol', () => ({
  Remote: (target: unknown) => typeof target === 'function' ? target : () => {},
  TypertRemoteService: class {
    constructor(readonly ctx: Context) {}
  },
}))
vi.mock('@zerowall/dsh-plugin-ai-cloud/secrets', () => ({
  SecretBrokerClient: class { get = broker.get },
}))

import { CLAUDE_CODE_VERSION } from '../src/host/runtime.js'
import { assistantSelection } from '../src/host/assistant-selection.js'
import { ClaudeCodeService } from '../src/host/index.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

type Launch = { argv: string[]; cwd: string; env: Record<string, string>; signal: AbortSignal }
function optionValue(argv: string[], name: string): string | undefined {
  const prefix = `${name}=`
  return argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length)
}

type FakeProcess = ReturnType<typeof cliProcess>
function cliProcess() {
  const completion = deferred<{ exitCode: number | null; signal: NodeJS.Signals | null }>()
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough()
  let input = ''
  stdin.on('data', chunk => { input += chunk.toString('utf8') })
  const terminate = vi.fn(() => { stdout.end(); stderr.end(); completion.resolve({ exitCode: 143, signal: 'SIGTERM' }) })
  return {
    stdin, stdout, stderr, done: completion.promise, terminate,
    finish: (frames: unknown[], exitCode = 0) => {
      for (const frame of frames) stdout.write(`${JSON.stringify(frame)}\n`)
      stdout.end(); stderr.end(); completion.resolve({ exitCode, signal: null })
    },
    input: () => input,
  }
}

let directory: string
let cleanup: Array<() => Promise<unknown> | unknown>

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'zerowall-claude-host-'))
  cleanup = []
  vi.stubEnv('ZEROWALL_DESKTOP_RUNTIME_ROOT', directory)
  vi.stubEnv('ZEROWALL_CLAUDE_RUNTIME_ROOT', join(directory, 'managed'))
  broker.get.mockReset().mockResolvedValue(undefined)
})
afterEach(async () => {
  await Promise.allSettled(cleanup.map(dispose => Promise.resolve().then(dispose)))
  vi.unstubAllEnvs()
  await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
})

async function fixture(options: { previousVersion?: string; installedVersion?: string; account?: { identityRevision?(): number; cached(): Promise<object> }; missing?: boolean; autoInstall?: boolean; installing?: Promise<void> } = {}) {
  const configDir = join(directory, 'private-runtime', 'config')
  const cli = join(directory, 'private-runtime', 'versions', 'current', 'claude.js')
  const runtime = {
    configDir,
    inspect: vi.fn(async () => ({ installed: true, version: options.installedVersion ?? CLAUDE_CODE_VERSION, executablePath: cli, previousVersion: options.previousVersion ?? '2.1.309' })),
    status: vi.fn(async () => ({ installed: true, version: CLAUDE_CODE_VERSION, executablePath: cli, previousVersion: '2.1.309' })),
    getExecutablePath: vi.fn(async (): Promise<string | undefined> => cli),
    installOrUpdate: vi.fn(async () => undefined),
    rollback: vi.fn(async () => undefined),
    uninstall: vi.fn(async () => undefined),
    getCliEnvironment: vi.fn((turn: Record<string, string>, _unused: unknown, mcp: Record<string, string>, configured: Record<string, string>) => ({
      CLAUDE_CONFIG_DIR: configDir, HOME: join(directory, 'private-runtime', 'home'), DISABLE_AUTOUPDATER: '1', DISABLE_UPDATES: '1', ...configured, ...turn, ...mcp,
    })),
  }
  if (options.missing) {
    let installed = false
    runtime.inspect.mockImplementation(async () => ({ installed, version: CLAUDE_CODE_VERSION, executablePath: cli, previousVersion: '2.1.309' }))
    runtime.installOrUpdate.mockImplementation(async () => { await options.installing; installed = true })
    runtime.uninstall.mockImplementation(async () => { installed = false })
  }
  const selected = new Map<string, ClaudeSelection>()
  const presets = new Map<string, string>()
  const loggedHeaders = new Map<string, ClaudeRequestHeader>()
  const workspaces = new Map<string, string>()
  const processes: FakeProcess[] = []
  const chatRuns = new Map<string, { done: Promise<void>; chunks: unknown[] }>()
  const chatHistory = new Map<string, Array<{ processIndex: number; done: Promise<void>; chunks: unknown[] }>>()
  const registeredSubagentProviders: SubagentProvider[] = []
  const launches: Launch[] = []
  const servers: McpServerProjectionInput[] = []
  const credentials = vi.fn(async () => ({ value: 'host-only-route-secret-1234567890' }))
  const snapshot = vi.fn<SkillsProjectionApi['snapshot']>(async () => ({ complete: true, skills: [] }))
  const getSkill = vi.fn<SkillsProjectionApi['get']>(async () => undefined)
  const profile = { api: 'anthropic-messages', baseURL: 'https://provider.example.test/v1', apiKeyEnv: 'CLAUDE_TEST_KEY' }
  const managedRoute = vi.fn(async (_provider: string, model: string) => ({
    api: 'anthropic-messages', baseUrl: `https://${model}.example.test`,
  }))
  const managedCredential = vi.fn(async (_provider: string, model: string) => `host-only-key-for-${model}-1234567890`)
  const services: Record<string, unknown> = {
    ...(options.account ? { zerowallAccount: options.account } : {}),
    tools: { getAll: vi.fn(() => []), schemas: vi.fn(() => []), execute: vi.fn() },
    agentDefaultModel: { currentSelection: vi.fn(() => ({ provider: 'custom-anthropic', model: 'fallback' })) },
    sessionProjections: { register: vi.fn(), stateOf: vi.fn((session: { id: string }, key: string) => key === 'agentPreset'
      ? presets.get(session.id) ?? null : { pending: selected.get(session.id) }) },
    workingDirectory: { get: vi.fn((session: { id: string }) => workspaces.get(session.id)) },
    llm: { resolveCallConfig: vi.fn(async (value: unknown) => value), listConfigurableProviders: vi.fn(() => [{ provider: 'custom-anthropic', settingsNs: 'provider-settings', settingsPath: ['profile'] }]) },
    settings: { describe: vi.fn(() => [{ ns: 'provider-settings', value: { profile } }]) },
    agentPresets: {},
    subagents: { registerProvider: vi.fn((provider: SubagentProvider) => { registeredSubagentProviders.push(provider); return () => { const i = registeredSubagentProviders.indexOf(provider); if (i >= 0) registeredSubagentProviders.splice(i, 1) } }) },
    credentials: { resolve: credentials },
    skills: { snapshot, get: getSkill, inventory: vi.fn(async () => ({ entries: [], complete: true })) },
    zerowallMcpConfigurationStore: { listMcpServers: vi.fn(() => servers) },
    zerowallEnvironment: {
      listVariables: vi.fn(async () => [{ name: 'CUSTOM_BUILD_TOKEN' }]),
      readVariable: vi.fn(async () => 'host-only-configured-env-secret-1234567890'),
    },
    zerowallMcpRouteResolver: { resolve: managedRoute },
    zerowallAiCloudCredentialResolver: { resolve: managedCredential },
    subprocess: { spawn: vi.fn((spec: Launch) => {
      launches.push(spec)
      const handle = cliProcess()
      processes.push(handle)
      return handle
    }) },
  }
  const effects: Array<() => unknown> = []
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const context = {
    tools: services.tools, llm: services.llm, workingDirectory: services.workingDirectory,
    sessionProjections: services.sessionProjections,
    get: (key: string) => services[key],
    on: (event: string, callback: (...args: unknown[]) => unknown) => { handlers.set(event, callback); return () => handlers.delete(event) },
    inject: (keys: string[], callback: (scope: unknown) => unknown) => {
      if (keys.every(key => key in services)) callback(context)
    },
    effect: (effect: () => unknown) => { effects.push(effect) },
  }
  const routing = { stateOf: (session: Session) => session.snapshotEvents().reduce(assistantSelection.apply, assistantSelection.init()) }
  const host = new ClaudeCodeService(context as Context, { autoInstall: options.autoInstall, routing })
  // The runtime manager has its own filesystem/install contract tests. Inject
  // its process-free double here without launching pnpm or a real Claude CLI.
  Object.defineProperty(host, 'manager', { value: runtime })
  if (options.account) Object.defineProperty(host, 'codexManager', { value: runtime })
  const storage = new Context()
  await storage.use(MemorySessionDataService)
  cleanup.push(() => storage.fiber.dispose())
  const agent = async (id: string, preset = 'standard') => {
    const cwd = join(directory, 'projects', id)
    workspaces.set(id, cwd)
    selected.set(id, { provider: 'custom-anthropic', model: `model-${id}` })
    presets.set(id, preset)
    await mkdir(cwd, { recursive: true })
    const session = await createDetachedSession(storage, { id: SessionId(id) })
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    vi.spyOn(session, 'requestHeader').mockImplementation(() => loggedHeaders.get(id) as never)
    vi.spyOn(session, 'append')
    return { id, session, ctx: context } as Agent
  }
  const begin = async (agent: Agent, text: string, signal?: AbortSignal) => {
    // Exercise the production route: select the Claude preset, let agent/request
    // resolve it, and feed the marked agent-loop request through llm/stream.
    presets.set(agent.id, 'claude')
    const logged = loggedHeaders.get(agent.id)
    const selection = selected.get(agent.id) ?? (logged ? {
      provider: logged.config.provider, model: logged.config.model,
      ...(logged.config.reasoningEffort && logged.adapterDefaults?.reasoningEffort !== true ? { reasoningEffort: logged.config.reasoningEffort } : {}),
    } : { provider: 'custom-anthropic', model: `model-${agent.id}` })
    const requestHook = handlers.get('agent/request') as (payload: { agent: Agent }, next: () => Promise<unknown>) => Promise<unknown>
    await requestHook({ agent }, async () => selection)
    const llm = handlers.get('llm/stream') as (options: GenerateOptions, next: () => AsyncIterable<never>) => AsyncIterable<unknown>
    const request = markAgentLoopRequest({ ...selection, sessionId: agent.id,
      messages: [{ role: 'user', content: [{ type: 'text', text }] }], ...(signal ? { signal } : {}),
    } as GenerateOptions)
    const chunks: unknown[] = []
    const before = processes.length
    let settled = false
    const done = (async () => {
      for await (const chunk of llm(request, async function* () {})) chunks.push(chunk)
    })().finally(() => { settled = true })
    chatRuns.set(agent.id, { done, chunks })
    const history = chatHistory.get(agent.id) ?? []
    history.push({ processIndex: before, done, chunks })
    chatHistory.set(agent.id, history)
    return { before, done, chunks, get settled() { return settled } }
  }
  const start = async (agent: Agent, text: string, signal?: AbortSignal): Promise<ClaudeCodeTurn | null> => {
    const run = await begin(agent, text, signal)
    for (let attempt = 0; attempt < 500 && processes.length === run.before && !run.settled; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 2))
    }
    return host.read(agent)
  }
  const finish = async (agent: Agent, index: number, code = 0, frames: unknown[] = [{ type: 'result', result: 'completed' }]) => {
    processes[index]!.finish(frames, code)
    await chatHistory.get(agent.id)?.find(run => run.processIndex === index)?.done
    await vi.waitFor(() => expect(host.read(agent)?.running).toBe(false))
  }
  cleanup.push(async () => {
    for (const handle of processes) handle.finish([], 143)
    for (const effect of effects) {
      const dispose = effect()
      if (typeof dispose === 'function') await dispose()
    }
    await new Promise<void>(resolve => setImmediate(resolve))
  })
  return { host, runtime, agent, selected, presets, loggedHeaders, workspaces, launches, processes, chatRuns, chatHistory, begin, start, handlers, servers, credentials,
    snapshot, getSkill, profile, services, managedRoute, managedCredential, configDir, cli, finish, registeredSubagentProviders }
}

async function fileContents(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return (await Promise.all(entries.map(entry => entry.isDirectory()
    ? fileContents(join(root, entry.name))
    : readFile(join(root, entry.name), 'utf8').then(text => [text])))).flat()
}

describe('Claude Code Host session boundary', () => {
  it('updates the previous CLI on startup and respects an explicit rollback from the target', async () => {
    const older = await fixture({ installedVersion: '2.1.352' })
    await vi.waitFor(() => expect(older.runtime.installOrUpdate).toHaveBeenCalledOnce())
    const rollback = await fixture({ installedVersion: '2.1.352', previousVersion: CLAUDE_CODE_VERSION })
    await rollback.host.settingsStatus()
    expect(rollback.runtime.installOrUpdate).not.toHaveBeenCalled()
  })

  it('automatically prepares a missing CLI without account login and shares manual requests with startup', async () => {
    const installing = deferred<void>()
    const f = await fixture({ missing: true, installing: installing.promise })
    try {
      await vi.waitFor(() => expect(f.runtime.installOrUpdate).toHaveBeenCalledOnce())
      const manual = f.host.settingsInstall()
      installing.resolve()
      expect(await manual).toMatchObject({ installed: true, readiness: 'ready' })
      expect(f.runtime.installOrUpdate).toHaveBeenCalledOnce()
      expect(await f.host.settingsStatus()).toMatchObject({ installed: true })
      expect(f.runtime.installOrUpdate).toHaveBeenCalledOnce()
    } finally { installing.resolve() }
  })
  it('respects disabled automatic installation and preserves explicit uninstall across a restart', async () => {
    const f = await fixture({ missing: true, autoInstall: false })
    await f.host.settingsGet()
    expect(f.runtime.installOrUpdate).not.toHaveBeenCalled()
    await f.host.settingsInstall()
    expect(f.runtime.installOrUpdate).toHaveBeenCalledOnce()
    await f.host.settingsUninstall()
    expect(JSON.parse(await readFile(join(directory, 'managed', 'auto-install.json'), 'utf8'))).toEqual({ disabled: true })
    const restarted = await fixture({ missing: true })
    await restarted.host.settingsGet()
    expect(restarted.runtime.installOrUpdate).not.toHaveBeenCalled()
    await restarted.host.settingsInstall()
    expect(restarted.runtime.installOrUpdate).toHaveBeenCalledOnce()
  })
  it('keeps six Claude choices durable and session-local, while native control uses canonical Host presets', async () => {
    const f = await fixture(), agent = await f.agent('permissions', 'claude'), other = await f.agent('permissions-other', 'claude')
    type Session = Agent['session']
    const permissionState = (session: Session) => session.snapshotEvents().reduce((state, event) => {
      if (event.type === 'sandbox/mode') state.sandbox = event.data.mode
      if (event.type === 'approval/policy') state.approval = event.data.policy
      if (event.type === 'permission/preset') state.preset = event.data.preset
      return state
    }, { sandbox: 'read-only', approval: 'ask', preset: 'read-only' })
    const nativeSet = vi.fn((session: Session, value: string) => {
      session.append('permission/preset', { preset: value })
      session.append('sandbox/mode', { mode: value === 'auto' ? 'danger-full-access' : value as never })
      session.append('approval/policy', { policy: value === 'danger-full-access' ? 'never' : 'ask' })
    })
    f.services.permissionPresets = {
      current: (session: Session) => permissionState(session).preset,
      resolve: () => undefined,
      names: ['read-only', 'workspace-write', 'danger-full-access', 'auto'],
      optionOf: (value: string) => ({ value, name: value }), set: nativeSet,
    }
    f.services.sessionProjections = { stateOf: (session: Session, key: string) => key === 'permissions' ? permissionState(session)
      : key === 'agentPreset' ? f.presets.get(session.id) : { pending: f.selected.get(session.id) } }
    const request = f.handlers.get('agent/request')!
    await f.host.settingsUpdate({ permissionMode: 'default', permissionSelector: 'plugin' })
    await request({ agent }, async () => ({ provider: 'custom-anthropic', model: 'test' }))
    await f.host.settingsUpdate({ permissionMode: 'plan' })
    expect(await f.host.permissionView(agent)).toMatchObject({ mode: 'default' })
    await request({ agent: other }, async () => ({ provider: 'custom-anthropic', model: 'test' }))
    expect(await f.host.permissionView(other)).toMatchObject({ mode: 'plan' })
    const modes = ['plan', 'default', 'acceptEdits', 'dontAsk', 'auto', 'bypassPermissions'] as const
    for (const mode of modes) {
      const view = await f.host.permissionSet(agent, mode)
      expect(view).toMatchObject({ source: 'plugin', mode,
        hostSandbox: mode === 'plan' ? 'read-only' : mode === 'bypassPermissions' ? 'danger-full-access' : 'workspace-write',
        hostApproval: mode === 'dontAsk' || mode === 'bypassPermissions' ? 'never' : 'ask' })
    }
    expect(nativeSet).not.toHaveBeenCalled()
    await f.host.settingsUpdate({ permissionSelector: 'native' })
    for (const [value, mode] of [['read-only', 'plan'], ['workspace-write', 'acceptEdits'], ['danger-full-access', 'bypassPermissions'], ['auto', 'default']]) {
      expect(await f.host.permissionSet(agent, value!)).toMatchObject({ source: 'native', mode, hostPreset: value })
    }
    expect(nativeSet).toHaveBeenCalledTimes(4)
    agent.session.append('permission/preset', { preset: 'custom' })
    expect(await f.host.permissionView(agent)).toMatchObject({ mode: 'default', hostSandbox: 'danger-full-access', hostApproval: 'ask' })
    expect((await f.host.permissionView(agent)).nativeOptions).toContainEqual({ value: 'auto', name: 'auto' })
    await f.host.settingsUpdate({ permissionSelector: 'plugin' })
    const running = await f.host.permissionSet(agent, 'default')
    const owner = (f.host as unknown as { sessions: Map<string, { turn?: unknown }> }).sessions.get(agent.id)!
    owner.turn = { view: { running: true, permission: running } }
    expect(await f.host.permissionSet(agent, 'plan')).toMatchObject({ mode: 'plan', runningMode: 'default', hostSandbox: 'workspace-write' })
    expect(await f.host.permissionView(other)).toMatchObject({ mode: 'plan', hostSandbox: 'read-only' })
    owner.turn = undefined
    await request({ agent }, async () => ({ provider: 'custom-anthropic', model: 'test' }))
    expect(await f.host.permissionView(agent)).toMatchObject({ mode: 'plan', hostSandbox: 'read-only' })
  })

  it('pins the manual Messages route while delivering private permission rules over SDK stdin', async () => {
    const f = await fixture(), agent = await f.agent('manual')
    const path = join(f.configDir, 'settings.json')
    const saved = JSON.stringify({
      modelOverrides: { 'model-manual': 'other-model' }, fallbackModel: ['another-model'],
      permissions: { deny: ['Read(.env)'] }, sandbox: { enabled: true },
      env: { TOOL_TOKEN: 'private-tool-token', ANTHROPIC_AUTH_TOKEN: 'other-secret' },
    })
    await mkdir(f.configDir, { recursive: true })
    await writeFile(path, saved)
    const readVariable = vi.fn(async () => 'other-provider')
    f.services.zerowallEnvironment = { listVariables: async () => [{ name: 'CLAUDE_CODE_USE_VERTEX' }], readVariable }
    await f.start(agent, 'Hello')
    const launch = f.launches[0]!
    expect(launch.env).toMatchObject({ ANTHROPIC_BASE_URL: 'https://provider.example.test', ANTHROPIC_MODEL: 'model-manual' })
    expect(optionValue(launch.argv, '--model')).toBe('model-manual')
    expect(optionValue(launch.argv, '--setting-sources')).toBe('')
    expect(readVariable).not.toHaveBeenCalled()
    expect(launch.argv.join(' ')).not.toContain('private-tool-token')
    const input = f.processes[0]!.input()
    expect(input).toContain('Read(.env)')
    expect(input).toContain('private-tool-token')
    expect(input).not.toMatch(/other-model|another-model|other-secret/u)
    await f.finish(agent, 0)
    expect(await readFile(path, 'utf8')).toBe(saved)
  })

  it('routes Claude preset requests through the managed CLI and projects the selected model resources', async () => {
    const f = await fixture(), agent = await f.agent('chat', 'claude')
    await f.host.settingsUpdate({ renderer: 'native' })
    f.snapshot.mockResolvedValue({ complete: true, skills: [{ name: 'review-plan', description: 'Review a plan', invocation: { modelInvocable: true } }] })
    f.getSkill.mockResolvedValue({ name: 'review-plan', description: 'Review a plan', invocation: { modelInvocable: true }, content: 'Use the project review checklist.' })
    broker.get.mockImplementation(async (key: string) => key === 'zerowall.environment.var.mcp_token' ? 'host-only-mcp-secret-1234567890' : undefined)
    f.servers.push({ name: 'Tools', serverName: 'tools', transport: 'stdio', enabled: true,
      command: 'node', args: ['server.mjs'], cwd: '', envRefs: { API_TOKEN: 'MCP_TOKEN' }, headerRefs: {} })
    const requestHook = f.handlers.get('agent/request') as (payload: { agent: Agent }, next: () => Promise<{ provider: string; model: string }>) => Promise<unknown>
    await requestHook({ agent }, async () => ({ provider: 'custom-anthropic', model: 'selected-claude' }))
    expect((f.host as unknown as { chatAgents: Map<string, unknown> }).chatAgents.has(agent.id)).toBe(true)
    const llmHook = f.handlers.get('llm/stream') as (options: GenerateOptions, next: () => AsyncIterable<unknown>) => AsyncIterable<unknown>
    const request = markAgentLoopRequest({
      provider: 'custom-anthropic', model: 'selected-claude', sessionId: agent.id,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Use my configured Claude environment.' }] }],
    } as GenerateOptions)
    expect(isAgentLoopRequest(request)).toBe(true)
    let fallbackCalled = false
    const stream = llmHook(request, () => { fallbackCalled = true; return (async function* () {})() })
    const iterator = stream[Symbol.asyncIterator]()
    const first = iterator.next()
    await vi.waitFor(() => expect(f.processes).toHaveLength(1))
    const launched = f.launches[0]!
    expect(launched.argv).toContain('--include-partial-messages')
    expect(launched.argv).toContain('--input-format')
    expect(launched.argv).toContain('stream-json')
    expect(optionValue(launched.argv, '--model')).toBe('selected-claude')
    expect(launched.env.ANTHROPIC_API_KEY).toBe('host-only-route-secret-1234567890')
    expect(launched.env.DISABLE_AUTOUPDATER).toBe('1')
    expect(launched.env.DISABLE_UPDATES).toBe('1')
    expect(launched.env.CUSTOM_BUILD_TOKEN).toBe('host-only-configured-env-secret-1234567890')
    expect(Object.values(launched.env)).not.toContain('host-only-mcp-secret-1234567890')
    expect(launched.argv).not.toContain('--no-session-persistence')
    expect(launched.argv.join(' ')).toContain('zerowall')
    const pluginDir = optionValue(launched.argv, '--plugin-dir')!
    expect((await fileContents(pluginDir)).join('\n')).toContain('Use the project review checklist.')
    expect(f.processes[0]!.input()).toContain('initialize')
    f.processes[0]!.stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })}\n`)
    expect(await first).toMatchObject({ done: false, value: { type: 'block-start', index: 0, blockType: 'text' } })
    const visibleDelta = iterator.next()
    const streamed = 'Claude streaming output remains visible before the CLI process exits. '
    f.processes[0]!.stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: streamed } } })}\n`)
    const visible = await visibleDelta
    expect(visible).toMatchObject({ done: false, value: { type: 'text-delta', index: 0 } })
    expect((visible.value as { text: string }).text.length).toBeGreaterThan(0)
    const chunks = [visible]
    const trailing = iterator.next()
    f.processes[0]!.finish([
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'The final response has arrived.' } } },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } },
      { type: 'result', is_error: false, result: 'Claude response' },
    ])
    chunks.push(await trailing)
    while (true) {
      const next = await iterator.next()
      if (next.done) break
      chunks.push(next)
    }
    expect(fallbackCalled).toBe(false)
    expect(chunks.filter(chunk => (chunk.value as { type?: string } | undefined)?.type === 'text-delta').length).toBeGreaterThanOrEqual(2)
    expect(chunks.map(chunk => chunk.value)).toContainEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(f.host.read(agent)?.running).toBe(false)
    await expect(f.host.settingsGlobalUpdate({ outputStyle: 'Concise' })).resolves.toMatchObject({
      settings: expect.arrayContaining([expect.objectContaining({ key: 'outputStyle', value: 'Concise' })]),
    })
  })

  it('keeps slash controls in conversation input and applies safe configuration without exposing environment values', async () => {
    const f = await fixture(), agent = await f.agent('chat-config', 'claude')
    await f.start(agent, '/config')
    expect(f.processes).toHaveLength(0)
    expect(f.chatRuns.get(agent.id)?.chunks).toContainEqual(expect.objectContaining({
      type: 'text-delta', text: expect.stringContaining('promptCacheTtl: requested=5m; effective=5m'),
    }))
    expect(JSON.stringify(f.chatRuns.get(agent.id)?.chunks)).not.toContain('host-only-configured-env-secret-1234567890')

    await f.start(agent, '/config subagentPromptCacheTtl 1h')
    expect(f.processes).toHaveLength(0)

    await f.start(agent, '/config promptCacheTtl 5m')
    expect(f.processes).toHaveLength(0)
    expect(f.chatRuns.get(agent.id)?.chunks).toContainEqual(expect.objectContaining({
      type: 'text-delta', text: expect.stringContaining('promptCacheTtl: requested=5m; effective=5m'),
    }))
    expect(await f.host.settingsGet()).toMatchObject({ promptCacheTtl: '5m', subagentPromptCacheTtl: '1h' })
  })

  it('resumes one native session across Chat, a verified compact command, and Chat again', async () => {
    const f = await fixture(), agent = await f.agent('chat-cli-chat', 'claude')
    await f.handlers.get('agent/request')!({ agent }, async () => ({ provider: 'custom-anthropic', model: 'test' }))
    const llm = f.handlers.get('llm/stream') as (options: GenerateOptions, next: () => AsyncIterable<never>) => AsyncIterable<unknown>
    const runChat = (text: string) => (async () => {
      const request = markAgentLoopRequest({ provider: 'custom-anthropic', model: 'test', sessionId: agent.id,
        messages: [{ role: 'user', content: [{ type: 'text', text }] }] } as GenerateOptions)
      for await (const _chunk of llm(request, async function* () {})) { /* consume the response */ }
    })()
    const response = (id: string) => [
      { type: 'system', subtype: 'init', session_id: id },
      { type: 'stream_event', event: { type: 'message_start', message: { id: `message-${id}`, model: 'test', usage: { input_tokens: 12, output_tokens: 0 } } } },
      { type: 'result', result: 'completed' },
    ]

    const firstChat = runChat('First chat turn')
    await vi.waitFor(() => expect(f.processes).toHaveLength(1))
    const nativeId = f.host.read(agent)?.nativeSessionId
    expect(nativeId).toBeTruthy()
    f.processes[0]!.finish(response(nativeId!))
    await firstChat

    // The fake SDK process does not write Claude's durable project transcript.
    // Persist a minimal record so the binding recovery path can verify that the
    // native session still exists before it resumes the same ID.
    const projectKey = `-${f.workspaces.get(agent.id)!.replace(/[:\\/]+/gu, '-')}`
    const projectDirectory = join(f.configDir, 'projects', projectKey)
    await mkdir(projectDirectory, { recursive: true })
    await writeFile(join(projectDirectory, `${nativeId}.jsonl`), '{"type":"user","uuid":"11111111-2222-4333-8444-555555555555"}\n')

    const compactChunks: unknown[] = []
    const compact = (async () => {
      const request = markAgentLoopRequest({ provider: 'custom-anthropic', model: 'test', sessionId: agent.id,
        messages: [{ role: 'user', content: [{ type: 'text', text: '/压缩 focus on architecture' }] }] } as GenerateOptions)
      for await (const chunk of llm(request, async function* () { throw new Error('Slash command must not fall back to provider prose') })) compactChunks.push(chunk)
    })()
    await vi.waitFor(() => expect(f.processes).toHaveLength(2))
    expect(f.launches[1]!.argv.join(' ')).toContain(nativeId!)
    await vi.waitFor(() => expect(f.processes[1]!.input()).toContain('/compact focus on architecture'))
    f.processes[1]!.finish([
      { type: 'system', subtype: 'init', session_id: nativeId },
      { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 180000, post_tokens: 50000 } },
      { type: 'result', result: 'compacted' },
    ])
    await compact
    const compactState = f.host.read(agent)
    expect(compactState?.lastCompact).toMatchObject({ trigger: 'manual', preTokens: 180000, postTokens: 50000 })
    expect(compactChunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: expect.stringContaining('compact_boundary') }))

    const thirdChat = runChat('Continue after compaction')
    await vi.waitFor(() => expect(f.processes).toHaveLength(3))
    expect(f.launches[2]!.argv.join(' ')).toContain(nativeId!)
    f.processes[2]!.finish(response(nativeId!))
    await thirdChat

    const files = await readdir(join(f.configDir, 'bindings'))
    const binding = JSON.parse(await readFile(join(f.configDir, 'bindings', files[0]!), 'utf8'))
    expect(binding).toMatchObject({ nativeId, initialized: true, state: 'idle' })
    expect(binding.pending).toBeUndefined()
  })

  it('delegates using this conversation’s committed target despite a new default or pending switch and blocks work after logout', async () => {
    let revision = 1
    const claude = { provider: 'zerowall-ai-cloud-a', model: 'claude-test' }
    const codex = { provider: 'zerowall-ai-cloud-b', model: 'gpt-test' }
    const view = {
      status: 'signedIn', email: 'user@example.test', gatewayBaseUrl: 'https://test.example.test',
      groups: [{ groupId: 'a', rateMultiplier: 2 }, { groupId: 'b', rateMultiplier: 0.5 }],
      models: [claude, codex].map(({ provider, model }, i) => ({ providerId: provider, modelId: model, groupId: i ? 'b' : 'a', groupName: i ? 'B' : 'A' })),
    }
    const f = await fixture({ account: { identityRevision: () => revision, cached: async () => view } })
    const parent = await f.agent('managed-parent', 'codex')
    const initial = await f.host.assistantPanel()
    const selected = initial.choices.find(item => item.engine === 'codex')!
    const chat = await f.host.assistantSetChatDefault('codex', selected.id)
    expect(chat.chatDefaults).toEqual({ codex: selected.id })
    const settings = { effort: 'medium', autoInstall: false, startupSeconds: 75 } as const
    expect((await f.host.assistantSaveCodexSettings(settings)).codexSettings).toEqual(settings)
    expect((await f.host.assistantSaveCodexSettings({})).codexSettings).toEqual({ autoInstall: true, startupSeconds: 45 })
    const other = { provider: 'zerowall-ai-cloud-alt', model: 'claude-other' }
    view.models.push({ providerId: other.provider, groupId: 'a', groupName: 'A', modelId: other.model })
    const otherChoice = (await f.host.assistantPanel()).choices.find(item => item.model === other.model)!
    await f.host.assistantSetChatDefault('claude', otherChoice.id)
    parent.session.append('request/header', { reason: 'initial', header: { config: { ...claude, reasoningEffort: ReasoningEffortId('medium') } } })
    const events = () => parent.session.snapshotEvents()
    const checkpoint = assistantSelection.stateSchema.parse(JSON.parse(JSON.stringify(events().reduce(assistantSelection.apply, assistantSelection.init()))))
    const index = events().length
    parent.session.append('request/header', { reason: 'change', header: { config: codex } })
    Object.assign(parent, { status: 'running' })
    await f.host.assistantSelect(parent, other, otherChoice.id)
    const routing = events().reduce(assistantSelection.apply, assistantSelection.init())
    expect(events().slice(index).reduce(assistantSelection.apply, checkpoint)).toEqual(routing)
    expect(routing.view.used).toEqual({ claude: { ...claude, reasoningEffort: 'medium' }, codex })
    expect(routing.view.next).toEqual(other)
    expect(f.handlers.has('agent/inbox/claimed')).toBe(true)
    f.selected.set(parent.id, codex)
    f.managedRoute.mockResolvedValue({ api: 'anthropic-messages', baseUrl: view.gatewayBaseUrl })
    const provider = f.registeredSubagentProviders.find(item => item.name === 'zerowall-claude')!
    const args = { cwd: f.workspaces.get(parent.id)!, parent, prompt: [{ type: 'text' as const, text: 'Review' }], signal: new AbortController().signal }
    const run = await provider.start!(args)
    expect(f.launches[0]?.env).toMatchObject({ ANTHROPIC_MODEL: claude.model, ANTHROPIC_BASE_URL: view.gatewayBaseUrl })
    expect(f.managedCredential).toHaveBeenCalledWith(claude.provider, claude.model)
    await expect(provider.start!(args)).rejects.toMatchObject({ code: 'ASSISTANT_BUSY' })
    await f.host.assistantCollaborate(false)
    expect(f.launches[0]?.signal.aborted).toBe(false)
    f.processes[0]!.finish([{ type: 'result', result: 'Reviewed', is_error: false }])
    expect(await run.result).toMatchObject({ stopReason: 'completed' })
    await expect(provider.start!(args)).rejects.toMatchObject({ code: 'ASSISTANT_DISABLED' })
    await f.host.assistantCollaborate(true)
    expect(f.selected.get(parent.id)).toEqual(codex)
    ++revision
    view.status = 'signedOut'
    f.handlers.get('zerowall/account-updated')!(view)
    await expect(provider.start!(args)).rejects.toMatchObject({ code: 'ASSISTANT_ACCOUNT' })
    expect(f.launches).toHaveLength(1)
  })

  it('starts Codex without setup, transfers to Claude and back, switches cloud groups and blocks another account', async () => {
    const routes = { provider: 'zerowall-ai-cloud-b', model: 'gpt-test' }
    const view = {
      status: 'signedIn', email: 'user@example.test', gatewayBaseUrl: 'https://test.example.test',
      groups: [{ groupId: 'b', rateMultiplier: 0.5 }],
      models: [{ providerId: routes.provider, modelId: routes.model, groupId: 'b', groupName: 'B' }],
    }
    const f = await fixture({ account: { cached: async () => view } })
    vi.stubEnv('ZEROWALL_DESKTOP_PNPM_ENTRY', directory)
    vi.stubEnv('DSH_DESKTOP_NODE_EXECUTABLE', process.execPath)
    const agent = await f.agent('codex-chat', 'codex')
    const panel = await f.host.assistantPanel()
    expect(panel).toMatchObject({ connected: true, outdatedAccount: false, choices: [routes] })
    f.managedRoute.mockResolvedValue({ api: 'openai-responses', baseUrl: view.gatewayBaseUrl + '/v1' })
    const calls: string[] = []
    const sent: string[] = []
    let interruptTurn = false
    const claudeProcess = f.services.subprocess
    f.services.subprocess = { spawn: (spec: Launch) => {
      f.launches.push(spec)
      const process = cliProcess()
      process.stdin.on('data', data => {
        const request = JSON.parse(data.toString())
        const send = (message: object) => process.stdout.write(JSON.stringify(message) + '\n')
        const result = (value: object) => send({ id: request.id, result: value })
        calls.push(request.method)
        if (request.method === 'initialize') result({})
        if (request.method === 'thread/start' || request.method === 'thread/resume') {
          if (request.method === 'thread/resume') expect(request.params.threadId).toBe('private-thread')
          result({ modelProvider: 'zerowall', model: routes.model, thread: { id: 'private-thread', ephemeral: false } })
        }
        if (request.method === 'turn/start') {
          expect(request.params.model).toBe(routes.model)
          sent.push(request.params.input[0].text)
          const turnId = 'turn-' + sent.length
          result({ turn: { id: turnId } })
          if (interruptTurn) return
          const event = (method: string, fields: object) => send({ method, params: { threadId: 'private-thread', turnId, ...fields } })
          event('item/completed', { item: { type: 'agentMessage', text: 'answer' } })
          event('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 2, outputTokens: 1 } } })
          event('turn/completed', { turn: { id: turnId, status: 'completed' } })
        }
      })
      return { ...process, waitForExit: () => process.done }
    } }
    const run = async (texts: string[], target = routes) => {
      await f.handlers.get('agent/request')!({ agent }, async () => target)
      const request = markAgentLoopRequest({ ...target, sessionId: agent.id,
        messages: texts.map(text => ({ role: text.startsWith('answer') ? 'assistant' : 'user', content: [{ type: 'text', text }] })) } as GenerateOptions)
      const stream = f.handlers.get('llm/stream')!(request, async function* () { throw new Error('fallback') }) as AsyncIterable<unknown>
      return Array.fromAsync(stream)
    }
    const first = await run(['first'])
    expect(first).toContainEqual(expect.objectContaining({ type: 'usage', usage: expect.objectContaining({ inputTokens: 2 }) }))
    routes.model = 'gpt-next'
    view.models.push({ ...view.models[0]!, modelId: routes.model })
    const second = (await f.host.assistantPanel()).choices.find(choice => choice.model === routes.model)!
    expect(second.routeId).toBe(panel.choices[0]!.routeId)
    expect((await run(['first', 'second'])).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(calls.filter(name => name.startsWith('thread/'))).toEqual(['thread/start', 'thread/resume'])
    expect(sent[1]).toBe('second')
    expect(f.launches[1]?.env.ZEROWALL_CODEX_KEY).toBe('host-only-key-for-gpt-next-1234567890')
    expect(f.launches[0]?.env.ZEROWALL_CODEX_KEY).toBe('host-only-key-for-gpt-test-1234567890')
    const claude = { provider: 'zerowall-ai-cloud-c-messages', model: 'claude-new' }
    const model = { current: () => f.selected.get(agent.id), select: vi.fn((choice: ClaudeSelection) => f.selected.set(agent.id, choice)) }
    Object.assign(agent, { model, inbox: { nextTurn: [], nextStep: [] }, status: 'idle' })
    view.groups.push({ groupId: 'c', rateMultiplier: 2 })
    view.models.push({ groupId: 'c', groupName: 'C', providerId: claude.provider, modelId: claude.model })
    const claudeChoice = (await f.host.assistantPanel()).choices.find(row => row.model === claude.model)!
    const codexProcess = f.services.subprocess
    interruptTurn = true
    const interrupted = run(['first', 'second', 'stop here'])
    await vi.waitFor(() => expect(sent).toHaveLength(3))
    await f.host.stop(agent)
    expect((await interrupted).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'aborted' } })
    interruptTurn = false
    f.services.subprocess = claudeProcess
    f.managedRoute.mockResolvedValueOnce({ api: 'anthropic-messages', baseUrl: view.gatewayBaseUrl + '/v1' })
    await f.host.assistantSelect(agent, claude, claudeChoice.id)
    expect(model.current()).toEqual(claude)
    const history = ['first', 'answer one', 'second', 'answer two', 'relay']
    f.services.permissionPresets = {
      current: () => 'auto', names: ['auto'], optionOf: (value: string) => ({ value }),
      resolve: () => ({ sandbox: 'danger-full-access', approval: 'ask' }),
    }
    const transfer = run(history, claude)
    await vi.waitFor(() => expect(f.processes[0]?.input()).toContain('answer two'))
    expect(f.launches[3]!.env.ANTHROPIC_MODEL).toBe(claude.model)
    expect(optionValue(f.launches[3]!.argv, '--permission-mode')).toBe('default')
    expect(f.launches[3]!.argv).not.toContain('--allow-dangerously-skip-permissions')
    f.processes[0]!.finish([{ type: 'result', result: 'answer Claude' }])
    expect((await transfer).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    f.services.subprocess = codexProcess
    await f.host.assistantSelect(agent, routes, second.id)
    expect(f.presets.get(agent.id)).toBe('codex')
    expect(model.current()).toEqual(routes)
    expect((await run([...history, 'answer Claude', 'return'])).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(calls.filter(name => name.startsWith('thread/'))).toEqual(['thread/start', 'thread/resume', 'thread/resume', 'thread/start'])
    expect(sent[3]!.match(/answer Claude/gu)).toHaveLength(1)
    expect(sent[3]!.match(/answer two/gu)).toHaveLength(1)
    const alternate = { ...routes, provider: 'zerowall-ai-cloud-x-responses' }
    view.groups.push({ groupId: 'x', rateMultiplier: 1.5 })
    view.models.push({ groupId: 'x', groupName: 'Other', providerId: alternate.provider, modelId: alternate.model })
    const target = (await f.host.assistantPanel()).choices.find(row => row.provider === alternate.provider)!
    await expect(f.host.assistantSelect(agent, alternate, second.id)).rejects.toMatchObject({ code: 'ASSISTANT_CHANGED' })
    expect(model.current()).toEqual(routes)
    await f.host.assistantSelect(agent, alternate, target.id)
    expect(model.current()).toEqual(alternate)
    expect((await run([...history, 'answer Claude', 'return', 'answer Codex', 'new group'], alternate)).at(-1))
      .toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(f.managedCredential).toHaveBeenLastCalledWith(alternate.provider, alternate.model)
    expect(calls.filter(name => name.startsWith('thread/')).at(-1)).toBe('thread/start')
    expect(sent[4]!.match(/answer Codex/gu)).toHaveLength(1)
    const switches = agent.session.snapshotEvents().flatMap(event =>
      event.ignorable && String(event.type) === 'plugin:zerowall-assistant/selection'
        ? [assistantSelection.apply(assistantSelection.init(), event).view.next] : [])
    expect(switches).toMatchInlineSnapshot(`
      [
        {
          "model": "claude-new",
          "provider": "zerowall-ai-cloud-c-messages",
        },
        {
          "model": "gpt-next",
          "provider": "zerowall-ai-cloud-b",
        },
        {
          "model": "gpt-next",
          "provider": "zerowall-ai-cloud-x-responses",
        },
      ]
    `)
    expect(JSON.stringify(agent.session.snapshotEvents())).not.toContain('host-only-key')
    view.email = 'another@example.test'
    expect((await run(['first', 'second', 'third'])).at(-1)).toMatchObject({ type: 'finish', reason: { failure: { code: 'ASSISTANT_HISTORY' } } })
    expect(f.launches).toHaveLength(6)
  })

  it('replays the queue across a restart, keeping steering and approvals on the active turn', async () => {
    const codex = { provider: 'zerowall-ai-cloud-b-responses', model: 'gpt-test' }
    const claude = { provider: 'zerowall-ai-cloud-c-messages', model: 'claude-test' }
    const view = {
      status: 'signedIn', email: 'user@example.test', gatewayBaseUrl: 'https://test.example.test',
      models: [codex, claude].map((item, index) => ({
        groupId: String(index), groupName: 'Group ' + index, providerId: item.provider, modelId: item.model,
      })),
    }
    const f = await fixture({ account: { cached: async () => view } })
    const agent = await f.agent('deferred', 'codex')
    const model = { current: () => f.selected.get(agent.id), select: vi.fn((choice: ModelSelection) => {
      f.selected.set(agent.id, choice)
      agent.session.append('model/selection', choice)
    }) }
    Object.assign(agent, { model, inbox: { nextTurn: [], nextStep: [] }, status: 'running' })
    f.selected.set(agent.id, codex)
    agent.session.append('model/selection', codex)
    const panel = await f.host.assistantPanel()
    const select = (choice: typeof claude) => f.host.assistantSelect(agent, choice, panel.choices.find(row => row.model === choice.model)!.id)
    const prompt = (text: string) => createUserMessage({ content: [{ type: 'text', text }] })
    const enqueue = (text: string, target: 'next-step' | 'next-turn', start: number) => {
      const message = prompt(text)
      agent.session.append('agent/inbox/spliced', { target, start, inserted: [message] })
      return message
    }
    const claim = (message: ReturnType<typeof prompt>, target: 'next-step' | 'next-turn') => {
      agent.session.append('agent/inbox/spliced', { target, start: 0, removedCount: 1, inserted: [] })
      f.handlers.get('agent/inbox/claimed')!({ agent, message })
    }
    await select(claude)
    const first = enqueue('queued to Claude', 'next-turn', 0)
    const steer = enqueue('steer Codex', 'next-step', 0)
    claim(steer, 'next-step')
    expect(model.select).not.toHaveBeenCalled()
    await select(codex)
    const second = enqueue('queued to Codex', 'next-turn', 1)
    const restored = () => agent.session.snapshotEvents().reduce(assistantSelection.apply, assistantSelection.init())
    const checkpoint = assistantSelection.stateSchema.parse(JSON.parse(JSON.stringify(restored())))
    expect(checkpoint.queue.map(entry => entry.selection)).toEqual([claude, codex])
    const splice = agent.session.snapshotEvents().at(-1)!
    const before = agent.session.snapshotEvents().slice(0, -1).reduce(assistantSelection.apply, assistantSelection.init())
    expect(assistantSelection.wire.view(assistantSelection.apply(before, splice))).toBe(assistantSelection.wire.view(before))
    expect(assistantSelection.wire.view(checkpoint)).toEqual({ running: true, next: codex })
    claim(first, 'next-turn')
    expect(model.current()).toEqual(claude)
    expect(restored().view.next).toEqual(codex)
    const assemble = f.handlers.get('system-prompt/assemble')!
    const changed = await assemble({}, { agent, modelSelection: model.current() }, async () => ({
      sections: [{ name: 'deployment:persona-prefix', text: 'You are Codex.' }],
    }))
    expect(changed).toMatchObject({ sections: [{ text: expect.stringContaining('You are Claude Code') }] })
    expect(await f.host.permissionView(agent)).toMatchObject({ active: true, source: 'native' })
    const preStep = f.handlers.get('agent/pre-step')!
    await expect(preStep({ agent, messages: [first], modelSelection: codex }, async () => 'ok')).rejects.toMatchObject({ code: 'ASSISTANT_CHANGED' })
    await expect(preStep({ agent, messages: [first], modelSelection: claude }, async () => 'ok')).resolves.toBe('ok')
    agent.session.append('step/start', { turn: 2, step: 1 })
    claim(second, 'next-turn')
    expect(model.current()).toEqual(codex)
    expect(restored().queue).toEqual([])
    // Replaying the Session keeps the two preselected targets distinct from the
    // model choices applied to the loop as each message leaves the queue.
    const replay = agent.session.snapshotEvents().flatMap(event => {
      if (event.type === 'model/selection') return ['step ' + event.data.model]
      if (event.ignorable && String(event.type) === 'plugin:zerowall-assistant/selection') {
        return ['preview ' + assistantSelection.apply(assistantSelection.init(), event).view.next?.model]
      }
      return []
    })
    expect(replay).toMatchInlineSnapshot(`
      [
        "step gpt-test",
        "preview claude-test",
        "preview gpt-test",
        "step claude-test",
        "step gpt-test",
      ]
    `)
    agent.session.append('model/selection', { provider: 'private-anthropic', model: 'custom' })
    expect(restored().view.next).toBeNull()
  })

  it.each([
    ['signedOut', false, 'ASSISTANT_ACCOUNT'],
    ['signedIn', true, 'ASSISTANT_CHANGED'],
  ] as const)('blocks a %s account with stale=%s before reading credentials or falling back', async (status, stale, code) => {
    const route = { provider: 'zerowall-ai-cloud-test', model: 'gpt-5.4' }
    const f = await fixture({ account: { cached: async () => ({
      status, email: 'user@example.test', gatewayBaseUrl: 'https://test.example.test',
      groups: [{ groupId: 'test' }],
      models: [{ providerId: route.provider, modelId: route.model, groupId: 'test', groupName: 'Test', stale }],
    }) } })
    const agent = await f.agent('unavailable', 'codex')
    const next = vi.fn(async function* () { throw new Error('fallback invoked') })
    await f.handlers.get('agent/request')!({ agent }, async () => route)
    const request = markAgentLoopRequest({ ...route, sessionId: agent.id,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] } as GenerateOptions)
    const stream = f.handlers.get('llm/stream')!(request, next) as AsyncIterable<unknown>
    expect(await Array.fromAsync(stream)).toMatchObject([{ type: 'finish', reason: { kind: 'error', failure: { code } } }])
    expect(next).not.toHaveBeenCalled()
    expect(f.managedCredential).not.toHaveBeenCalled()
    expect(f.managedRoute).not.toHaveBeenCalled()
    expect(f.launches).toHaveLength(0)
  })

  it('registers Claude Code as a managed external subagent provider and settles its real CLI result', async () => {
    const f = await fixture(), agent = await f.agent('subagent-parent')
    const provider = f.registeredSubagentProviders.find(item => item.name === 'zerowall-claude')
    expect(provider).toBeDefined()
    expect(provider?.capabilities).toMatchObject({ agentOptions: true, agentPreset: false, depthLimit: false })
    expect(provider?.inheritsParentContext).toBe(false)
    const signal = new AbortController().signal
    const run = await provider!.start!({
      cwd: f.workspaces.get(agent.id)!, parent: agent,
      prompt: [{ type: 'text', text: 'Review the current project changes.' }], signal,
    }) as SubagentRun
    expect(f.launches[0]?.argv).toContain('--input-format')
    await vi.waitFor(() => expect(f.processes[0]!.input()).toContain('Review the current project changes.'))
    const messages = f.processes[0]!.input().trim().split('\n').map(line => JSON.parse(line))
    expect(messages).toContainEqual(expect.objectContaining({ type: 'user', message: expect.objectContaining({ role: 'user', content: expect.arrayContaining([expect.objectContaining({ type: 'text', text: expect.stringContaining('Review the current project changes.') })]) }) }))
    f.processes[0]!.finish([
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Reviewed changes.' } } },
      { type: 'result', is_error: false, result: 'Reviewed changes.' },
    ])
    await expect(run.result).resolves.toMatchObject({ stopReason: 'completed', output: [{ type: 'text', text: 'Reviewed changes.' }] })
    await run.dispose()
  })

  it('shares parent-scoped Skills/MCP with external children, enforces quota, and releases it after cancellation', async () => {
    const f = await fixture(), parent = await f.agent('child-resources')
    await f.host.settingsUpdate({ maxProcesses: 1 })
    const cwd = join(f.workspaces.get(parent.id)!, 'subproject')
    await mkdir(cwd)
    f.snapshot.mockResolvedValue({ complete: true, skills: [{ name: 'child-skill', description: 'Child workflow', invocation: { modelInvocable: true } }] })
    f.getSkill.mockResolvedValue({ name: 'child-skill', description: 'Child workflow', invocation: { modelInvocable: true }, content: 'Use the selected child directory.' })
    f.servers.push({ name: 'ChildTools', serverName: 'child-tools', transport: 'http', enabled: true, url: 'https://tools.example.test/mcp', envRefs: {}, headerRefs: {} })
    const cancel = new AbortController()
    const run = await f.host.startSubagent({ cwd, parent, prompt: [{ type: 'text', text: 'Inspect child project' }], signal: cancel.signal })
    const launch = f.launches[0]!
    expect(launch.cwd).toBe(cwd)
    expect(launch.argv).toContain('--include-partial-messages')
    expect(launch.argv.join(' ')).toContain('zerowall')
    expect(launch.argv).not.toContain('--no-session-persistence')
    expect(f.snapshot).toHaveBeenCalledWith({ cwd, scope: parent })
    const root = optionValue(launch.argv, '--plugin-dir')!
    expect((await fileContents(root)).join('\n')).toContain('Use the selected child directory.')
    expect(await f.host.settingsStatus()).toMatchObject({ running: true })
    await f.start(parent, 'another task')
    expect(f.chatRuns.get(parent.id)?.chunks).toContainEqual(expect.objectContaining({
      reason: expect.objectContaining({ failure: expect.objectContaining({ message: expect.stringContaining('最大并发进程数') }) }),
    }))
    cancel.abort()
    expect(launch.signal.aborted).toBe(true)
    f.processes[0]!.finish([], 143)
    await expect(run.result).resolves.toMatchObject({ stopReason: 'aborted' })
    await run.dispose()
    expect(await fileContents(root)).toEqual([])
    expect(await f.host.settingsStatus()).toMatchObject({ running: false })
    await f.start(parent, 'after cancellation')
    await f.finish(parent, 1)
  })

  it('launches an explicit configured Anthropic child route without changing its OpenAI parent or inheriting the parent effort', async () => {
    const f = await fixture(), parent = await f.agent('cross-route-parent')
    f.selected.set(parent.id, { provider: 'openai-parent', model: 'selected-gpt', reasoningEffort: 'high' })
    const run = await f.host.startSubagent({ cwd: f.workspaces.get(parent.id)!, parent,
      prompt: [{ type: 'text', text: 'Review this project' }], signal: new AbortController().signal,
      agentOptions: { provider: 'custom-anthropic', model: 'configured-claude' },
    })
    const argv = f.launches[0]!.argv
    expect(optionValue(argv, '--model')).toBe('configured-claude')
    expect(optionValue(argv, '--effort')).toBeUndefined()
    expect(f.selected.get(parent.id)).toEqual({ provider: 'openai-parent', model: 'selected-gpt', reasoningEffort: 'high' })
    await vi.waitFor(() => expect(f.processes[0]!.input()).toContain('Review this project'))
    f.processes[0]!.finish([{ type: 'result', is_error: false, result: 'Reviewed' }])
    await expect(run.result).resolves.toMatchObject({ stopReason: 'completed', output: [{ type: 'text', text: 'Reviewed' }] })
    await run.dispose()
    ;(f.services.llm as { listConfigurableProviders: ReturnType<typeof vi.fn> }).listConfigurableProviders.mockReturnValue([{ provider: 'openai-parent', settingsNs: 'provider-settings', settingsPath: ['profile'] }])
    f.profile.api = 'openai-completions'
    await expect(f.host.startSubagent({ cwd: f.workspaces.get(parent.id)!, parent,
      prompt: [{ type: 'text', text: 'Review this project' }], signal: new AbortController().signal,
    })).rejects.toThrow('支持 Anthropic Messages 的手动路由')
    await expect(f.host.startSubagent({ cwd: f.workspaces.get(parent.id)!, parent,
      prompt: [{ type: 'text', text: 'Review' }], signal: new AbortController().signal,
      agentOptions: { maxTokens: 10 },
    })).rejects.toThrow('only provider, model and reasoningEffort')
  })

  it('uses the native sandbox permission mapping and removes settings with no managed runtime behavior', async () => {
    const f = await fixture(), agent = await f.agent('native-permission')
    await f.host.settingsUpdate({ permissionSelector: 'native', permissionMode: 'bypassPermissions' })
    await agent.session.append('sandbox/mode', { mode: 'read-only' })
    await f.start(agent, 'Inspect this project')
    const argv = f.launches[0]!.argv
    expect(optionValue(argv, '--permission-mode')).toBe('plan')
    await f.finish(agent, 0)
    await expect(f.host.settingsGlobalUpdate({ worktreeBranchPrefix: 'new-prefix' })).rejects.toThrow('Unsupported Claude Code global setting')
    await expect(f.host.settingsGlobalUpdate({ idleTimeoutMinutes: '45' })).rejects.toThrow('Unsupported Claude Code global setting')
    const settings = await f.host.settingsGlobalGet()
    expect(settings.settings.find(setting => setting.key === 'worktreeBranchPrefix')).toBeUndefined()
    expect(settings.settings.find(setting => setting.key === 'idleTimeoutMinutes')).toBeUndefined()
  })

  it('streams reasoning and mirrors CLI-owned tools without asking DSH to execute them again', async () => {
    const f = await fixture(), agent = await f.agent('native-tools', 'claude')
    await f.host.settingsUpdate({ renderer: 'native' })
    await f.handlers.get('agent/request')!({ agent }, async () => ({ provider: 'custom-anthropic', model: 'test' }))
    const llm = f.handlers.get('llm/stream') as (options: GenerateOptions, next: () => AsyncIterable<never>) => AsyncIterable<Record<string, unknown>>
    const output: Record<string, unknown>[] = []
    const pending = (async () => { for await (const chunk of llm(markAgentLoopRequest({ provider: 'custom-anthropic', model: 'test', sessionId: agent.id,
      tools: [{ name: 'visible_host_tool', description: 'Host policy owns this tool', parameters: { type: 'object', properties: {} } }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Read the file.' }] }] } as GenerateOptions), async function* () {})) output.push(chunk) })()
    await vi.waitFor(() => expect(f.processes).toHaveLength(1))
    expect(f.launches[0]!.argv).not.toContain('--allowedTools')
    const frame = (event: unknown) => ({ type: 'stream_event', event })
    f.processes[0]!.finish([
      frame({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } }),
      frame({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'I will inspect the requested file.' } }),
      frame({ type: 'content_block_stop', index: 0 }),
      frame({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'read-1', name: 'Read' } }),
      frame({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"file_path":"README.md"}' } }),
      frame({ type: 'content_block_stop', index: 1 }),
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-1', content: 'read result', is_error: false }] } },
      frame({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }),
      frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Read complete.' } }),
      frame({ type: 'content_block_stop', index: 0 }),
      { type: 'result', result: 'Read complete.' },
    ])
    await pending
    expect(output.some(chunk => chunk.type === 'reasoning-delta')).toBe(true)
    expect(output.some(chunk => chunk.type === 'tool-call-delta' || chunk.blockType === 'tool-call')).toBe(false)
    expect(agent.session.append).toHaveBeenCalledWith('tool/call', expect.objectContaining({ callId: 'read-1', name: 'Read', arguments: '{"file_path":"README.md"}' }))
    expect(agent.session.append).toHaveBeenCalledWith('tool/result', expect.objectContaining({ message: expect.objectContaining({ toolCallId: 'read-1', content: [{ type: 'text', text: 'read result' }] }) }), { surfaceOp: 'append' })
  })

  it('publishes plugin-rendered activity live and preserves an ignorable transcript for restart', async () => {
    const f = await fixture(), agent = await f.agent('plugin-stream', 'claude')
    await f.handlers.get('agent/request')!({ agent }, async () => ({ provider: 'custom-anthropic', model: 'test' }))
    const llm = f.handlers.get('llm/stream') as (options: GenerateOptions, next: () => AsyncIterable<never>) => AsyncIterable<unknown>
    const result = (async () => { for await (const _chunk of llm(markAgentLoopRequest({ provider: 'custom-anthropic', model: 'test', sessionId: agent.id, messages: [{ role: 'user', content: [{ type: 'text', text: 'Explain this project.' }] }] } as GenerateOptions), async function* () {})) {} })()
    await vi.waitFor(() => expect(f.processes[0]?.input()).toContain('Explain this project.'))
    const frame = (event: unknown) => ({ type: 'stream_event', event })
    f.processes[0]!.stdout.write(`${JSON.stringify(frame({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }))}\n`)
    f.processes[0]!.stdout.write(`${JSON.stringify(frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Visible progress while Claude is still running and before the final result.' } }))}\n`)
    await vi.waitFor(() => expect(f.host.readTranscript(agent, 1, 1)?.activity[0]?.text).toContain('Visible progress'))
    expect(f.host.readTranscript(agent, 1, 1)?.running).toBe(true)
    f.processes[0]!.finish([frame({ type: 'content_block_stop', index: 0 }), { type: 'result', result: 'done' }])
    await result
    expect(agent.session.snapshotEvents()).toContainEqual(expect.objectContaining({ type: 'plugin:zerowall-claude/turn', data: { turn: 1, step: 1 }, ignorable: true }))
    expect(agent.session.snapshotEvents()).toContainEqual(expect.objectContaining({ type: 'plugin:zerowall-claude/transcript', data: expect.objectContaining({ renderer: 'plugin', running: false, activity: [expect.objectContaining({ answer: true })] }), ignorable: true }))
    ;(f.host as unknown as { sessions: Map<string, unknown> }).sessions.clear()
    expect(f.host.readTranscript(agent, 1, 1)?.activity[0]?.text).toContain('Visible progress')
  })

  it.each(['native', 'plugin'] as const)('persists metrics and preserves request metadata with the %s renderer', async renderer => {
    const f = await fixture(), agent = await f.agent(`metrics-${renderer}`, 'claude')
    Object.defineProperty(agent.session, 'requestContext', { value: () => ({ contextWindow: 100000, outputLimit: 4096 }) })
    await f.host.settingsUpdate({ renderer })
    await f.handlers.get('agent/request')!({ agent }, async () => ({ provider: 'custom-anthropic', model: 'test' }))
    const llm = f.handlers.get('llm/stream') as (options: GenerateOptions, next: () => AsyncIterable<never>) => AsyncIterable<unknown>
    const pending = (async () => { for await (const _chunk of llm(markAgentLoopRequest({ provider: 'custom-anthropic', model: 'test', sessionId: agent.id,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply briefly.' }] }] } as GenerateOptions), async function* () {})) {} })()
    await vi.waitFor(() => expect(f.processes).toHaveLength(1))
    const frame = (event: unknown) => ({ type: 'stream_event', event })
    f.processes[0]!.finish([
      frame({ type: 'message_start', message: { id: 'metrics-message', model: 'test', usage: { input_tokens: 12, output_tokens: 1, cache_read_input_tokens: 20, cache_creation_input_tokens: 0 } } }),
      frame({ type: 'message_delta', usage: { output_tokens: 5 } }), frame({ type: 'message_stop' }),
      { type: 'result', modelUsage: { test: { inputTokens: 12, outputTokens: 5, cacheReadInputTokens: 20, cacheCreationInputTokens: 0, contextWindow: 200000 } } },
    ])
    await pending
    expect(agent.session.append).toHaveBeenCalledWith('request/context', { outputLimit: 4096 })
    expect(agent.session.snapshotEvents()).toContainEqual(expect.objectContaining({ type: 'plugin:zerowall-claude/metrics', data: expect.objectContaining({ finished: true, settled: true,
      models: { test: { inputTokens: 12, outputTokens: 5, cacheReadTokens: 20, cacheWriteTokens: 0 } },
      context: { model: 'test', usedTokens: 37, contextWindow: 200000 } }), ignorable: true }))
  })

  it('keeps the ordinary DSH request path for Standard preset sessions', async () => {
    const f = await fixture(), agent = await f.agent('standard-chat', 'standard')
    const requestHook = f.handlers.get('agent/request') as (payload: { agent: Agent }, next: () => Promise<{ provider: string; model: string }>) => Promise<unknown>
    await requestHook({ agent }, async () => ({ provider: 'custom-anthropic', model: 'standard-model' }))
    const llmHook = f.handlers.get('llm/stream') as (options: GenerateOptions, next: () => AsyncIterable<string>) => AsyncIterable<string>
    const request = markAgentLoopRequest({ provider: 'custom-anthropic', model: 'standard-model', sessionId: agent.id, messages: [] } as GenerateOptions)
    const fallback = async function* () { yield 'standard' }
    const chunks: string[] = []
    for await (const chunk of llmHook(request, fallback)) chunks.push(chunk)
    expect(chunks).toEqual(['standard'])
    expect(f.processes).toHaveLength(0)
    expect(agent.session.append).not.toHaveBeenCalledWith('request/context', expect.anything())
  })

  it('exposes application-level settings management without requiring a conversation Agent', async () => {
    const f = await fixture()
    expect(await f.host.settingsStatus()).toMatchObject({ desktop: true, installed: true, executablePath: f.cli, running: false })
    await f.host.settingsInstall()
    await f.host.settingsRollback()
    await f.host.settingsUninstall()
    expect(f.runtime.installOrUpdate).toHaveBeenCalledOnce()
    expect(f.runtime.rollback).toHaveBeenCalledOnce()
    expect(f.runtime.uninstall).toHaveBeenCalledOnce()
  })

  it('exposes native settings as dynamic descriptors and updates only supported fields', async () => {
    const f = await fixture()
    await mkdir(join(f.configDir, 'output-styles'), { recursive: true })
    await writeFile(join(f.configDir, 'output-styles', 'review.md'), '---\nname: Project Reviewer\n---\nprivate body')
    const initial = await f.host.settingsGlobalGet()
    expect(initial.settings.map(setting => setting.key)).toEqual([
      'outputStyle', 'permissionSelector', 'permissionMode', 'renderer', 'prose', 'maxProcesses', 'contextWindow', 'autoCompactWindow', 'promptCacheTtl', 'subagentPromptCacheTtl',
    ])
    expect(initial.settings[0]).toMatchObject({ kind: 'select', value: 'Default', effect: 'new-session' })
    expect(initial.settings.find(setting => setting.key === 'contextWindow')).toMatchObject({ kind: 'number', value: 'auto', min: 1, max: 10_000_000 })
    expect(initial.settings.find(setting => setting.key === 'autoCompactWindow')).toMatchObject({ kind: 'number', value: 'auto', min: 100_000, max: 1_000_000 })
    expect(initial.settings[0]?.kind === 'select' && initial.settings[0].options).toContainEqual({ value: 'Project Reviewer', label: 'Project Reviewer', source: 'user' })
    expect(JSON.stringify(initial)).not.toContain('private body')
    const updated = await f.host.settingsGlobalUpdate({ outputStyle: 'Project Reviewer', renderer: 'native', maxProcesses: '6' })
    expect(updated.settings.find(setting => setting.key === 'outputStyle')).toMatchObject({ value: 'Project Reviewer' })
    expect(updated.settings.find(setting => setting.key === 'renderer')).toMatchObject({ value: 'native' })
    expect(updated.settings.find(setting => setting.key === 'maxProcesses')).toMatchObject({ value: '6' })
    expect(JSON.parse(await readFile(join(f.configDir, 'settings.json'), 'utf8'))).toMatchObject({ outputStyle: 'Project Reviewer' })
    expect(JSON.parse(await readFile(join(f.configDir, 'plugin-settings.json'), 'utf8'))).toMatchObject({ renderer: 'native', maxProcesses: 6 })
    await expect(f.host.settingsGlobalUpdate({ arbitrary: 'no' })).rejects.toThrow('Unsupported Claude Code global setting')
    await expect(f.host.settingsGlobalUpdate({ outputStyle: 'missing' })).rejects.toThrow('output style is unavailable')
    await expect(f.host.settingsGlobalUpdate({ maxProcesses: '0' })).rejects.toThrow('invalid')
    const custom = await f.host.settingsGlobalUpdate({ contextWindow: '180000', autoCompactWindow: '150000' })
    expect(custom.settings.find(setting => setting.key === 'contextWindow')).toMatchObject({ value: '180000', effective: { effective: 'auto', source: 'unsupported', reason: expect.stringContaining('尚无活动') } })
    expect(custom.settings.find(setting => setting.key === 'autoCompactWindow')).toMatchObject({ value: '150000', effective: { effective: '150000', source: 'explicit' } })
    await expect(f.host.settingsGlobalUpdate({ autoCompactWindow: '99999' })).rejects.toThrow('outside the supported range')
  })

  it('serializes consecutive chat turns through the same per-session SDK owner', async () => {
    const f = await fixture(), agent = await f.agent('chat-queue', 'claude')
    await f.start(agent, 'first chat turn')
    expect(f.processes).toHaveLength(1)
    const second = f.start(agent, 'second chat turn')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(f.processes).toHaveLength(1)
    f.processes[0]!.finish([{ type: 'result', result: 'first complete' }])
    await f.chatHistory.get(agent.id)![0]!.done
    await second
    expect(f.processes).toHaveLength(2)
    expect(f.processes[1]!.input()).toContain('second chat turn')
    f.processes[1]!.finish([{ type: 'result', result: 'second complete' }])
    await f.chatHistory.get(agent.id)![1]!.done
  })

  it('keeps status/read passive and only installs, rolls back or removes on explicit calls', async () => {
    const f = await fixture(), agent = await f.agent('install')
    expect(await f.host.status(agent)).toEqual({ desktop: true, installed: true, version: CLAUDE_CODE_VERSION, executablePath: f.cli, rollbackAvailable: true, running: false, readiness: 'ready' })
    expect(f.host.read(agent)).toBeNull()
    expect(f.runtime.installOrUpdate).not.toHaveBeenCalled()
    expect(f.runtime.rollback).not.toHaveBeenCalled()
    expect(f.runtime.uninstall).not.toHaveBeenCalled()
    await f.host.install(agent)
    await f.host.rollback(agent)
    await f.host.uninstall(agent)
    expect(f.runtime.installOrUpdate).toHaveBeenCalledTimes(1)
    expect(f.runtime.rollback).toHaveBeenCalledTimes(1)
    expect(f.runtime.uninstall).toHaveBeenCalledTimes(1)
    expect(f.launches).toHaveLength(0)
  })

  it('hides CLI management and rejects runs outside Desktop without invoking the manager', async () => {
    const f = await fixture(), agent = await f.agent('web')
    vi.stubEnv('ZEROWALL_DESKTOP_RUNTIME_ROOT', '')
    expect(await f.host.status(agent)).toEqual({ desktop: false, installed: false, readiness: 'unsupported', rollbackAvailable: false, running: false })
    await f.start(agent, 'work')
    expect(f.chatRuns.get(agent.id)?.chunks).toContainEqual(expect.objectContaining({
      reason: expect.objectContaining({ failure: expect.objectContaining({ message: 'Claude Code 安装与运行仅适用于 ZeroWall Desktop。' }) }),
    }))
    await expect(f.host.install(agent)).rejects.toThrow('仅适用于 ZeroWall Desktop')
    expect(f.runtime.getExecutablePath).not.toHaveBeenCalled()
    expect(f.runtime.installOrUpdate).not.toHaveBeenCalled()
  })

  it('defers a managed CLI model change on the same cloud provider without touching the active Claude turn', async () => {
    const provider = 'zerowall-ai-cloud-10-messages'
    const current = { provider, model: 'claude-test' }
    const target = { provider, model: 'anthropic/claude-test-next' }
    const other = { provider: 'zerowall-ai-cloud-11-messages', model: 'claude-another-group' }
    const f = await fixture({ account: { cached: async () => ({
      status: 'signedIn', email: 'test@example.test', gatewayBaseUrl: 'https://gateway.example.test',
      groups: [{ groupId: '10' }, { groupId: '11' }],
      models: [current, target, other].map(row => ({
        providerId: row.provider, modelId: row.model, groupId: row.provider === provider ? '10' : '11', groupName: 'Test',
      })),
    }) } })
    const agent = await f.agent('managed-cli-selection', 'claude')
    f.selected.set(agent.id, current)
    const select = vi.fn((choice: ModelSelection) => f.selected.set(agent.id, choice))
    Object.assign(agent, { status: 'running', model: { current: () => f.selected.get(agent.id), select } })
    f.managedRoute.mockResolvedValue({ api: 'anthropic-messages', baseUrl: 'https://gateway.example.test/v1' })
    expect(await f.start(agent, 'first task')).toMatchObject({ ...current, running: true })
    const change = vi.spyOn(f.host, 'assistantSelect')
    await expect(f.host.cliSetModel(agent, other.model)).rejects.toMatchObject({ code: 'ASSISTANT_CHANGED' })
    expect(change).not.toHaveBeenCalled()
    const choice = (await f.host.assistantPanel()).choices.find(row => row.model === target.model)!
    await expect(f.host.cliSetModel(agent, target.model)).resolves.toMatchObject({ active: true, model: current.model })
    expect(change).toHaveBeenCalledWith(agent, target, choice.id)
    expect(select).not.toHaveBeenCalled()
    expect(f.host.read(agent)).toMatchObject({ ...current, running: true })
    expect(f.launches).toHaveLength(1)
    expect(f.launches[0]?.signal.aborted).toBe(false)
    expect(agent.session.snapshotEvents().reduce(assistantSelection.apply, assistantSelection.init()).view.next).toEqual(target)
    await f.finish(agent, 0)
    const message = createUserMessage({ content: [{ type: 'text', text: 'second task' }] })
    agent.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
    agent.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    f.handlers.get('agent/inbox/claimed')!({ agent, message })
    expect(select).toHaveBeenCalledWith(target)
    expect(await f.start(agent, 'second task')).toMatchObject({ ...target, running: true })
    expect(f.launches[1]!.env.ANTHROPIC_MODEL).toBe(target.model)
    await f.finish(agent, 1)
  })

  it('uses the selected Claude model and cloud group credential from the first turn without any setup', async () => {
    const model = 'claude-test'
    const provider = 'zerowall-ai-cloud-10-messages'
    const followUp = 'anthropic/claude-test-next'
    const f = await fixture({ account: { cached: async () => ({
      status: 'signedIn', email: 'test@example.test', gatewayBaseUrl: 'https://gateway.example.test',
      groups: [{ groupId: '10' }], models: [model, followUp].map(modelId => ({ providerId: provider, modelId, groupId: '10', groupName: 'Test' })),
    }) } }), agent = await f.agent('switch')
    f.managedRoute.mockResolvedValueOnce({ api: 'anthropic-messages', baseUrl: 'https://gateway.example.test/v1' })
    f.selected.set(agent.id, { provider, model, reasoningEffort: 'off' })
    const first = await f.start(agent, 'first task')
    expect(first).toMatchObject({ provider, model, running: true })
    expect(optionValue(f.launches[0]!.argv, '--thinking')).toBe('disabled')
    expect(optionValue(f.launches[0]!.argv, '--effort')).toBeUndefined()
    expect(f.launches[0]?.env).toMatchObject({
      ANTHROPIC_MODEL: model, ANTHROPIC_API_KEY: 'host-only-key-for-claude-test-1234567890',
      ANTHROPIC_BASE_URL: 'https://gateway.example.test',
    })
    await f.finish(agent, 0, 0, [{ type: 'result', result: 'DeepSeek reply' }])
    expect(agent.session.snapshotEvents()).toContainEqual(expect.objectContaining({
      type: 'plugin:zerowall-claude/transcript',
      data: expect.objectContaining({
        running: false, activity: [expect.objectContaining({ kind: 'text', text: 'DeepSeek reply', answer: true })],
      }),
    }))
    f.managedCredential.mockRejectedValueOnce(new Error('stale credential broker'))
    f.managedRoute.mockImplementationOnce(async (_provider, model) => ({
      api: 'anthropic-messages', baseUrl: 'https://gateway.example.test/v1', apiKey: 'current-route-key-for-' + model,
    }))
    f.selected.set(agent.id, { provider, model: followUp, reasoningEffort: 'xhigh' })
    await f.start(agent, 'second task')
    expect(f.launches[1]?.env).toMatchObject({
      ANTHROPIC_MODEL: followUp, ANTHROPIC_API_KEY: 'current-route-key-for-' + followUp,
      ANTHROPIC_BASE_URL: 'https://gateway.example.test',
    })
    expect(f.managedRoute.mock.calls).toEqual([
      [provider, model], [provider, followUp],
    ])
    expect(f.managedCredential).toHaveBeenCalledOnce()
    expect(optionValue(f.launches[1]!.argv, '--effort')).toBe('xhigh')
    expect(JSON.stringify(f.host.read(agent))).not.toContain('host-only-key')
    await f.finish(agent, 1)
  })

  it('launches the exact managed native binary and retains that turn path after the installed runtime changes', async () => {
    const f = await fixture(), agent = await f.agent('native-path')
    const native = join(directory, 'private-runtime', 'versions', 'native', 'bin', 'claude.exe')
    f.runtime.getExecutablePath.mockResolvedValue(native)
    vi.stubEnv('PATH', join(directory, 'user-claude-bin'))
    f.selected.set(agent.id, { provider: 'custom-anthropic', model: 'chosen-model', reasoningEffort: 'max' })
    const turn = await f.start(agent, 'preserve my route')
    expect(turn.executablePath).toBe(native)
    expect(f.launches[0]?.argv[0]).toBe(native)
    expect(f.launches[0]?.argv).not.toContain(process.execPath)
    expect(f.launches[0]?.env.ANTHROPIC_MODEL).toBe('chosen-model')
    expect(f.launches[0]?.argv.join(' ')).toContain('--session-id=')
    expect(f.processes[0]?.input()).toContain('preserve my route')
    f.runtime.getExecutablePath.mockResolvedValue(join(directory, 'different-runtime', 'claude.exe'))
    f.runtime.inspect.mockResolvedValue({ installed: true, version: CLAUDE_CODE_VERSION, executablePath: 'changed-runtime', previousVersion: '2.1.309' })
    expect((await f.host.status(agent)).executablePath).toBe('changed-runtime')
    expect(f.host.read(agent)?.executablePath).toBe(native)
    expect(JSON.stringify(f.host.read(agent))).not.toContain('host-only-route-secret')
  })

  it('restores the logged model without forwarding adapter-default effort and applies an explicit effort next turn', async () => {
    const f = await fixture(), agent = await f.agent('effort-ownership')
    f.selected.delete(agent.id)
    f.loggedHeaders.set(agent.id, {
      config: { provider: 'custom-anthropic', model: 'logged-claude', reasoningEffort: 'minimal' },
      adapterDefaults: { reasoningEffort: true },
    })
    await f.start(agent, 'use the conversation route')
    expect(f.launches[0]?.env.ANTHROPIC_MODEL).toBe('logged-claude')
    expect(f.launches[0]?.argv.join(' ')).not.toContain('--effort')
    await f.finish(agent, 0)
    f.selected.set(agent.id, { provider: 'custom-anthropic', model: 'selected-claude', reasoningEffort: 'max' })
    await f.start(agent, 'use the explicit user choice')
    const next = f.launches[1]!.argv
    expect(f.launches[1]?.env.ANTHROPIC_MODEL).toBe('selected-claude')
    expect(next.join(' ')).toContain('--effort')
    expect(f.loggedHeaders.get(agent.id)?.config.reasoningEffort).toBe('minimal')
  })

  it('rejects an explicitly logged unsupported effort before resolving credentials or spawning', async () => {
    const f = await fixture(), agent = await f.agent('unsupported-logged-effort')
    f.selected.delete(agent.id)
    f.loggedHeaders.set(agent.id, {
      config: { provider: 'custom-anthropic', model: 'logged-claude', reasoningEffort: 'minimal' },
    })
    await f.start(agent, 'keep my explicit selection')
    await f.chatRuns.get(agent.id)?.done
    expect(f.chatRuns.get(agent.id)?.chunks).toContainEqual(expect.objectContaining({
      reason: expect.objectContaining({ failure: expect.objectContaining({ message: expect.stringContaining('推理强度不受此 Claude Code 版本支持') }) }),
    }))
    expect(f.credentials).not.toHaveBeenCalled()
    expect(f.launches).toHaveLength(0)
    expect(f.host.read(agent)).toBeNull()
  })

  it('isolates workspaces, projections and history between simultaneously running sessions', async () => {
    const f = await fixture(), a = await f.agent('project-a'), b = await f.agent('project-b')
    await f.start(a, 'private project A request')
    f.processes[0]!.stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } })}\n`)
    f.processes[0]!.stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'private project A result' } } })}\n`)
    await f.finish(a, 0)
    await f.start(a, 'continue A')
    await f.start(b, 'project B only')
    expect(f.launches[1]?.cwd).toBe(f.workspaces.get(a.id))
    expect(f.launches[2]?.cwd).toBe(f.workspaces.get(b.id))
    expect(f.processes[1]?.input()).toContain('continue A')
    expect(f.processes[1]?.input()).not.toContain('project B only')
    expect(f.processes[2]?.input()).toContain('project B only')
    const projection = (launch: Launch) => optionValue(launch.argv, '--plugin-dir')!
    expect(projection(f.launches[1]!)).not.toBe(projection(f.launches[2]!))
    expect(projection(f.launches[1]!)).toContain(f.configDir)
    expect(f.snapshot).toHaveBeenCalledWith({ cwd: f.workspaces.get(a.id), scope: a })
    expect(f.snapshot).toHaveBeenCalledWith({ cwd: f.workspaces.get(b.id), scope: b })
    const view = f.host.read(a)!
    view.skipped.push('client mutation')
    view.output = 'client mutation'
    expect(f.host.read(a)?.skipped).not.toContain('client mutation')
    expect(f.host.read(b)?.model).toBe('model-project-b')
    const projectEntries = await readdir(f.workspaces.get(a.id)!)
    expect(projectEntries).toEqual([])
  })

  it('keeps MCP credentials with the Host and redacts API and configured-environment secrets', async () => {
    const f = await fixture(), agent = await f.agent('secrets')
    const apiKey = 'host-only-route-secret-1234567890', mcpKey = 'host-only-configured-env-secret-1234567890'
    broker.get.mockResolvedValue(mcpKey)
    f.servers.push({ name: 'tools', serverName: 'tools', transport: 'stdio', enabled: true,
      command: 'node', args: ['server.mjs'], cwd: '', envRefs: { API_TOKEN: 'MCP_TOKEN' }, headerRefs: {} })
    const sentinel = join(directory, 'existing-user-claude-config.json')
    await writeFile(sentinel, 'user configuration remains unchanged')
    await f.start(agent, 'inspect project')
    expect(f.launches[0]?.env.ANTHROPIC_API_KEY).toBe(apiKey)
    expect(Object.values(f.launches[0]!.env)).toContain(mcpKey)
    expect(optionValue(f.launches[0]!.argv, '--permission-mode')).toBe('acceptEdits')
    expect(f.launches[0]?.argv.join(' ')).toContain('--session-id=')
    expect(f.processes[0]?.input()).toContain('inspect project')
    const config = (await fileContents(f.configDir)).join('\n')
    expect(config).not.toContain('${ZW_CLAUDE_MCP_')
    for (const secret of [apiKey, mcpKey]) {
      expect(config).not.toContain(secret)
      expect(JSON.stringify(f.launches[0]?.argv)).not.toContain(secret)
    }
    f.processes[0]!.stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } })}\n`)
    f.processes[0]!.stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `api=${apiKey.slice(0, 12)}` } } })}\n`)
    expect(f.host.read(agent)?.output).not.toContain(apiKey.slice(0, 12))
    await f.finish(agent, 0, 0, [
      { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `${apiKey.slice(12)};mcp=${mcpKey};done` } } },
      { type: 'stream_event', event: { type: 'content_block_stop', index: 0 } }, { type: 'result', result: 'done' },
    ])
    expect(f.host.read(agent)?.output).toBe('api=[REDACTED];mcp=[REDACTED];done')
    expect(JSON.stringify(await f.host.status(agent))).not.toContain(apiKey)
    await f.start(agent, 'next request')
    const history = f.processes[1]!.input()
    expect(history).toContain('next request')
    expect(history).not.toContain(apiKey)
    expect(history).not.toContain(mcpKey)
    expect(await readFile(sentinel, 'utf8')).toBe('user configuration remains unchanged')
    expect(broker.get).not.toHaveBeenCalledWith('zerowall.environment.var.mcp_token')
    expect((f.services.settings as { describe: ReturnType<typeof vi.fn> }).describe).toHaveBeenCalledWith({ redactSecrets: true })
  })

  it('routes enabled external MCP servers through the Host bridge', async () => {
    const f = await fixture(), agent = await f.agent('many-mcp')
    for (const serverName of ['first', 'second']) {
      f.servers.push({ name: serverName, serverName, transport: 'stdio', enabled: true,
        command: 'node', args: ['server.mjs'], cwd: '', envRefs: {}, headerRefs: {} })
    }
    await f.start(agent, '--model is user text')
    const argv = f.launches[0]!.argv
    expect(argv.join(' ')).toContain('zerowall')
    expect(f.processes[0]?.input()).toContain('--model is user text')
  })

  it('keeps MCP directories with the Host without adding direct connections to the Skills plugin', async () => {
    const f = await fixture(), agent = await f.agent('mcp-working-directory')
    const cwd = f.workspaces.get(agent.id)!
    for (const [serverName, workingDirectory] of [['same', cwd], ['inherited', ''], ['different', join(cwd, 'other')], ['relative', '.']] as const) {
      f.servers.push({ name: serverName, serverName, transport: 'stdio', enabled: true,
        command: 'node', args: ['server.mjs'], cwd: workingDirectory, envRefs: {}, headerRefs: {} })
    }
    const turn = await f.start(agent, 'inspect project')
    expect(turn?.resources?.filter(resource => resource.kind === 'mcp').map(resource => resource.name)).toEqual(['same', 'inherited', 'different', 'relative'])
    expect(turn?.resources?.filter(resource => resource.kind === 'mcp' && resource.state === 'unavailable').map(resource => resource.name)).toEqual(['same', 'inherited', 'different', 'relative'])
    expect(turn?.skipped).toEqual([])
    const launch = f.launches[0]!
    expect(launch.cwd).toBe(cwd)
    expect(launch.argv.join(' ')).toContain('zerowall')
    const projectionRoot = optionValue(launch.argv, '--plugin-dir')!
    await expect(readFile(join(projectionRoot, '.mcp.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(launch.argv).toContain('--strict-mcp-config')
    const initialization = f.processes[0]!.input().trim().split('\n')
      .map(line => JSON.parse(line) as { request?: { subtype?: string; sdkMcpServers?: string[] } })
      .find(message => message.request?.subtype === 'initialize')
    expect(initialization?.request?.sdkMcpServers).toEqual(['zerowall'])
    expect(f.servers.map(server => server.cwd)).toEqual([cwd, '', join(cwd, 'other'), '.'])
    await f.finish(agent, 0)
    await vi.waitFor(async () => expect(await fileContents(join(f.configDir, 'sessions'))).toEqual([]))
  })

  it('rejects incompatible protocols, missing installs and relative workspaces before spawning', async () => {
    const f = await fixture(), agent = await f.agent('invalid')
    f.profile.api = 'openai-completions'
    await f.start(agent, 'work')
    await f.chatRuns.get(agent.id)?.done
    expect(f.chatRuns.get(agent.id)?.chunks).toContainEqual(expect.objectContaining({
      reason: expect.objectContaining({ failure: expect.objectContaining({ message: expect.stringContaining('Anthropic Messages') }) }),
    }))
    f.profile.api = 'anthropic-messages'
    f.runtime.getExecutablePath.mockResolvedValueOnce(undefined)
    await f.start(agent, 'work')
    await f.chatRuns.get(agent.id)?.done
    expect(f.chatRuns.get(agent.id)?.chunks).toContainEqual(expect.objectContaining({
      reason: expect.objectContaining({ failure: expect.objectContaining({ message: '请先安装 Claude Code。' }) }),
    }))
    f.workspaces.set(agent.id, 'relative-workspace')
    await f.start(agent, 'work')
    await f.chatRuns.get(agent.id)?.done
    expect(f.chatRuns.get(agent.id)?.chunks).toContainEqual(expect.objectContaining({
      reason: expect.objectContaining({ failure: expect.objectContaining({ message: '当前会话没有有效的项目目录。' }) }),
    }))
    expect(f.launches).toHaveLength(0)
    expect(f.runtime.installOrUpdate).not.toHaveBeenCalled()
    expect(f.host.read(agent)).toBeNull()
  })

  it('rejects install mutation during chat preparation and releases the install lock after failure', async () => {
    const f = await fixture(), agent = await f.agent('locks')
    const preparation = deferred<string | undefined>()
    f.runtime.getExecutablePath.mockReturnValueOnce(preparation.promise)
    const pending = f.start(agent, 'first')
    const second = f.start(agent, 'second')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(f.processes).toHaveLength(0)
    await expect(f.host.install(agent)).rejects.toThrow('请先停止')
    preparation.resolve(f.cli)
    await pending
    await second
    expect(f.processes).toHaveLength(1)
    f.processes[0]!.finish([{ type: 'result', result: 'first complete' }])
    await f.chatHistory.get(agent.id)![0]!.done
    await vi.waitFor(() => expect(f.processes).toHaveLength(2))
    f.processes[1]!.finish([{ type: 'result', result: 'second complete' }])
    await f.chatHistory.get(agent.id)![1]!.done
    const installation = deferred<undefined>()
    f.runtime.installOrUpdate.mockReturnValueOnce(installation.promise)
    const installing = f.host.install(agent)
    await f.start(agent, 'during install')
    expect(f.chatRuns.get(agent.id)?.chunks).toContainEqual(expect.objectContaining({ reason: expect.objectContaining({ failure: expect.objectContaining({ message: expect.stringContaining('正在运行') }) }) }))
    await expect(f.host.uninstall(agent)).rejects.toThrow('请先停止')
    installation.reject(new Error('untrusted installer credentials must stay private'))
    await expect(installing).rejects.toThrow('安装管理未完成')
    await expect(f.host.install(agent)).resolves.toMatchObject({ installed: true })
  })

  it('stops only the owning session and clears history only after completion', async () => {
    const f = await fixture(), a = await f.agent('stop-a'), b = await f.agent('stop-b')
    await f.start(a, 'A work')
    await f.start(b, 'B work')
    expect(await f.host.status(a)).toMatchObject({ running: true })
    expect(() => f.host.clear(a)).toThrow('请先停止')
    await f.host.stop(a)
    expect(f.launches[0]?.signal.aborted).toBe(true)
    expect(f.processes[0]?.terminate).toHaveBeenCalled()
    expect(f.processes[1]?.terminate).not.toHaveBeenCalled()
    expect(f.host.read(b)?.running).toBe(true)
    await vi.waitFor(() => expect(f.host.read(a)?.running).toBe(false))
    f.host.clear(a)
    expect(f.host.read(a)).toBeNull()
    await f.start(a, 'fresh A request')
    expect(f.processes[2]?.input()).toContain('fresh A request')
  })

  it('reports preparation as running and can stop it before any process or projection exists', async () => {
    const f = await fixture(), a = await f.agent('prepare-a'), b = await f.agent('prepare-b')
    const preparation = deferred<string | undefined>()
    f.runtime.getExecutablePath.mockReturnValueOnce(preparation.promise)
    const pending = await f.begin(a, 'preparing task')
    expect(await f.host.status(a)).toMatchObject({ running: true })
    expect(await f.host.status(b)).toMatchObject({ running: false })
    expect(() => f.host.clear(a)).toThrow('请先停止')
    await f.host.stop(a)
    preparation.resolve(f.cli)
    await pending.done
    expect(pending.chunks).toContainEqual(expect.objectContaining({ reason: expect.objectContaining({ kind: 'aborted' }) }))
    expect(f.launches).toHaveLength(0)
    expect(await fileContents(f.configDir)).toEqual([])
    expect(await f.host.status(a)).toMatchObject({ running: false })
    await expect(f.start(a, 'retry after cancellation')).resolves.toMatchObject({ running: true })
  })

  it('removes projection files after a preparation error or subprocess launch failure', async () => {
    const f = await fixture(), agent = await f.agent('cleanup')
    f.runtime.getCliEnvironment.mockImplementationOnce(() => { throw new Error('private environment error') })
    await f.start(agent, 'prepare failure')
    expect(f.chatRuns.get(agent.id)?.chunks).toContainEqual(expect.objectContaining({
      reason: expect.objectContaining({ failure: expect.objectContaining({ message: expect.stringContaining('无法准备当前会话') }) }),
    }))
    expect(await fileContents(f.configDir)).toEqual([])
    expect(await f.host.status(agent)).toMatchObject({ running: false })
    const subprocess = f.services.subprocess as { spawn: ReturnType<typeof vi.fn> }
    subprocess.spawn.mockImplementationOnce(() => { throw new Error('private subprocess error') })
    await f.start(agent, 'launch failure')
    expect(await fileContents(join(f.configDir, 'sessions'))).toEqual([])
    const bindings = await readdir(join(f.configDir, 'bindings'))
    expect(bindings).toHaveLength(1)
    const binding = JSON.parse(await readFile(join(f.configDir, 'bindings', bindings[0]!), 'utf8')) as { state: string; pending?: unknown }
    expect(binding.state).toBe('failed')
    expect(binding.pending).toBeUndefined()
    expect(JSON.stringify(f.host.read(agent))).not.toContain('private subprocess')
    expect(f.chatRuns.get(agent.id)?.chunks).toContainEqual(expect.objectContaining({ type: 'finish', reason: expect.objectContaining({ kind: 'error' }) }))
    await f.start(agent, 'retry after launch failure')
    expect(f.processes).toHaveLength(1)
  })

  it('cancels a pending subprocess launch and removes its session projection', async () => {
    const f = await fixture(), agent = await f.agent('pending-launch')
    await f.start(agent, 'cancel while the SDK is waiting for a response')
    const run = f.chatRuns.get(agent.id)!
    expect(await f.host.status(agent)).toMatchObject({ running: true })
    expect((await fileContents(f.configDir)).length).toBeGreaterThan(0)
    await f.host.stop(agent)
    await run.done
    expect(f.launches[0]?.signal.aborted).toBe(true)
    expect(f.processes[0]?.terminate).toHaveBeenCalled()
    expect(await fileContents(join(f.configDir, 'sessions'))).toEqual([])
    expect(await f.host.status(agent)).toMatchObject({ running: false })
  })
})
