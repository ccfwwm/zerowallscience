// @vitest-environment jsdom
import type { ComponentType } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerCollaborationTasks } from '../src/client/CollaborationTasks.js'

afterEach(() => {
  vi.unstubAllGlobals()
  cleanup()
})

type Slot = {
  display: ComponentType<Record<string, unknown>>
  inject: (id: string) => object
}

function mount() {
  const slots = new Map<string, Slot>()
  const sidebarRight = {
    mounted: { getSnapshot: () => 'foreground' },
    openTab: vi.fn(), openTabIn: vi.fn(), isExpanded: vi.fn().mockReturnValue(false),
  }
  const stopDelegation = vi.fn().mockResolvedValue({ ok: true, value: true })
  const labels = new Map<string, string>()
  const ctx = {
    inject: (_deps: string[], run: (scope: object) => void) => run(ctx),
    effect: (register: () => void) => register(),
    locale: {
      register: (_ns: string, dictionaries: { zh: Record<string, string> }) => {
        for (const [key, value] of Object.entries(dictionaries.zh)) labels.set(key, value)
      },
      bind: () => (key: string) => labels.get(key),
    },
    get: () => ({ stopDelegation }), sidebarRight, sidebarRightTabs: { register: vi.fn() },
    slots: {
      inject: (_name: string, factory: () => Iterable<void> | undefined) => {
        const registrations = factory()
        if (registrations) Array.from(registrations)
      },
      register: ({ name, key, inject }: {name: string, key?: string, inject: Slot['inject']}, display: Slot['display']) => {
        slots.set(name === 'tool.call.toolview' ? key! : name, { inject, display })
      },
    },
  }
  registerCollaborationTasks(ctx as never)
  const args = { text: (name: string) => ({ description: '核对参考文献', prompt: '检查标题和年份' })[name] }
  const running = { callId: '1', phase: 'start', name: 'claude_subagent', args }
  const done = { callId: '1', name: 'claude_subagent', args, isError: false, content: [{ type: 'text', text: '核对完毕' }] }
  const nodes = { turnDataSource: () => ({ subscribe: () => () => {}, getSnapshot: () => tools }) }
  let tools: { root: object }[] = []
  const chat = { nodes, timeline: { turnOrder: [1] } }
  function view(name: string, block: object, sessionId = 'foreground') {
    tools = [{ root: block }]
    const { display: View, inject } = slots.get(name)!
    return <View {...inject(sessionId)} block={block} t={ctx.locale.bind()} useTabInfo={() => ({ tab: { navigation: {} } })}
      useSession={(select: (state: object) => unknown) => select({ running: true })}
      useConversation={(select: (state: object) => unknown) => select({ views: { get: () => chat } })} />
  }
  return { view, running, done, sidebarRight, stopDelegation }
}

describe('ZeroWall collaboration tasks', () => {
  it('reveals the first live dispatch once and leaves the pane closed through completion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const { running, done, view, sidebarRight } = mount()
    const overlay = 'conversation.input.overlay'
    const ui = render(view(overlay, { ...running, phase: 'preparing' }))
    expect(sidebarRight.openTab).not.toHaveBeenCalled()
    ui.rerender(view(overlay, running))
    expect(sidebarRight.openTab).toHaveBeenCalledWith('zerowall-collaboration')
    ui.rerender(view(overlay, running))
    ui.rerender(view(overlay, done))
    expect(sidebarRight.openTab).toHaveBeenCalledTimes(1)
    ui.rerender(view(overlay, { ...running, callId: 'new', name: 'zerowall_codex_subagent' }))
    expect(sidebarRight.openTab).toHaveBeenCalledTimes(2)
  })

  it.each(['occupied', 'narrow', 'background'])('preserves selection when %s until the user opens the summary', reason => {
    vi.stubGlobal('matchMedia', () => ({ matches: reason !== 'narrow' }))
    const { running, done, view, sidebarRight } = mount()
    sidebarRight.isExpanded.mockReturnValue(reason === 'occupied')
    const ui = render(view('conversation.input.overlay', running, reason === 'background' ? 'other' : 'foreground'))
    sidebarRight.isExpanded.mockReturnValue(false)
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    ui.rerender(view('conversation.input.overlay', running))
    expect(sidebarRight.openTab).not.toHaveBeenCalled()
    ui.rerender(view('claude_subagent', done))
    fireEvent.click(screen.getByRole('button', { name: /核对参考文献.*已完成/ }))
    expect(sidebarRight.openTabIn).toHaveBeenCalledWith('foreground', 'zerowall-collaboration', expect.objectContaining({ params: expect.any(Object) }))
  })

  it('distinguishes a confirmed stop from a failure without relying on translated output', () => {
    const { done, view } = mount()
    const failure = { ...done, isError: true, content: [{ type: 'text', text: '协作任务已停止。' }] }
    const ui = render(view('claude_subagent', failure))
    expect(screen.getByText('未完成')).toBeTruthy()
    ui.rerender(view('claude_subagent', { ...failure, error: { code: 'ASSISTANT_STOPPED' } }))
    expect(screen.getByText('已中断')).toBeTruthy()
  })

  it('offers stop only on an active call, then replaces it with the returned result', async () => {
    const { running, done, view, stopDelegation } = mount()
    stopDelegation.mockRejectedValueOnce(new Error('offline'))
    const ui = render(view('sidebar.right.pane.tab', running))
    fireEvent.click(screen.getByRole('button', { name: '停止任务' }))
    expect(stopDelegation).toHaveBeenCalledWith('foreground', 'claude')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('请检查当前状态'))
    ui.rerender(view('sidebar.right.pane.tab', done))
    expect(screen.queryByRole('button', { name: '停止任务' })).toBeNull()
    expect(screen.getByText('核对完毕')).toBeTruthy()
  })
})
