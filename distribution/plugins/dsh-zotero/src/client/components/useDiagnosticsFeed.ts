/**
 * The diagnostics card's live feed over the `zotero/diagnostics` snapshot
 * endpoint. Polling lives here rather than in the card so the interval, the
 * visibility check, and the in-flight guard have one owner.
 *
 * @module dsh-zotero/client/useDiagnosticsFeed
 */

import { useEffect } from 'react'
import { useStatusRead } from './useStatusRead.ts'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ZoteroDiagnosticsView } from '../../contract.ts'

export interface DiagnosticsFeedState {
  readonly loading: boolean
  readonly data?: ZoteroDiagnosticsView
  readonly error?: string
}

interface UseDiagnosticsFeedOptions {
  /** Poll period while the panel is visible, in milliseconds. */
  readonly pollMs?: number
}

interface UseDiagnosticsFeedReturn {
  readonly state: DiagnosticsFeedState
  readonly refresh: () => Promise<void>
}

/** Default poll period in milliseconds: two seconds trails a reproduced failure without loading the endpoint. */
const DEFAULT_POLL_MS = 2000

function readDiagnostics(data: ZoteroDiagnosticsView): DiagnosticsFeedState {
  return { loading: false, data }
}

/**
 * Read diagnostics on opening and poll while the document is visible.
 * @param diagnostics - Current Host diagnostics reader.
 * @param options - Optional polling interval.
 * @returns Latest diagnostics and an explicit refresh action.
 */
export function useDiagnosticsFeed(
  diagnostics?: () => Promise<RemoteResult<ZoteroDiagnosticsView>>,
  options?: UseDiagnosticsFeedOptions,
): UseDiagnosticsFeedReturn {
  const { state, refresh } = useStatusRead(diagnostics, { loading: diagnostics !== undefined }, readDiagnostics)

  useEffect(() => {
    if (!diagnostics) return
    void refresh()
    const pollMs = options?.pollMs ?? DEFAULT_POLL_MS
    const tick = (): void => {
      if (document.visibilityState === 'visible') void refresh()
    }
    const onVisibility = (): void => {
      // Returning to the panel should not wait out the interval.
      if (document.visibilityState === 'visible') void refresh()
    }
    const interval = setInterval(tick, pollMs)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [diagnostics, options?.pollMs, refresh])

  return { state, refresh }
}
