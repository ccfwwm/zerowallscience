/**
 * The shared live-probe hook behind the `/zotero` command card and the
 * plugin-detail status card. Both read the same `zoteroStatus` endpoint and
 * neither may stack calls on it, so the in-flight and unmount guards live here
 * rather than in each caller.
 *
 * @module dsh-zotero/client/useZoteroProbe
 */

import { useEffect } from 'react'
import { useStatusRead } from './useStatusRead.ts'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ZoteroStatusView } from '../../contract.ts'

interface ZoteroProbeState {
  readonly loading: boolean
  readonly data?: ZoteroStatusView
  readonly error?: string
}

interface UseZoteroProbeOptions {
  readonly initialAutoRun?: boolean
  readonly initialData?: ZoteroStatusView
}

interface UseZoteroProbeReturn {
  readonly state: ZoteroProbeState
  /**
   * Whether this mount's probe has answered, successfully or not. Callers that
   * gate side effects on connectivity wait for it: a cached seed only paints.
   */
  readonly settled: boolean
  readonly runProbe: () => Promise<void>
}

/** The single derivation of a probe answer, used by the seed and the answer. */
function probeStateOf(status: ZoteroStatusView): ZoteroProbeState {
  return {
    loading: false,
    data: status,
    error: status.connected ? undefined : status.diagnosis,
  }
}

/**
 * Check Zotero connectivity without treating cached data as a live confirmation.
 * @param probe - Current Host status reader.
 * @param options - Optional cached status and whether to check on connection.
 * @returns Latest status and an explicit recheck action.
 */
export function useZoteroProbe(
  probe?: () => Promise<RemoteResult<ZoteroStatusView>>,
  options?: UseZoteroProbeOptions,
): UseZoteroProbeReturn {
  const initial = options?.initialData && probe
    ? probeStateOf(options.initialData)
    : { loading: options?.initialAutoRun === true && probe !== undefined }
  const { state, settled, refresh: runProbe } = useStatusRead(probe, initial, probeStateOf)

  useEffect(() => {
    if (options?.initialAutoRun && probe) {
      void runProbe()
    }
  }, [options?.initialAutoRun, probe, runProbe])

  return { state, settled, runProbe }
}
