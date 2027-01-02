// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { DesktopLaunches } from '../src/client/electron/launch.ts'
import { ElectronWebViewImpl } from '../src/client/electron/ElectronWebViewImpl.ts'
import { ElectronWebviewPresentation, type WebviewElement } from '../src/client/electron/ElectronWebviewPresentation.ts'
import type { DesktopBrowserBridge, DesktopBrowserLeaseId } from '../src/types.ts'

it('consumes an isolated credential once and rejects expired or revoked launches', () => {
  const launches = new DesktopLaunches()
  const proof = 'a'.repeat(43) + '.' + 'b'.repeat(43)
  const address = 'https://example.test/callback'
  expect(() => launches.prepare('http://example.test', proof)).toThrow()
  expect(() => launches.prepare(address, proof + '\r\nOther: value')).toThrow()
  const url = launches.prepare(address, proof)
  expect(url).not.toContain(proof)
  expect(launches.consume(url + 'other')).toBeUndefined()
  expect(launches.consume(url)).toBe(proof)
  expect(launches.consume(url)).toBeUndefined()
  vi.useFakeTimers()
  try {
    const stale = launches.prepare(address, proof)
    vi.advanceTimersByTime(31_000)
    expect(launches.consume(stale)).toBeUndefined()
    const pending = launches.prepare(address, proof)
    const scope = launches.scope(pending)!
    launches.reset()
    expect(scope.signal.aborted).toBe(true)
    expect(launches.consume(pending)).toBeUndefined()
    expect(launches.scope(launches.prepare(address, proof))?.partition).not.toBe(scope.partition)
  } finally { launches.reset(); vi.useRealTimers() }
})

it('renews a shared account partition without reloading editors and stops after reset', async () => {
  vi.useFakeTimers()
  const launches = new DesktopLaunches()
  const url = 'https://example.test/callback'
  const first = new AbortController()
  const second = new AbortController()
  const issue = vi.fn(async () => ({ url, proof: 'fresh', expiresAt: Date.now() + 3600_000 }))
  const send = vi.fn(async () => {})
  const renewal = { issue, expiresAt: Date.now() + 180_000 }
  try {
    launches.watch('partition', url, renewal, first.signal, send)
    launches.watch('partition', url, renewal, second.signal, send)
    first.abort()
    await vi.advanceTimersByTimeAsync(89_999)
    expect(issue).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(send).toHaveBeenCalledExactlyOnceWith('fresh')
    launches.reset()
    await vi.advanceTimersByTimeAsync(3600_000)
    expect(issue).toHaveBeenCalledOnce()
  } finally {
    second.abort()
    launches.reset()
    vi.useRealTimers()
  }
})

it.each(['remote', 'private'])('keeps %s credentials out of history and releases the guest on account change', async (mode) => {
  const launches = new DesktopLaunches()
  const proof = 'a'.repeat(43) + '.' + 'b'.repeat(43)
  const id = 'z'.repeat(43)
  const address = mode === 'private' ? 'https://example.test/usage?embedded=1' : 'https://example.test/api/callback'
  const target = mode === 'private' ? launches.preparePrivate(address, id) : launches.prepare(address, proof)
  expect(target).not.toContain(id)
  const element = Object.assign(document.createElement('div'), {
    loadURL: vi.fn(async () => {}), getURL: () => 'about:blank', getTitle: () => '',
    canGoBack: () => false, canGoForward: () => false, clearHistory: vi.fn(),
    goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), isLoading: () => false,
  })
  const bridge = {
    acquire: vi.fn(async () => ({ lease: 'test' as DesktopBrowserLeaseId, partition: 'login' })),
    release: vi.fn(async () => {}), onOpenRequested: () => () => {},
  } satisfies DesktopBrowserBridge
  const persist = vi.fn()
  const presentation = new ElectronWebviewPresentation({ mounted: () => { frame.attach() }, unmounted: () => { frame.detach() } })
  const frame = new ElectronWebViewImpl({ initial: undefined, persist, openRequested: vi.fn() },
    bridge, async () => 'workspace', presentation, launches)
  const create = vi.spyOn(presentation, 'createElement').mockReturnValue(element)
  const host = document.createElement('div')
  host.id = 'electron-frame-handoff'
  document.body.append(host)
  try {
    presentation.mount(host.id)
    frame.loadUrl({ kind: 'https', url: target, title: 'Preview' })
    await vi.waitFor(() => { expect(host.firstElementChild).toBe(element) })
    element.dispatchEvent(new Event('dom-ready'))
    if (mode === 'private') {
      expect(bridge.acquire).toHaveBeenCalledWith(expect.stringMatching(/^workspace:desktop:/u), id)
      expect(element.loadURL).toHaveBeenCalledExactlyOnceWith(address)
      expect(JSON.stringify(persist.mock.calls)).not.toContain(id)
    } else {
      expect(bridge.acquire).toHaveBeenCalledWith(expect.stringMatching(/^workspace:desktop:/u))
      expect(element.loadURL).toHaveBeenCalledExactlyOnceWith(address, { extraHeaders: 'X-Desktop-Handoff: ' + proof + '\r\n' })
    }
    expect(JSON.stringify(persist.mock.calls)).not.toContain(proof)
    expect(launches.consume(target)).toBeUndefined()
    launches.reset()
    await vi.waitFor(() => { expect(bridge.release).toHaveBeenCalledWith('test') })
  } finally {
    await frame.dispose()
    create.mockRestore()
    host.remove()
  }
})

it('clears a failed load when the main page retries without a toolbar command', async () => {
  let url = 'about:blank'
  let loading = true
  const element: WebviewElement = Object.assign(document.createElement('div'), {
    loadURL: vi.fn(async () => {}), getURL: () => url, getTitle: () => 'Recovered',
    canGoBack: () => false, canGoForward: () => false, clearHistory: vi.fn(),
    goBack: vi.fn(), goForward: vi.fn(), reload: vi.fn(), isLoading: () => loading,
  })
  const bridge: DesktopBrowserBridge = {
    acquire: vi.fn(async () => ({ lease: 'lease' as DesktopBrowserLeaseId, partition: 'partition' })),
    release: vi.fn(async () => {}), onOpenRequested: () => () => {},
  }
  const presentation = new ElectronWebviewPresentation({ mounted: () =>{  frame.attach() }, unmounted: () =>{  frame.detach() } })
  const frame = new ElectronWebViewImpl({ initial: undefined, persist: vi.fn(), openRequested: vi.fn() },
    bridge, async () => 'cwd:/workspace', presentation)
  const createElement = vi.spyOn(presentation, 'createElement').mockReturnValue(element)
  const host = document.createElement('div')
  host.id = 'electron-frame-retry'
  document.body.append(host)
  try {
    presentation.mount(host.id)
    frame.loadUrl({ kind: 'https', url: 'https://example.test/', title: 'Example' })
    await vi.waitFor(() => { expect(host.firstElementChild).toBe(element) })
    element.dispatchEvent(new Event('dom-ready'))
    element.dispatchEvent(Object.assign(new Event('did-fail-load'), {
      isMainFrame: true, errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED',
    }))
    expect(frame.getSnapshot().error?.code).toBe(-105)
    element.dispatchEvent(new Event('page-title-updated'))
    element.dispatchEvent(Object.assign(new Event('did-start-navigation'), { isMainFrame: false }))
    expect(frame.getSnapshot().error?.code).toBe(-105)

    element.dispatchEvent(Object.assign(new Event('did-start-navigation'), { isMainFrame: true }))
    expect(frame.getSnapshot()).toMatchObject({ error: undefined, loading: true })
    url = 'https://example.test/recovered'
    element.dispatchEvent(new Event('did-navigate'))
    loading = false
    element.dispatchEvent(new Event('did-stop-loading'))
    expect(frame.getSnapshot()).toMatchObject({ error: undefined, loading: false, target: { url, title: 'Recovered' } })
  } finally {
    await frame.dispose()
    createElement.mockRestore()
    host.remove()
  }
})
