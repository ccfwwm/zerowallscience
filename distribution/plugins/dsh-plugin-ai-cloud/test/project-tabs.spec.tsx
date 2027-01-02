// @vitest-environment jsdom
import { act, StrictMode, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/account/client/index.js'
import { ProjectTab } from '../src/account/client/ProjectTab.js'
import type { Actions } from '../src/account/client/AiCloudAccountButton.js'
import { zh } from '../src/account/client/locales.js'

type Props = ComponentProps<typeof ProjectTab>
type Launch = { ok: true; value: { url: string; proof: string } }
type Entry = { title(): string; description(): string; order: number }

function desktop(privateGuest = true) {
  const registerRestore = vi.fn(() => () => {})
  const open = vi.fn()
  const openPrivate = vi.fn()
  const openTab = vi.fn()
  const mounted = vi.fn<() => string | undefined>(() => 'session-a')
  let footer!: Actions
  const reset = vi.fn()
  const projectLogin = vi.fn<(app: string) => Promise<Launch>>()
  const signedIn = { ok: true, value: { status: 'signedIn', email: 'user@example.test', models: [], groups: [] } }
  const remote = { projectLogin, cached: async () => ({ ok: false }), current: async () => signedIn,
    hasSavedDefault: async () => ({ ok: true, value: false }), discoverModels: async () => signedIn }
  const cards = new Map<string, Entry>()
  const faces = new Map<string, Pick<Props, 'openProject' | 'application' | 'openSettings'>>()
  const events = new Map<string, () => void>()
  const t = (key: keyof typeof zh) => zh[key]
  const ctx = {
    effect: (factory: () => unknown) => factory(),
    on: (event: string, listener: () => void) => events.set(event, listener),
    emit: vi.fn(),
    provide: vi.fn(),
    locale: { register: () => () => {}, bind: () => t },
    get: (name: string) => {
      if (name === 'desktopBrowserLogin') return { open, reset, registerRestore, openPrivate: privateGuest ? openPrivate : undefined }
      if (name === 'sidebarRightTabs') return { get: (kind: string) => kind === 'browser' }
      if (name === 'sidebarRight') return { openTab, mounted: { getSnapshot: mounted } }
      if (name === 'remote:zerowallAccount') return remote
    },
    inject: (names: string[], mount: (scope: unknown) => void) => {
      if (names.includes('desktopBrowserLogin')) mount(ctx)
    },
    sidebarRightTabs: {
      register: ({ id, guide }: { id: string; guide: [Entry] }) => { cards.set(id, guide[0]); return () => cards.delete(id) },
    },
    slots: {
      inject: (_name: string, factory: () => void) => factory(),
      register: (options: { name: string; key: string; id: string; inject: () => Props & Actions }, component: unknown) => {
        if (options.name === 'sidebar.footer.action' && options.id === 'zerowall-ai-cloud') footer = options.inject()
        if (options.name === 'sidebar.right.pane.tab') {
          expect(component).toBe(ProjectTab)
          faces.set(options.key, options.inject())
        }
        return () => {}
      },
    },
  }
  apply(ctx as never)
  return { cards, faces, open, reset, events, projectLogin, registerRestore, t, footer, openPrivate, openTab, mounted }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('Cloud account pages', () => {
  const gatewayBaseUrl = 'https://code.aicodeme.xyz'
  function account(privateGuest = true) {
    const h = desktop(privateGuest)
    h.footer.surface!.update('account', { status: 'signedIn', gatewayBaseUrl, models: [], balanceFreshness: 'current', lowBalance: false })
    return h
  }

  it.each([['usage', '/usage'], ['pricing', '/model-plaza?embedded=1']] as const)('uses a private desktop guest for %s', async (page, path) => {
    const h = account()
    const url = gatewayBaseUrl + path
    h.projectLogin.mockResolvedValue({ ok: true, value: { url, proof: 'reservation' } })
    await h.footer.openPage!(page)
    expect(h.projectLogin).toHaveBeenCalledExactlyOnceWith(page)
    expect(h.openPrivate).toHaveBeenCalledExactlyOnceWith(url, 'reservation')
    expect(h.openTab).not.toHaveBeenCalled()
    expect(h.open).not.toHaveBeenCalled()
  })

  it('keeps a web page in the sidebar without requesting desktop credentials', async () => {
    const h = account(false)
    await h.footer.openPage!('usage')
    expect(h.projectLogin).not.toHaveBeenCalled()
    expect(h.openTab).toHaveBeenCalledExactlyOnceWith('browser', { params: { url: gatewayBaseUrl + '/usage' } })
  })

  it('refuses to deliver a grant to another conversation or request one without a mounted conversation', async () => {
    const h = account()
    h.projectLogin.mockResolvedValue({ ok: true, value: { url: gatewayBaseUrl + '/usage', proof: 'reservation' } })
    const opening = h.footer.openPage!('usage')
    h.mounted.mockReturnValue('session-b')
    await expect(opening).rejects.toThrow('ACCOUNT_STATE_CHANGED')
    h.mounted.mockReturnValue(undefined)
    await expect(h.footer.openPage!('usage')).rejects.toThrow('NO_BROWSER')
    expect(h.projectLogin).toHaveBeenCalledOnce()
    expect(h.openPrivate).not.toHaveBeenCalled()
  })
})

describe('Desktop project cards', () => {
  it('registers only project home pages for explicit restoration without requesting a login', () => {
    const h = desktop()
    expect(h.registerRestore.mock.calls).toEqual([
      ['https://ppt.aicodeme.xyz/dashboard', 'zerowall-presenton'],
      ['https://canvas.aicodeme.xyz/', 'zerowall-canvas'],
    ])
    expect(h.projectLogin).not.toHaveBeenCalled()
  })

  it.each([['presenton', '词元PPT'], ['canvas', '词元创意坊']] as const)('launches %s once in the initiating pane', async (app, label) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const h = desktop()
    const key = 'zerowall-' + app
    expect(h.cards.size).toBe(2)
    expect(h.cards.get(key)?.title()).toBe(label)
    expect(h.cards.get(key)?.description()).toBeTruthy()
    const root = createRoot(document.createElement('div'))
    const actions = { openTab: vi.fn() }
    const { signal } = new AbortController()
    const props = { ...h.faces.get(key), t: h.t, useTabInfo: () => ({ tab: { actions, signal, visible: true } }) } as unknown as Props
    h.projectLogin.mockResolvedValue({ ok: true, value: { url: 'https://example.test/callback', proof: 'fixture' } })
    try {
      await act(async () => { root.render(<StrictMode><ProjectTab {...props} /></StrictMode>) })
      expect(h.projectLogin).toHaveBeenCalledExactlyOnceWith(app)
      expect(h.open).toHaveBeenCalledExactlyOnceWith('https://example.test/callback', 'fixture', actions)
    } finally { await act(async () => { root.unmount() }) }
  })

  it('keeps signed-in editors open on a same-account transport reconnect', async () => {
    const h = desktop()
    h.events.get('connection/reset')!()
    await new Promise(resolve => setTimeout(resolve, 0))
    h.reset.mockClear()
    h.events.get('connection/reset')!()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(h.reset).not.toHaveBeenCalled()
  })

  it.each(['tab', 'account'])('discards the outstanding handoff when the %s changes', async change => {
    const h = desktop()
    let resolve!: (value: Launch) => void
    h.projectLogin.mockReturnValue(new Promise<Launch>(done => { resolve = done }))
    const controller = new AbortController()
    const request = h.faces.get('zerowall-canvas')!.openProject('canvas', { actions: {} as never, signal: controller.signal })
    if (change === 'tab') controller.abort()
    else h.events.get('connection/reset')!()
    resolve({ ok: true, value: { url: 'https://example.test/callback', proof: 'fixture' } })
    if (change === 'account') {
      await expect(request).rejects.toThrow('PROJECT_UNAVAILABLE')
      expect(h.reset).toHaveBeenCalledOnce()
    } else await request
    expect(h.open).not.toHaveBeenCalled()
  })
})
