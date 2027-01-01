// @vitest-environment jsdom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantModelSelect, registerAssistantModels } from '../src/client/AssistantModelSelect.js'
import { zh } from '../src/client/locales.js'
import type { AssistantEngine, AssistantPanel } from '../src/shared/types.js'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const t = (key: keyof typeof zh, args?: Record<string, string>) =>
  zh[key].replace(/\{(\w+)\}/gu, (match, name: string) => args?.[name] ?? match)

type BeforeSend = (signal: AbortSignal) => Promise<string | undefined>
type Subscribe = (listener: (value: AssistantPanel | undefined, reveal: boolean) => void) => () => void
type Inject = (session: string) => { subscribe: Subscribe }

function mount(engine: string, approved = false, blank = true, provider?: string) {
  const session = {
    sessionId: 'current', running: false, blank,
    projections: { faceOf: (name: string) => ({ getSnapshot: () => project(name) }) },
  }
  const project = (key: string) => key === 'agentPreset' ? engine : { next: provider ? { provider } : null }
  let panel: AssistantPanel = {
    desktop: true, connected: true, outdatedAccount: false, collaboration: true,
    codexInstalled: false, codexTarget: '0.180.0', rollbackAvailable: false,
    choices: [
      { id: 'a', routeId: 'alpha', model: 'codex-first', group: 'Lab', engine: 'codex', approved, multiplier: 0.25 },
      { id: 'b', routeId: 'alpha', model: 'codex-next', group: 'Lab', engine: 'codex', approved: false, multiplier: 0.25 },
      { id: 'c', routeId: 'beta', model: 'codex-other', group: 'Trial', engine: 'codex', approved: false, multiplier: 2 },
      { id: 'd', routeId: 'messages', model: 'claude-first', group: 'Science', engine: 'claude', approved },
    ],
  }
  const actions = {
    load: vi.fn(async () => panel),
    authorize: vi.fn(async (engine: AssistantEngine, id: string) => {
      panel = { ...panel, choices: panel.choices.map(row => row.engine === engine ? { ...row, approved: row.id === id } : row) }
      return panel
    }),
    account: vi.fn(), settings: vi.fn(),
  }
  let inject!: Inject
  let check!: (session: object) => BeforeSend | undefined
  const ctx = {
    on: (_key: string, listener: typeof check) => { check = listener },
    locale: { bind: () => t },
    slots: {
      inject: (_key: string, register: () => void) => register(),
      register: (options: { inject: Inject }) => { inject = options.inject },
    },
  }
  const authorize = registerAssistantModels(ctx as never, actions)
  const props = { ...inject(session.sessionId), useProjection: project, t, useSession: (read: (s: typeof session) => unknown) => read(session) }
  const mounted = render(<AssistantModelSelect {...(props as never)} />)
  return {
    actions, session, authorize,
    check: () => check(session),
    change: (next: string) => { engine = next; mounted.rerender(<AssistantModelSelect {...(props as never)} />) },
    setPanel: (patch: Partial<AssistantPanel>) => { panel = { ...panel, ...patch } },
  }
}

describe('managed composer model control', () => {
  it.each([['codex', 'codex-first', 'a'], ['claude', 'claude-first', 'd']] as const)('offers the %s recommendation on first use and reopens it after a skipped send', async (engine, model, id) => {
    const { actions, check } = mount(engine)
    await screen.findByText(zh.modelRecommended)
    expect(screen.getByText(model)).toBeTruthy()
    expect(screen.queryByText(engine === 'codex' ? 'claude-first' : 'codex-first')).toBeNull()
    fireEvent.click(screen.getByText(zh.modelSkip))
    expect(actions.authorize).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
    await act(async () => expect(await check()!(new AbortController().signal)).toBe(zh.modelRequired))
    fireEvent.click(await screen.findByText(model))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(actions.authorize).toHaveBeenCalledWith(engine, id)
    expect(screen.getByRole('button').textContent).toContain(model)
    await act(async () => expect(await check()!(new AbortController().signal)).toBeUndefined())
  })

  it('accepts same-route changes and disables other groups in an existing conversation', async () => {
    const { actions } = mount('codex', true, false)
    fireEvent.click(await screen.findByText('codex-first'))
    const other = await screen.findByRole('menuitem', { name: /codex-other/ }) as HTMLButtonElement
    expect(other.disabled).toBe(true)
    expect(other.textContent).toContain('Trial · 2×')
    fireEvent.click(other)
    expect(actions.authorize).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('codex-next'))
    await waitFor(() => expect(screen.getByRole('button').textContent).toContain('codex-next'))
    expect(actions.authorize).toHaveBeenCalledWith('codex', 'b')
  })

  it('keeps the global grant if a group switch was declined and follows changes made from Settings', async () => {
    const dialog = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { actions, authorize } = mount('codex', true)
    fireEvent.click(await screen.findByText('codex-first'))
    fireEvent.click(await screen.findByText('codex-other'))
    expect(dialog).toHaveBeenCalledWith(expect.stringContaining('Trial'))
    expect(actions.authorize).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await act(async () => { await authorize('codex', 'b') })
    expect(screen.getByRole('button').textContent).toContain('codex-next')
  })

  it('can recover an earlier unauthorized attempt without creating another conversation', async () => {
    const { actions } = mount('claude', false, false)
    fireEvent.click(await screen.findByText('claude-first'))
    await waitFor(() => expect(actions.authorize).toHaveBeenCalledWith('claude', 'd'))
  })

  it('discards a previous engine when the preset changes during a send check', async () => {
    const { actions, change, check } = mount('claude', true)
    await screen.findByText('claude-first')
    const before = check()!
    const pending = before(new AbortController().signal)
    change('codex')
    expect(screen.queryByText('claude-first')).toBeNull()
    await expect(pending).resolves.toBe(zh.modelChanged)
    expect(await screen.findByText('codex-first')).toBeTruthy()
    change('general')
    expect(check()).toBeUndefined()
    expect(screen.queryByRole('button')).toBeNull()
    expect(actions.authorize).not.toHaveBeenCalled()
  })

  it('leaves manually configured Anthropic providers to their original selector', () => {
    const { check, actions } = mount('claude', false, true, 'anthropic-private')
    expect(check()).toBeUndefined()
    expect(actions.load).not.toHaveBeenCalled()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('blocks stale sends after sign-out and offers the account entry', async () => {
    const { actions, check, setPanel } = mount('codex', true)
    await screen.findByText('codex-first')
    setPanel({ connected: false })
    await act(async () => expect(await check()!(new AbortController().signal)).toBe(zh.modelRequired))
    expect(screen.queryByText('codex-first')).toBeNull()
    fireEvent.click(screen.getByText(zh.assistantAccount))
    expect(actions.account).toHaveBeenCalledOnce()
  })

  it('does not retain the previous approved model after a failed status request', async () => {
    const { actions, check } = mount('claude', true)
    await screen.findByText('claude-first')
    actions.load.mockRejectedValueOnce(new Error('offline'))
    await act(async () => expect(await check()!(new AbortController().signal)).toBe(zh.assistantError))
    expect(screen.queryByText('claude-first')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe(zh.modelError)
    fireEvent.click(screen.getByText(zh.modelRetry))
    await screen.findByRole('menuitem', { name: /claude-first/ })
  })

  it('filters long lists by group or model and keeps running tasks on their authorized model', async () => {
    const { setPanel, session, actions } = mount('codex', true)
    await screen.findByText('codex-first')
    session.running = true
    setPanel({ choices: Array.from({ length: 8 }, (_, i) => ({
      engine: 'codex', routeId: 'lab', id: String(i), model: 'codex-' + i, group: 'Lab ' + i, approved: i === 1,
    })) })
    fireEvent.keyDown(screen.getByRole('button'), { key: 'ArrowDown' })
    const search = await screen.findByLabelText(zh.modelSearch)
    fireEvent.change(search, { target: { value: 'lab 3' } })
    const row = screen.getByRole('menuitem', { name: /codex-3/ }) as HTMLButtonElement
    expect(row.disabled).toBe(true)
    expect(screen.queryByRole('menuitem', { name: /codex-4/ })).toBeNull()
    fireEvent.click(row)
    expect(actions.authorize).not.toHaveBeenCalled()
    expect(screen.getByText(zh.modelBusy)).toBeTruthy()
  })
})
