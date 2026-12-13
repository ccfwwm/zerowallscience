/** Electron-native inactivity deadlines for updater checks, full downloads, and blockmap requests. */
import type { DesktopUpdateIndex } from '../../signed-update-index.ts'
import { downloadInstaller } from '../../resumable-installer.ts'
import { ElectronHttpExecutor, getNetSession } from 'electron-updater/out/electronHttpExecutor.js'
import type { ClientRequest, IncomingMessage } from 'electron'

/** Retains electron-updater transport and proxy handling while bounding silent connections. */
export class DesktopUpdateHttpExecutor extends ElectronHttpExecutor {
  /**
   * @param idleTimeoutMs - Maximum silence before headers or between response chunks, not a total download deadline.
   * @param requestInstaller - Download via the updater's isolated Electron session.
   * @param proxyLogin - Existing updater login event forwarding.
   */
  constructor(private readonly idleTimeoutMs: number, proxyLogin?: ConstructorParameters<typeof ElectronHttpExecutor>[0],
    private readonly requestInstaller: (source: string, init: RequestInit) => Promise<Response>
      = (source, init) => getNetSession().fetch(source, init)) {
    super(proxyLogin)
    if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs < 1000 || idleTimeoutMs > 2_147_483_647) {
      throw new Error('desktop update: HTTP idle timeout must be an integer from 1000 through 2147483647')
    }
  }

  /** Metadata supplied only by the signed release provider. */
  installer?: () => DesktopUpdateIndex['installer'] | undefined

  override async download(url: URL, destination: string, options: Parameters<ElectronHttpExecutor['download']>[2]): Promise<string> {
    const installer = this.installer?.()
    if (!installer || (installer.url !== url.href && installer.mirror !== url.href)) {
      return super.download(url, destination, options)
    }
    if (installer.sha512 !== options.sha512) throw new Error('Installer metadata changed before download')
    const controller = new AbortController()
    const cancel = (): void => controller.abort()
    const token = options.cancellationToken
    token.once('cancel', cancel)
    if (token.cancelled) cancel()
    let previous = 0
    let last = Date.now()
    try {
      return await downloadInstaller(installer, destination, {
        signal: controller.signal, idleMs: this.idleTimeoutMs,
        request: this.requestInstaller,
        progress(transferred) {
          const now = Date.now()
          if (now - last < 250 && transferred < installer.bytes) return
          const delta = Math.max(0, transferred - previous)
          options.onProgress?.({ total: installer.bytes, transferred, delta, percent: 100 * transferred / installer.bytes,
            bytesPerSecond: delta * 1000 / Math.max(1, now - last) })
          last = now
          previous = transferred
        },
      })
    } finally {
      token.off('cancel', cancel)
    }
  }

  override addErrorAndTimeoutHandlers(request: ClientRequest, reject: (error: Error) => void): void {
    // The upstream socket timer is for Node HTTP; Electron ClientRequest has response/close events instead.
    super.addErrorAndTimeoutHandlers(request, reject, this.idleTimeoutMs)
    let response: IncomingMessage | undefined
    let timer: ReturnType<typeof setTimeout>
    const stop = (): void => {
      clearTimeout(timer)
      request.off('response', onResponse)
      request.off('abort', stop)
      request.off('error', stop)
      response?.off('data', refresh)
      response?.off('end', stop)
      response?.off('error', stop)
    }
    const refresh = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        stop()
        reject(Object.assign(new Error('Desktop update connection timed out'), { code: 'ETIMEDOUT' }))
        request.abort()
      }, this.idleTimeoutMs)
    }
    const onResponse = (incoming: IncomingMessage): void => {
      response = incoming
      response.on('data', refresh)
      response.once('end', stop)
      response.once('error', stop)
      refresh()
    }
    request.once('response', onResponse)
    // Electron 44 can emit writable close after finish, before response headers arrive.
    request.once('abort', stop)
    request.once('error', stop)
    refresh()
  }
}
