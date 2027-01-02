/** Main-process ownership and fixed isolation policy for Sidebar webview guests. */
import { randomUUID, createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { basename, join } from 'node:path'
import mime from 'mime'
import { app, session, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron'
import type { DesktopBrowserLeaseId, DesktopBrowserOpenRequest, DesktopBrowserReservation } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import { AccountBrowser, type AccountGuest } from './account-browser.ts'
import { DESKTOP_IPC } from './ipc.ts'

interface GuestLease {
  readonly owner: WebContents
  readonly partition: string
  attached: boolean
  guest?: WebContents
  account?: AccountGuest
  releaseInput?: () => void
  revoke?: () => void
}

/** Owns workspace storage partitions independently from individual tab guests. */
export class DesktopBrowserGuests {
  /** Private, one-use grants from the current Desktop Host. */
  readonly accounts = new AccountBrowser()
  private readonly partitions = new Map<string, string>()
  private readonly leases = new Map<DesktopBrowserLeaseId, GuestLease>()

  /** @param hostUrl - current authenticated DSH Host, which guests cannot request. */
  constructor(private readonly hostUrl: () => string | undefined) {}

  /**
   * Reserve one guest in a workspace's process-lifetime partition.
   * @param owner - authenticated primary application WebContents.
   * @param workspace - workspace identity received over IPC.
   * @param grant - Private guest reservation id. Ordinary guests omit this value.
   * @returns opaque lease and the partition approved for it.
   */
  acquire(owner: WebContents, workspace: unknown, grant?: unknown): DesktopBrowserReservation {
    if (typeof workspace !== 'string' || workspace.length === 0 || workspace.length > 4096) {
      throw new Error('desktop browser: a workspace storage identity is required')
    }
    const account = grant === undefined ? undefined : this.accounts.consume(grant)
    let partition = account ? undefined : this.partitions.get(workspace)
    if (partition === undefined) {
      partition = `dsh-sidebar-browser-${randomUUID()}`
      this.configureSession(session.fromPartition(partition))
      if (!account) this.partitions.set(workspace, partition)
    }
    const lease = randomUUID() as DesktopBrowserLeaseId
    const record: GuestLease = { owner, partition, attached: false }
    if (account) {
      record.account = account
      record.revoke = () => { void this.release(owner, lease).catch(() => { console.error('Could not close account browser') }) }
      account.signal.addEventListener('abort', record.revoke, { once: true })
      account.bind(session.fromPartition(partition), () => this.leases.get(lease)?.guest)
    }
    this.leases.set(lease, record)
    return { lease, partition }
  }

  /**
   * Release only a lease issued to this application window; workspace storage survives.
   * @param owner - authenticated IPC sender.
   * @param id - lease received over IPC.
   */
  async release(owner: WebContents, id: unknown): Promise<void> {
    if (typeof id !== 'string') throw new Error('desktop browser: invalid guest lease')
    const key = id as DesktopBrowserLeaseId
    const lease = this.leases.get(key)
    if (lease === undefined) return
    if (lease.owner !== owner) throw new Error('desktop browser: guest belongs to another window')
    this.detach(key, lease)
    const guest = lease.guest
    if (guest !== undefined && !guest.isDestroyed()) {
      const destroyed = new Promise<void>((resolve) => { guest.once('destroyed', resolve) })
      guest.close({ waitForBeforeUnload: false })
      await destroyed
    }
  }

  private detach(id: DesktopBrowserLeaseId, lease: GuestLease): void {
    if (!this.leases.delete(id)) return
    if (lease.account) {
      if (lease.revoke) lease.account.signal.removeEventListener('abort', lease.revoke)
      lease.account.dispose()
      const partition = session.fromPartition(lease.partition)
      void partition.clearStorageData().catch(() => { console.error('Could not clear account browser storage') })
    }
    lease.releaseInput?.()
  }

  /**
   * Install attachment checks before the application document can create a webview.
   * @param window - primary application window.
   * @param attachInput - attaches native input after guest ownership is verified and returns its disposer.
   */
  bind(window: BrowserWindow, attachInput: (guest: WebContents, name: DesktopBrowserLeaseId) => () => void): void {
    const owner = window.webContents
    owner.on('will-attach-webview', (event, preferences, params) => {
      const id = typeof params.src === 'string' && params.src.startsWith('about:blank#')
        ? params.src.slice('about:blank#'.length) : ''
      const lease = this.leases.get(id as DesktopBrowserLeaseId)
      if (lease === undefined || lease.owner !== owner || lease.attached || params.partition !== lease.partition) {
        event.preventDefault()
        return
      }
      lease.attached = true
      // Keep Electron's allowpopups dispatch flag; the guest handler still denies native windows.
      for (const key of Object.keys(preferences)) {
        if (key !== 'disablePopups') Reflect.deleteProperty(preferences, key)
      }
      Object.assign(preferences, {
        partition: lease.partition,
        preload: join(import.meta.dirname, 'preload-browser-guest.cjs'),
        nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
        webviewTag: false, plugins: false, navigateOnDragDrop: false, disableDialogs: true,
        devTools: !app.isPackaged && !lease.account,
        ...(lease.account ? { additionalArguments: [lease.account.argument] } : {}),
      })
      params.httpreferrer = ''
    })
    owner.on('did-attach-webview', (_event, guest) => {
      let attachedLease: DesktopBrowserLeaseId | undefined
      // The first document is an inert about:blank carrying the approved lease.
      // Bind on the main-process event before the renderer can navigate the ready guest.
      guest.once('dom-ready', () => {
        const url = guest.getURL()
        const id = (url.startsWith('about:blank#') ? url.slice('about:blank#'.length) : '') as DesktopBrowserLeaseId
        const lease = this.leases.get(id)
        if (lease === undefined || lease.owner !== owner || lease.guest !== undefined) {
          guest.close({ waitForBeforeUnload: false })
          return
        }
        lease.guest = guest
        attachedLease = id
        lease.releaseInput = attachInput(guest, id)
        guest.once('destroyed', () => { this.detach(id, lease) })
      })
      guest.setWindowOpenHandler(({ url, postBody }) => {
        const lease = attachedLease === undefined ? undefined : this.leases.get(attachedLease)
        if (!lease?.account && attachedLease !== undefined && lease?.guest === guest && lease.owner === owner && !owner.isDestroyed()
          && postBody === undefined && this.allowedNavigation(url)) {
          const request: DesktopBrowserOpenRequest = { lease: attachedLease, url: new URL(url).href }
          owner.send(DESKTOP_IPC.browserOpenRequested, request)
        }
        return { action: 'deny' }
      })
      guest.on('will-frame-navigate', (event) => {
        if (event.isMainFrame && !this.allowedNavigation(event.url)) event.preventDefault()
      })
      guest.on('will-redirect', (event, url, _inPlace, mainFrame) => {
        if (mainFrame && !this.allowedNavigation(url)) event.preventDefault()
      })
      guest.on('will-attach-webview', (event) => { event.preventDefault() })
      guest.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
    })
    const releaseAll = (): void => {
      for (const [id, lease] of this.leases) {
        if (lease.owner === owner) void this.release(owner, id).catch((error: unknown) => { console.error(error) })
      }
    }
    owner.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) releaseAll()
    })
    owner.on('render-process-gone', releaseAll)
    owner.once('destroyed', releaseAll)
  }

  /**
   * Deliver one Host-authorized file to the document under the pointer.
   * @param owner - authenticated product window.
   * @param id - claimed lease.
   * @param request - observed URL, relative coordinates and session file address.
   * @param resolve - Host permission and content identity lookup.
   */
  async dropFile(owner: WebContents, id: unknown, request: unknown, resolve: (address: string, signal: AbortSignal) =>
  Promise<{ path: string; sha256: string; size: number } | null>): Promise<void> {
    if (typeof id !== 'string' || !request || typeof request !== 'object'
      || !('address' in request) || typeof request.address !== 'string' || !request.address.startsWith('dsh-resource://file/session/')
      || !('url' in request) || typeof request.url !== 'string' || !this.allowedNavigation(request.url)
      || !('x' in request) || typeof request.x !== 'number' || !(request.x >= 0 && request.x < 1)
      || !('y' in request) || typeof request.y !== 'number' || !(request.y >= 0 && request.y < 1)) {
      throw new Error('Invalid browser file drop')
    }
    const key = id as DesktopBrowserLeaseId
    const lease = this.leases.get(key)
    const guest = lease?.guest
    if (!guest || lease.account || lease.owner !== owner || guest.isDestroyed()
      || guest.isLoadingMainFrame() || guest.getURL() !== request.url) {
      throw new Error('Browser drop target unavailable')
    }
    const frame = guest.mainFrame
    const abort = new AbortController()
    const cancel = (): void => { abort.abort() }
    const navigate = (_event: Electron.Event, _url: string, _inPlace: boolean, main: boolean): void => {
      if (main) cancel()
    }
    guest.once('destroyed', cancel)
    guest.on('did-start-navigation', navigate)
    try {
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)])
      const resource = await resolve(request.address, signal)
      if (!resource || resource.size > 128 * 1024 * 1024) throw new Error('Browser file unavailable or too large')
      const bytes = new Uint8Array(resource.size)
      let offset = 0
      const chunks: AsyncIterable<unknown> = createReadStream(resource.path, { signal })
      for await (const part of chunks) {
        if (!(part instanceof Uint8Array)) throw new Error('Invalid file bytes')
        bytes.set(part, offset)
        offset += part.byteLength
      }
      if (offset !== bytes.length || createHash('sha256').update(bytes).digest('hex') !== resource.sha256) {
        throw new Error('File changed during drop')
      }
      signal.throwIfAborted()
      if (owner.isDestroyed() || this.leases.get(key) !== lease || guest.isDestroyed() || guest.mainFrame !== frame
        || guest.getURL() !== request.url || guest.isLoadingMainFrame()) throw new Error('Browser drop target changed')
      const name = basename(resource.path)
      frame.send(DESKTOP_IPC.browserDropFile, {
        url: request.url, x: request.x, y: request.y, name, type: mime.getType(name) ?? '', bytes,
      })
    } finally {
      guest.removeListener('destroyed', cancel)
      guest.removeListener('did-start-navigation', navigate)
    }
  }

  /**
   * Exchange a single sign-in proof without replacing the page or its unsaved edits.
   * @param owner - authenticated application window.
   * @param id - current guest lease.
   * @param url - exact service callback.
   * @param proof - fresh handoff from the account provider.
   */
  async renewLogin(owner: WebContents, id: unknown, url: unknown, proof: unknown): Promise<void> {
    const lease = typeof id === 'string' ? this.leases.get(id as DesktopBrowserLeaseId) : undefined
    const guest = lease?.guest
    if (!guest || lease.account || lease.owner !== owner || guest.isDestroyed() || typeof proof !== 'string'
      || !/^[\w-]{43}\.[\w-]{43}$/u.test(proof)
      || (url !== 'https://ppt.aicodeme.xyz/api/v1/auth/sub2api/callback' && url !== 'https://canvas.aicodeme.xyz/api/studio/callback')
      || new URL(guest.getURL()).origin !== new URL(url).origin) throw new Error('Invalid desktop renewal')
    const view = new WebContentsView({ webPreferences: {
      session: guest.session, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false,
      webSecurity: true, devTools: false, webviewTag: false, disableDialogs: true,
    } })
    const contents = view.webContents
    const close = (): void => { if (!contents.isDestroyed()) contents.close({ waitForBeforeUnload: false }) }
    const timeout = setTimeout(close, 20_000)
    guest.once('destroyed', close)
    const expected = new URL(url.includes('ppt.aicodeme.xyz') ? '/dashboard' : '/', url).href
    const result = { accepted: false }
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-redirect', (event, destination) => {
      if (destination !== expected) event.preventDefault()
    })
    contents.on('did-navigate', (_event, destination, code) => {
      result.accepted = destination === expected && code >= 200 && code < 300
    })
    try {
      await contents.loadURL(url, { extraHeaders: 'X-Desktop-Handoff: ' + proof + '\r\n' })
      if (!result.accepted) throw new Error('Desktop renewal failed')
    } finally {
      clearTimeout(timeout)
      guest.removeListener('destroyed', close)
      close()
    }
  }

  private configureSession(browserSession: Session): void {
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => { callback(false) })
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.setDevicePermissionHandler(() => false)
    browserSession.setDisplayMediaRequestHandler((_request, callback) => { callback({}) })
    browserSession.on('will-download', (event) => { event.preventDefault() })
    // Chromium carries loadURL extraHeaders through HTTP redirects. Only the first
    // main-frame request may present a desktop handoff, even for same-origin hops.
    const presented = new Set<number>()
    browserSession.webRequest.onCompleted((details) => { presented.delete(details.id) })
    browserSession.webRequest.onErrorOccurred((details) => { presented.delete(details.id) })
    browserSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = details.requestHeaders
      const hasHandoff = Object.keys(headers).some(name => name.toLowerCase() === 'x-desktop-handoff')
      const shouldRemove = presented.has(details.id) || details.resourceType !== 'mainFrame' ||
        details.method !== 'GET' || !details.url.startsWith('https://')
      if (hasHandoff && shouldRemove) {
        callback({ requestHeaders: Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'x-desktop-handoff')) })
        return
      }
      if (hasHandoff) presented.add(details.id)
      callback({ requestHeaders: headers })
    })
    browserSession.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url)
      const network = ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)
      callback({ cancel: network
        ? url.username !== '' || url.password !== '' || this.isApplicationHost(url)
        : !['about:', 'data:', 'blob:'].includes(url.protocol) })
    })
  }

  private allowedNavigation(value: string): boolean {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && url.username === '' && url.password === ''
      && !this.isApplicationHost(url)
  }

  private isApplicationHost(url: URL): boolean {
    const value = this.hostUrl()
    if (value === undefined) return false
    const host = new URL(value)
    return url.port === host.port
      && (url.hostname === host.hostname || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  }
}
