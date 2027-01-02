/** Desktop-only, one-use authorizations for read-only cloud pages in the sidebar. */
import { z } from 'zod'
import type { Session, WebContents } from 'electron'

const grantSchema = z.strictObject({
  id: z.string().regex(/^[\w-]{43}$/u),
  url: z.string().regex(/^https:\/\/(?:hkcode\.aicodeme\.xyz|code\.aicodeme\.(?:xyz|cn))\/(?:usage|model-plaza\?embedded=1)$/u),
  token: z.string().min(1).max(16_384).regex(/^[\x21-\x7e]+$/u),
  userId: z.number().int().positive(),
})
type Grant = z.infer<typeof grantSchema>
const reads = new Set([
  '/api/v1/auth/me', '/api/v1/model-plaza', '/api/v1/keys/options', '/api/v1/groups/available',
  '/api/v1/groups/rates', '/api/v1/usage', '/api/v1/usage/stats', '/api/v1/usage/errors',
  '/api/v1/usage/dashboard/models', '/api/v1/usage/dashboard/snapshot-v2',
  '/api/v1/announcements', '/api/v1/subscriptions/active',
])

/** Pending grants never enter the browser session's persistent storage. */
export class AccountBrowser {
  private readonly pending = new Map<string, { grant: Grant; expiresAt: number; timer: NodeJS.Timeout }>()
  private lifetime = new AbortController()
  private generation = 0

  /** Host-owned private channel. An obsolete Host can neither grant nor revoke a new Host's pages. */
  readonly channel = {
    attach: (child: { readonly connected: boolean }, host: { stopping(): boolean; fail(error: Error): void }) => {
      this.reset()
      const generation = ++this.generation
      return (message: unknown): boolean => {
        if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'account-browser') return false
        if (generation !== this.generation || host.stopping() || !child.connected) return true
        const parsed = grantSchema.nullable().safeParse('grant' in message ? message.grant : undefined)
        if (!parsed.success) {
          this.reset()
          host.fail(new Error('Invalid desktop account browser authorization'))
          return true
        }
        const grant = parsed.data
        if (!grant) { this.reset(); return true }
        const timer = setTimeout(() => this.pending.delete(grant.id), 30_000)
        timer.unref()
        clearTimeout(this.pending.get(grant.id)?.timer)
        this.pending.set(grant.id, { grant, timer, expiresAt: Date.now() + 30_000 })
        return true
      }
    },
  }

  /** Drop pending grants and close all guests for the previous identity. */
  reset(): void {
    for (const { timer } of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
    this.lifetime.abort()
    this.lifetime = new AbortController()
  }

  /**
   * @param id - Single-use id forwarded by the application renderer.
   * @returns The credential bound to this isolated guest, or throws before allocating a partition.
   */
  consume(id: unknown): AccountGuest {
    const entry = typeof id === 'string' ? this.pending.get(id) : undefined
    if (!entry || Date.now() >= entry.expiresAt) throw new Error('Account browser authorization unavailable')
    clearTimeout(entry.timer)
    this.pending.delete(entry.grant.id)
    return new AccountGuest(entry.grant, this.lifetime.signal)
  }
}

/** Each guest gets its own ephemeral session. The page receives only a non-secret placeholder. */
export class AccountGuest {
  private token: string | undefined
  private readonly origin: string
  private readonly path: string
  readonly argument: string

  constructor(grant: Grant, readonly signal: AbortSignal) {
    const url = new URL(grant.url)
    this.origin = url.origin
    this.path = url.pathname
    this.token = grant.token
    this.argument = '--dsh-account-page=' + JSON.stringify({ url: grant.url, userId: grant.userId })
  }

  /** Remove the credential before releasing or closing the webview. */
  dispose(): void { this.token = undefined }

  /**
   * @param session - Unique in-memory Chromium partition for this reservation.
   * @param current - Current guest bound to the reservation, absent before attachment or after revocation.
   */
  bind(session: { webRequest: Pick<Session['webRequest'], 'onBeforeRequest' | 'onBeforeSendHeaders' | 'onCompleted' | 'onErrorOccurred'> },
    current: () => Pick<WebContents, 'id' | 'getURL' | 'isDestroyed'> | undefined): void {
    session.webRequest.onBeforeRequest((details, callback) => {
      if (details.url.startsWith('about:blank#')) { callback({}); return }
      const url = new URL(details.url)
      const allowed = url.protocol === 'https:' && url.origin === this.origin && !url.username && !url.password && details.method === 'GET'
        && (details.resourceType !== 'mainFrame' || url.pathname === this.path)
        && details.resourceType !== 'subFrame'
        && (!url.pathname.startsWith('/api/') || reads.has(url.pathname)
          || url.pathname === '/api/v1/settings/public' || url.pathname === '/api/v1/public/media/catalog'
          || (details.resourceType === 'image' && /^\/api\/v1\/settings\/logo\/[a-f0-9]{64}\.png$/u.test(url.pathname)))
      callback({ cancel: !this.token || this.signal.aborted || !allowed })
    })
    const authenticated = new Set<number>()
    session.webRequest.onCompleted((details) => { authenticated.delete(details.id) })
    session.webRequest.onErrorOccurred((details) => { authenticated.delete(details.id) })
    session.webRequest.onBeforeSendHeaders((details, callback) => {
      if (!this.token || this.signal.aborted || authenticated.has(details.id)) { callback({ cancel: true }); return }
      const url = new URL(details.url)
      const headers = Object.fromEntries(Object.entries(details.requestHeaders).filter(([key]) => key.toLowerCase() !== 'authorization'))
      const guest = current()
      const authorized = guest && !guest.isDestroyed() && guest.id === details.webContentsId
        && details.resourceType === 'xhr' && details.method === 'GET'
        && details.initiatorOrigin === this.origin && url.origin === this.origin && reads.has(url.pathname)
        && Object.entries(details.requestHeaders).some(([key, value]) => key.toLowerCase() === 'authorization' && value === 'Bearer desktop-account')
      if (authorized) {
        const document = URL.parse(guest.getURL())
        if (document?.origin === this.origin && document.pathname === this.path) {
          headers.Authorization = 'Bearer ' + this.token
          authenticated.add(details.id)
        }
      }
      callback({ requestHeaders: headers })
    })
  }
}
