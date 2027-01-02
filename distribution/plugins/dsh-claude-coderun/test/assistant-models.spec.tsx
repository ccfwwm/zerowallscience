// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModelDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { registerAssistantModels } from '../src/client/assistant-models.js'
import { zh } from '../src/client/locales.js'
import type { AssistantEngine, AssistantPanel } from '../src/shared/types.js'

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

function fixture(preset: string, next: Selection | null = null, approved = false) {
  const state = { preset, next, blank: true }
  const observable = (getSnapshot: () => unknown) => ({ getSnapshot, subscribe: () => () => {} })
  const session = {
    sessionId: 'chat', getSnapshot: () => state,
    projections: { faceOf: (key: string) => observable(() => key === 'agentPreset' ? state.preset : { next: state.next }) },
  }
  const panel: AssistantPanel = {
    desktop: true, connected: true, outdatedAccount: false, collaboration: true,
    codexInstalled: false, codexTarget: '0.180.0', rollbackAvailable: false,
    choices: [
      { ...codex, id: 'a', routeId: 'alpha', group: 'Lab', engine: 'codex', approved, multiplier: 0.25 },
      { ...codex, id: 'b', routeId: 'alpha', model: 'gpt-next', group: 'Lab', engine: 'codex', approved: false, multiplier: 0.25 },
      { ...other, id: 'c', routeId: 'beta', group: 'Trial', engine: 'codex', approved: false, multiplier: 2 },
      { ...claude, id: 'd', routeId: 'messages', group: 'Science', engine: 'claude', approved },
    ],
  }
  const actions = {
    select: vi.fn(async (_session: object, selection: Selection, _id: string) => {
      state.next = selection
      return { ok: true as const, value: undefined }
    }),
    load: vi.fn(async () => panel),
    authorize: vi.fn(async (engine: AssistantEngine, id: string) => {
      panel.choices = panel.choices.map(row => row.engine === engine ? { ...row, approved: row.id === id } : row)
      return panel
    }),
  }
  const select = vi.fn(async (selection: Selection) => {
    state.next = { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) }
    return { ok: true as const, value: undefined }
  })
  const catalog = {
    store: observable(() => ({ status: 'ready', value: {
      groups: [codex, other, claude, manual].map(({ provider, model }) => ({
        id: provider, models: [{ id: model }, ...provider === codex.provider ? [{ id: 'gpt-next' }] : []],
      })),
      default: { ...codex, reasoningEffort: 'xhigh' },
    } })),
    load: vi.fn(async () => undefined),
    reasoningFor: () => undefined,
  }
  let filter!: Filter
  let check!: (session: object) => BeforeSend | undefined
  const ctx = {
    on: (event: string, listener: never) => {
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
  return { state, actions, select, directory, panel, confirm, send }
}

describe('assistant approvals with the native DSH model directory', () => {
  it.each([['codex', 'a', { ...codex, reasoningEffort: 'xhigh' }], ['claude', 'd', claude]] as const)(
    'uses the visible approved %s default with no dialog or grant changes', async (engine, id, selection) => {
      const f = fixture(engine, null, true)
      expect(f.directory.store.getSnapshot().current).toEqual(selection)
      await expect(f.send()).resolves.toBeUndefined()
      expect(f.actions.select).toHaveBeenCalledWith(expect.anything(), selection, id)
      await expect(f.send()).resolves.toBeUndefined()
      expect(f.confirm).not.toHaveBeenCalled()
      expect(f.actions.authorize).not.toHaveBeenCalled()
      expect(f.actions.select).toHaveBeenCalledOnce()
    })

  it('keeps the original model and draft when the group with the same model name is unapproved', async () => {
    const f = fixture('codex', codex, true)
    f.state.blank = false
    await expect(f.directory.select(other)).rejects.toThrow(zh.modelUnauthorized)
    expect(f.directory.store.getSnapshot()).toMatchObject({ current: codex, pending: null, error: zh.modelUnauthorized })
    f.state.next = other
    await expect(f.send()).resolves.toBe(zh.modelUnauthorized)
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.actions.authorize).not.toHaveBeenCalled()
    expect(f.actions.select).not.toHaveBeenCalled()
  })

  it('switches both ways and between approved groups without changing the preset or delegation default', async () => {
    const f = fixture('codex', { ...codex, model: 'gpt-next', reasoningEffort: 'high' }, true)
    f.state.blank = false
    f.panel.choices[2]!.authorized = true
    await f.directory.load()
    for (const selection of [other, claude, codex]) {
      await expect(f.directory.select(selection)).resolves.toMatchObject({ ok: true })
      expect(f.directory.store.getSnapshot().current).toEqual(selection)
      await expect(f.send()).resolves.toBeUndefined()
      expect(f.state.preset).toBe('codex')
    }
    expect(f.confirm).not.toHaveBeenCalled()
    expect(f.actions.authorize).not.toHaveBeenCalled()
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

  it('fails closed when a saved route disappears or AI Cloud can no longer authorize it', async () => {
    const f = fixture('claude', { ...claude, model: 'claude-removed' })
    await expect(f.send()).resolves.toBe(zh.modelRequired)
    f.state.next = claude
    f.panel.choices = []
    await expect(f.send()).resolves.toBe(zh.assistantMissing)
    f.panel.connected = false
    await expect(f.send()).resolves.toBe(zh.assistantConnect)
    f.actions.load.mockRejectedValueOnce(new Error('disconnected'))
    await expect(f.send()).resolves.toBe(zh.assistantError)
    expect(f.actions.authorize).not.toHaveBeenCalled()
    expect(f.select).not.toHaveBeenCalled()
  })

  it('does not send if authorization, DSH selection or projection changed while checking', async () => {
    const f = fixture('claude')
    await expect(f.send()).resolves.toBe(zh.modelUnauthorized)
    f.panel.choices[3]!.approved = true
    f.actions.select.mockRejectedValueOnce(new Error('model unavailable'))
    await expect(f.send()).resolves.toBe(zh.modelError)
    f.actions.load.mockImplementationOnce(async () => { f.state.next = manual; return f.panel })
    await expect(f.send()).resolves.toBe(zh.modelChanged)
    f.state.next = null
    const pending = f.send()
    f.state.preset = 'codex'
    await expect(pending).resolves.toBe(zh.modelChanged)
  })

  it('blocks pending selection and cancelled sends before reading or writing the grant', async () => {
    const f = fixture('codex', null, true)
    const pending = f.directory.select(codex)
    await expect(f.send()).resolves.toBe(zh.modelChanged)
    await pending
    await expect(f.send(AbortSignal.abort())).resolves.toBe(zh.modelChanged)
    expect(f.actions.load).toHaveBeenCalledOnce()
    expect(f.actions.authorize).not.toHaveBeenCalled()
  })
})
