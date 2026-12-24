import { randomUUID } from '@deepseek-ai/dsh-util-crypto'

/**
 * Each sign-in owns a separate in-memory cookie partition. Only the navigation ID
 * enters tab state. The credential is removed on first use, expiry or sign-out.
 */
export class DesktopLaunches {
  private readonly pending = new Map<string, { proof: string; expires: number; timer: ReturnType<typeof setTimeout> }>()
  private lifetime = new AbortController()
  private partition = randomUUID()

  /**
   * Keep a sign-in proof in memory for up to 30 seconds.
   * @param address - HTTPS callback without credentials, query or fragment.
   * @param proof - One-time code and state issued for this callback.
   * @returns Callback URL with a random navigation ID in its fragment.
   */
  prepare(address: string, proof: string): string {
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search ||
        !/^[\w-]{43}\.[\w-]{43}$/u.test(proof)) throw new Error('Invalid desktop launch')
    url.hash = randomUUID()
    const target = url.href
    const timer = setTimeout(() => { this.pending.delete(target) }, 30_000)
    this.pending.set(target, { proof, expires: Date.now() + 30_000, timer })
    return target
  }

  /**
   * Look up the account session without consuming its sign-in proof.
   * @param url - Navigation URL returned by prepare.
   * @returns The account's cookie partition and cancellation signal for a pending launch.
   */
  scope(url: string): { partition: string; signal: AbortSignal } | undefined {
    if (!this.pending.has(url)) return undefined
    return { partition: this.partition, signal: this.lifetime.signal }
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
  }
}
