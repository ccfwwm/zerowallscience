import { randomUUID } from '@deepseek-ai/dsh-util-crypto'

/** One-use credentials are requested only while a signed-in page is mounted. */
export interface DesktopRenewal {
  readonly expiresAt: number
  /** @returns a fresh handoff and the next server session deadline. */
  issue(): Promise<{ url: string; proof: string; expiresAt?: number }>
}

/**
 * Each sign-in owns a separate in-memory cookie partition. Only the navigation ID
 * enters tab state. The credential is removed on first use, expiry or sign-out.
 */
export class DesktopLaunches {
  private readonly pending = new Map<string, {
    proof: string | undefined
    grant: string | undefined
    expires: number
    renewal: DesktopRenewal | undefined
    timer: ReturnType<typeof setTimeout>
  }>()
  private readonly renewals = new Map<string, {
    senders: Set<(proof: string) => Promise<void>>
    timer: ReturnType<typeof setTimeout> | undefined
  }>()
  private lifetime = new AbortController()
  private partition = randomUUID()

  /**
   * Keep a sign-in proof in memory for up to 30 seconds.
   * @param address - HTTPS callback without credentials, query or fragment.
   * @param proof - One-time code and state issued for this callback.
   * @param renewal - optional same-account credential provider.
   * @returns Callback URL with a random navigation ID in its fragment.
   */
  prepare(address: string, proof: string, renewal?: DesktopRenewal): string {
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search ||
        !/^[\w-]{43}\.[\w-]{43}$/u.test(proof)) throw new Error('Invalid desktop launch')
    return this.queue(url, proof, renewal)
  }

  /**
   * Keep a single-use guest reservation separate from network headers and tab state.
   * @param address - HTTPS page for the guest.
   * @param grant - Opaque id issued to the desktop main process.
   * @returns A navigation address containing only a random fragment.
   */
  preparePrivate(address: string, grant: string): string {
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || !/^[\w-]{43}$/u.test(grant)) {
      throw new Error('Invalid private browser page')
    }
    return this.queue(url, undefined, undefined, grant)
  }

  private queue(url: URL, proof?: string, renewal?: DesktopRenewal, grant?: string): string {
    url.hash = randomUUID()
    const target = url.href
    const timer = setTimeout(() => { this.pending.delete(target) }, 30_000)
    this.pending.set(target, { proof, grant, renewal, expires: Date.now() + 30_000, timer })
    return target
  }

  /**
   * Look up the account session without consuming its sign-in proof.
   * @param url - Navigation URL returned by prepare.
   * @returns The account's cookie partition and cancellation signal for a pending launch.
   */
  scope(url: string): {
    grant: string | undefined
    partition: string
    signal: AbortSignal
    renewal: DesktopRenewal | undefined
  } | undefined {
    const request = this.pending.get(url)
    if (!request) return undefined
    return { grant: request.grant, partition: this.partition, signal: this.lifetime.signal, renewal: request.renewal }
  }

  /**
   * Share renewal across tabs in the same storage partition without navigating them.
   * @param partition - approved guest storage partition.
   * @param url - original HTTPS callback.
   * @param renewal - same-account credential provider.
   * @param signal - guest lifetime.
   * @param send - exchange a fresh proof in this guest's partition.
   */
  watch(partition: string, url: string, renewal: DesktopRenewal, signal: AbortSignal, send: (proof: string) => Promise<void>): void {
    if (signal.aborted) return
    const key = partition + ':' + url
    const existing = this.renewals.get(key)
    const entry = existing ?? { senders: new Set<(proof: string) => Promise<void>>(), timer: undefined }
    const deliver = (proof: string): Promise<void> => send(proof)
    entry.senders.add(deliver)
    signal.addEventListener('abort', () => {
      entry.senders.delete(deliver)
      if (!entry.senders.size) {
        clearTimeout(entry.timer)
        if (this.renewals.get(key) === entry) this.renewals.delete(key)
      }
    }, { once: true })
    if (existing) return
    this.renewals.set(key, entry)
    const schedule = (deadline: number): void => {
      if (this.renewals.get(key) !== entry) return
      const delay = Math.min(2_147_483_647, Math.max(15_000, deadline - Date.now() - 90_000))
      entry.timer = setTimeout(() => { void refresh() }, delay)
    }
    const refresh = async (): Promise<void> => {
      if (this.renewals.get(key) !== entry) return
      try {
        const next = await renewal.issue()
        const sender = entry.senders.values().next().value
        if (!sender || this.renewals.get(key) !== entry) return
        if (next.url !== url || !next.expiresAt || next.expiresAt <= Date.now()) throw new Error('Invalid account renewal')
        await sender(next.proof)
        schedule(next.expiresAt)
      } catch (_error) {
        // Keep the live editor intact during a network outage.
        if (this.renewals.get(key) === entry) entry.timer = setTimeout(() => { void refresh() }, 30_000)
      }
    }
    schedule(renewal.expiresAt)
  }

  /**
   * Remove the pending request before starting navigation.
   * @param url - Navigation URL returned by prepare.
   * @returns The proof once, or undefined for an unknown, expired or consumed request.
   */
  consume(url: string): string | undefined {
    const request = this.pending.get(url)
    if (!request) return undefined
    this.pending.delete(url)
    clearTimeout(request.timer)
    if (request.expires > Date.now()) return request.proof
    return undefined
  }

  /** End the previous account's guests, drop pending proofs and start a fresh partition. */
  reset(): void {
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.partition = randomUUID()
    for (const entry of this.pending.values()) clearTimeout(entry.timer)
    this.pending.clear()
    for (const entry of this.renewals.values()) clearTimeout(entry.timer)
    this.renewals.clear()
  }
}
