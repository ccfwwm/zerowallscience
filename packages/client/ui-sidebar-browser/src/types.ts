/** Type-only Electron bridge declarations shared by the desktop shell and browser provider. */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Main-issued identity of one guest reservation. */
export type DesktopBrowserLeaseId = Branded<'DesktopBrowserLeaseId'>

/** A guest's approved, process-local storage partition. */
export interface DesktopBrowserReservation {
  readonly lease: DesktopBrowserLeaseId
  readonly partition: string
}

/** Main-approved request to open an HTTP(S) page from an existing guest. */
export interface DesktopBrowserOpenRequest {
  readonly lease: DesktopBrowserLeaseId
  readonly url: string
}

/** Origin-scoped operations; no Electron objects or arbitrary IPC cross this interface. */
export interface DesktopBrowserBridge {
  /**
   * @param workspace - resolved storage account.
   * @param grant - single-use local grant for a private guest, omitted for ordinary pages.
   * @returns one approved guest reservation.
   */
  acquire(workspace: string, grant?: string): Promise<DesktopBrowserReservation>
  /** @param lease - the caller's reservation. @returns after its guest has been destroyed. */
  release(lease: DesktopBrowserLeaseId): Promise<void>
  /**
   * @param lease - active guest.
   * @param request - session file address, observed URL and fractional position in the page.
   * @returns after delivery to the current guest document.
   */
  dropFile?(lease: DesktopBrowserLeaseId, request: { address: string; url: string; x: number; y: number }): Promise<void>
  /**
   * @param lease - account guest.
   * @param url - approved callback.
   * @param proof - one-time credential.
   * @returns after the session cookie is renewed.
   */
  renewLogin?(lease: DesktopBrowserLeaseId, url: string, proof: string): Promise<void>
  /** @param lease - originating guest. @param listener - approved URL consumer. @returns unsubscribe callback. */
  onOpenRequested(lease: DesktopBrowserLeaseId, listener: (url: string) => void): () => void
}
