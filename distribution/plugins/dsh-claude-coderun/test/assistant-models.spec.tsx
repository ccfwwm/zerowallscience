// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { assistantDefaults } from '../src/client/assistant-defaults.js'
import { registerAssistantModels } from '../src/client/assistant-models.js'
import { zh } from '../src/client/locales.js'
import type { AssistantEngine, AssistantPanel, AssistantTarget } from '../src/shared/types.js'

afterEach(() => { vi.restoreAllMocks() })

type Selection = { provider: string; model: string; reasoningEffort?: string }
type BeforeSend = (signal: AbortSignal) => Promise<string | undefined>
type Filter = (preset: string, session: object) => ((provider: string, model: string) => boolean) | undefined
const claude = { provider: 'zerowall-ai-cloud-3-messages', model: 'anthropic/claude-opus' }
const codex = { provider: 'zerowall-ai-cloud-1-responses', model: 'openai/gpt-test' }
const manual = { provider: 'private-anthropic', model: 'alias' }
const other = { ...codex, provider: 'zerowall-ai-cloud-2-responses' }
const t = (key: keyof typeof zh, args?: Record<string, string>) =>
  zh[key].replace(/\{(\w+)\}/gu, (match, name: string) => args?.[name] ?? match)

function fixture(preset: string, next: Selection | null = null) {
  const used: Partial<Record<AssistantEngine, AssistantTarget>> = {}
  const state = { preset, next, blank: true, preview: null as Selection | null, running: false, used }
  const observable = (getSnapshot: () => unknown) => ({ getSnapshot, subscribe: () => () => {} })
  const session = {
    sessionId: 'chat', getSnapshot: () => state,
    projections: { faceOf: (key: string) => observable(() => {
      if (key === 'agentPreset') return state.preset
      if (key === 'zerowallAssistant') return { next: state.preview, running: state.running, used }
      return { next: state.next }
    }) },
  }
  const panel: AssistantPanel = {
    desktop: true, connected: true, outdatedAccount: false, collaboration: true,
    codexInstalled: false, codexTarget: '0.180.0', rollbackAvailable: false,
    choices: [
      { ...codex, id: 'a', routeId: 'alpha', group: 'Lab', engine: 'codex', multiplier: 0.25 },
      { ...codex, id: 'b', routeId: 'alpha', model: 'gpt-next', group: 'Lab', engine: 'codex', multiplier: 0.25 },
      { ...other, id: 'c', routeId: 'beta', group: 'Trial', engine: 'codex', multiplier: 2 },
      { ...claude, id: 'd', routeId: 'messages', group: 'Science', engine: 'claude' },
    ],
  }
  const defaults = assistantDefaults()
  const actions = {
    initial: defaults.initial,
    select: vi.fn(async (_session: object, selection: Selection, _id: string) => {
      if (state.running) state.preview = selection
      else state.next = selection
      return { ok: true as const, value: undefined }
    }),
    load: vi.fn(async () => panel),
  }
  const select = vi.fn(async (selection: Selection) => {
    state.next = { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) }
    return { ok: true as const, value: undefined }
  })
  const effort = { efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' }
  const catalog = {
    store: observable(() => ({ status: 'ready', value: {
      groups: [codex, other, claude, manual].map(({ provider, model }) => ({
        id: provider, models: [{ id: model, ...(provider === other.provider ? { reasoning: effort } : {}) }, ...provider === codex.provider ? [{ id: 'gpt-next' }] : []],
      })),
      default: { ...codex, reasoningEffort: 'xhigh' },
    } })),
    load: vi.fn(async () => undefined),
    reasoningFor: (selection: Selection) => selection.provider === other.provider ? effort : undefined,
  }
  let switcher!: (session: object) => {
    current: { getSnapshot(): string | undefined }
    select(id: string): Promise<string | undefined>
  }
  let filter!: Filter
  let check!: (session: object) => BeforeSend | undefined
  const ctx = {
    on: (event: string, listener: never) => {
      if (event === 'conversation/preset-switch') switcher = listener
      if (event === 'conversation/model-filter') filter = listener
      if (event === 'conversation/model-control') check = listener
    },
    locale: { bind: () => t },
    modelDirectories: { directoryFor: () => directory },
  }
  registerAssistantModels(ctx as never, actions)
  const directory = new ModelDirectory(select as never, session.sessionId as never, () => undefined, catalog as never,
    session.projections.faceOf('modelSelection'), () => state.blank, undefined, {
      preset: session.projections.faceOf('agentPreset'), filter: value => filter(String(value), session), unavailable: () => 'unavailable',
    })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  const send = (signal = new AbortController().signal) => check(session)?.(signal)
  return { defaults, state, actions, select, directory, panel, confirm, send, modes: switcher(session) }
}

describe('cloud assistant selection with the native DSH model directory', () => {
  it('uses the displayed preferred model and supported reasoning for the first prompt without replacing a later selection', async () => {
    const f = fixture('codex')
    const initial = { ...f.panel, chatDefaults: { codex: 'c' }, codexSettings: { effort: 'high' as const } }
    await f.defaults.publish(Promise.resolve(initial))
    const expected = { ...other, reasoningEffort: 'high' }
    expect(f.directory.store.getSnapshot().current).toEqual(expected)
    await expect(f.send()).resolves.toBeUndefined()
    expect(f.actions.select).toHaveBeenCalledWith(expect.anything(), expected, 'c')
    await f.directory.select(codex)
    await f.defaults.publish(Promise.resolve({ ...initial, chatDefaults: { codex: 'b' } }))
    expect(f.directory.store.getSnapshot().current).toEqual(codex)
    expect(f.confirm).not.toHaveBeenCalled()
  })

  it('discards responses from the previous account and ignores unsupported reasoning defaults', async () => {
    const f = fixture('codex')
    const stale = f.defaults.publish(Promise.resolve({ ...f.panel, chatDefaults: { codex: 'b' } }))
    f.defaults.clear()
    await stale
    expect(f.directory.store.getSnapshot().current).toEqual({ ...codex, reasoningEffort: 'xhigh' })
    await f.defaults.publish(Promise.resolve({ ...f.panel, chatDefaults: { codex: 'c' }, codexSettings: { effort: 'xhigh' } }))
    expect(f.directory.store.getSnapshot().current).toEqual(other)
  })

  it.each([['codex', 'a', { ...codex, reasoningEffort: 'xhigh' }], ['claude', 'd', claude]] as const)(
    'sends the first %s prompt using the visible cloud model with no local setup or dialog', async (engine, id, selection) => {
      const f = fixture(engine)
      expect(f.directory.store.getSnapshot().current).toEqual(selection)
      await expect(f.send()).resolves.toBeUndefined()
      expect(f.actions.select).toHaveBeenCalledWith(expect.anything(), selection, id)
      await expect(f.send()).resolves.toBeUndefined()
      expect(f.confirm).not.toHaveBeenCalled()
      expect(f.actions.select).toHaveBeenCalledOnce()
    })

  it('keeps the draft and selection if the cloud group disappears despite a matching model in another group', async () => {
    const f = fixture('codex', codex)
    f.state.blank = false
    f.panel.choices = f.panel.choices.filter(row => row.id !== 'c')
    await expect(f.directory.select(other)).rejects.toThrow(zh.assistantMissing)
    expect(f.directory.store.getSnapshot()).toMatchObject({ current: codex, pending: null, error: zh.assistantMissing })
    f.state.next = other
    await expect(f.send()).resolves.toBe(zh.assistantMissing)
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.actions.select).not.toHaveBeenCalled()
    expect(f.select).not.toHaveBeenCalled()
  })

  it.each(['codex', 'claude'])('switches cloud groups and both engines in a %s chat without changing the starting preset', async preset => {
    const f = fixture(preset, preset === 'claude' ? claude : { ...codex, model: 'gpt-next', reasoningEffort: 'high' })
    f.state.blank = false
    await f.directory.load()
    for (const [selection, id] of [[other, 'c'], [claude, 'd'], [codex, 'a']] as const) {
      await expect(f.directory.select(selection)).resolves.toMatchObject({ ok: true })
      expect(f.actions.select).toHaveBeenLastCalledWith(expect.anything(), selection, id)
      expect(f.directory.store.getSnapshot().current).toEqual(selection)
      await expect(f.send()).resolves.toBeUndefined()
      expect(f.state.preset).toBe(preset)
    }
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.select).not.toHaveBeenCalled()
  })

  it('reports offline and outdated account snapshots before trying to select or send', async () => {
    const f = fixture('codex', codex)
    f.panel.connected = false
    await expect(f.directory.select(other)).rejects.toThrow(zh.assistantConnect)
    await expect(f.send()).resolves.toBe(zh.assistantConnect)
    f.panel.outdatedAccount = true
    await expect(f.directory.select(other)).rejects.toThrow(zh.assistantOld)
    await expect(f.send()).resolves.toBe(zh.assistantOld)
    expect(f.actions.select).not.toHaveBeenCalled()
    expect(f.confirm).not.toHaveBeenCalled()
  })

  it.each([['high', 'high'], ['xhigh', 'low']] as const)('switches through the mode menu with the chat default and compatible effort for %s', async (preferred, effective) => {
    const f = fixture('claude', claude)
    f.state.blank = false
    f.panel.chatDefaults = { codex: 'c' }
    f.panel.codexSettings = { effort: preferred }
    expect(f.modes.current.getSnapshot()).toBe('claude')
    await expect(f.modes.select('codex')).resolves.toBeUndefined()
    expect(f.actions.select).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'chat' }), { ...other, reasoningEffort: effective }, 'c')
    expect(f.modes.current.getSnapshot()).toBe('codex')
    await expect(f.modes.select('claude')).resolves.toBeUndefined()
    expect(f.actions.select).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'chat' }), claude, 'd')
    expect(f.state.preset).toBe('claude')
    expect(f.select).not.toHaveBeenCalled()
    expect(f.confirm).not.toHaveBeenCalled()
  })

  it('returns to the last route used by each engine in this chat before applying new-chat defaults', async () => {
    const previous = { ...other, reasoningEffort: 'high' }
    const f = fixture('codex', previous)
    f.state.blank = false
    f.state.used.codex = previous
    f.state.used.claude = claude
    f.panel.chatDefaults = { codex: 'a', claude: 'removed' }
    f.panel.codexSettings = { effort: 'low' }
    await expect(f.modes.select('claude')).resolves.toBeUndefined()
    expect(f.actions.select).toHaveBeenLastCalledWith(expect.anything(), claude, 'd')
    await expect(f.modes.select('codex')).resolves.toBeUndefined()
    expect(f.actions.select).toHaveBeenLastCalledWith(expect.anything(), previous, 'c')
    expect(f.directory.store.getSnapshot().current).toEqual(previous)
    f.state.used.codex = { ...codex, model: 'gpt-next' }
    await expect(f.modes.select('claude')).resolves.toBeUndefined()
    await expect(f.modes.select('codex')).resolves.toBeUndefined()
    expect(f.actions.select).toHaveBeenLastCalledWith(expect.anything(), f.state.used.codex, 'b')
    expect(f.confirm).not.toHaveBeenCalled()
  })

  it.each([['low', 'low'], ['xhigh', 'high'], [undefined, 'high']] as const)(
    'prefers the current group and carries over compatible effort unless an explicit Codex setting %s applies', async (effort, expected) => {
      const f = fixture('claude', { ...claude, reasoningEffort: 'high' })
      f.state.blank = false
      f.panel.choices[0]!.group = 'Science'
      f.panel.choices[0]!.groupId = 'same-label'
      f.panel.choices[2]!.groupId = 'current-group'
      f.panel.choices[3]!.groupId = 'current-group'
      if (effort) f.panel.codexSettings = { effort }
      await expect(f.modes.select('codex')).resolves.toBeUndefined()
      expect(f.actions.select).toHaveBeenCalledWith(expect.anything(), { ...other, reasoningEffort: expected }, 'c')
      expect(f.panel.choices[0]!.id).toBe('a')
    })

  it('uses the first available model in catalog order when the current group ID is unknown', async () => {
    const f = fixture('claude', claude)
    f.state.blank = false
    f.panel.choices[2]!.group = 'Science'
    await expect(f.modes.select('codex')).resolves.toBeUndefined()
    expect(f.actions.select).toHaveBeenCalledWith(expect.anything(), codex, 'a')
  })

  it('keeps the active engine if the last group is missing even with a same-name model in the default group', async () => {
    const f = fixture('claude', claude)
    f.state.blank = false
    f.state.used.codex = other
    f.panel.chatDefaults = { codex: 'a' }
    f.panel.choices = f.panel.choices.filter(row => row.id !== 'c')
    await expect(f.modes.select('codex')).resolves.toBe(zh.assistantMissing)
    expect(f.modes.current.getSnapshot()).toBe('claude')
    expect(f.state.next).toEqual(claude)
    expect(f.actions.select).not.toHaveBeenCalled()
    expect(f.select).not.toHaveBeenCalled()
  })

  it('does not substitute the default when the previous route is only available in the cloud catalog', async () => {
    const f = fixture('claude', claude)
    f.state.blank = false
    const previous = { ...other, model: 'gpt-archived' }
    f.state.used.codex = previous
    f.panel.choices.push({ ...f.panel.choices[2]!, ...previous, id: 'archived' })
    f.panel.chatDefaults = { codex: 'a' }
    await expect(f.modes.select('codex')).resolves.toBe(zh.assistantMissing)
    expect(f.state.next).toEqual(claude)
    expect(f.actions.select).not.toHaveBeenCalled()
  })

  it('previews the next engine during generation while the current model and original preset stay in place', async () => {
    const f = fixture('codex', codex)
    f.state.blank = false
    f.state.running = true
    await expect(f.modes.select('claude')).resolves.toBeUndefined()
    expect(f.state).toMatchObject({ next: codex, preview: claude, preset: 'codex' })
    expect(f.directory.store.getSnapshot().current).toEqual(claude)
    expect(f.modes.current.getSnapshot()).toBe('claude')
    await expect(f.send()).resolves.toBeUndefined()
    expect(f.actions.select).toHaveBeenCalledOnce()
  })

  it('refuses a missing chat default, manual routes and incompatible modes without fallback', async () => {
    const f = fixture('claude', claude)
    f.state.blank = false
    f.panel.chatDefaults = { codex: 'removed' }
    await expect(f.modes.select('codex')).resolves.toBe(zh.assistantMissing)
    await expect(f.modes.select('ptc')).resolves.toBe(zh.modelRequired)
    f.state.next = manual
    expect(f.modes.current.getSnapshot()).toBeUndefined()
    await expect(f.modes.select('codex')).resolves.toBe(zh.modelRequired)
    f.state.preset = 'standard'
    f.state.next = codex
    expect(f.modes.current.getSnapshot()).toBeUndefined()
    expect(f.actions.select).not.toHaveBeenCalled()
    expect(f.select).not.toHaveBeenCalled()
  })

  it('filters incompatible models, preserves manual Claude routes, and leaves other presets unrestricted', async () => {
    const f = fixture('claude', manual)
    await expect(f.send()).resolves.toBeUndefined()
    expect(f.actions.load).not.toHaveBeenCalled()
    expect(f.directory.store.getSnapshot().groups.map(group => group.id)).toEqual([claude.provider, manual.provider])
    f.state.preset = 'codex'
    await f.directory.load()
    expect(f.directory.store.getSnapshot().groups.map(group => group.id)).toEqual([codex.provider, other.provider])
    f.state.preset = 'general'
    expect(f.send()).toBeUndefined()
    expect((await f.directory.load()).groups).toHaveLength(4)
  })

  it('fails closed when a saved route disappears or the cloud catalog becomes unavailable', async () => {
    const f = fixture('claude', { ...claude, model: 'claude-removed' })
    await expect(f.send()).resolves.toBe(zh.modelRequired)
    f.state.next = claude
    f.panel.choices = []
    await expect(f.send()).resolves.toBe(zh.assistantMissing)
    f.panel.connected = false
    await expect(f.send()).resolves.toBe(zh.assistantConnect)
    f.actions.load.mockRejectedValueOnce(new Error('disconnected'))
    await expect(f.send()).resolves.toBe(zh.assistantError)
    expect(f.select).not.toHaveBeenCalled()
  })

  it('does not send if DSH rejects the selection or the projection changes while checking', async () => {
    const f = fixture('claude')
    f.actions.select.mockRejectedValueOnce(new Error('model unavailable'))
    await expect(f.send()).resolves.toBe(zh.modelError)
    f.actions.load.mockImplementationOnce(async () => { f.state.next = manual; return f.panel })
    await expect(f.send()).resolves.toBe(zh.modelChanged)
    f.state.next = null
    const pending = f.send()
    f.state.preset = 'codex'
    await expect(pending).resolves.toBe(zh.modelChanged)
  })

  it('blocks pending selection and cancelled sends before another catalog check', async () => {
    const f = fixture('codex')
    const pending = f.directory.select(codex)
    await expect(f.send()).resolves.toBe(zh.modelChanged)
    await pending
    await expect(f.send(AbortSignal.abort())).resolves.toBe(zh.modelChanged)
    expect(f.actions.load).toHaveBeenCalledOnce()
  })
})
