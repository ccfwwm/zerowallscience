/** One in-flight read per Zotero endpoint. Rebinding a Host invalidates its earlier answers. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'

type Reader<T> = () => Promise<RemoteResult<T>>
interface Snapshot<T> {
  readonly loading: boolean
  readonly data?: T
  readonly error?: string
}

/**
 * Bind the painted status and the live result to the same endpoint.
 * @param read - Current Host reader, absent while disconnected.
 * @param initial - First paint, which may contain data cached by the previous mount.
 * @param project - Convert a successful Host result into displayed status.
 * @returns Current status, whether the active reader answered and an action to refresh it.
 */
export function useStatusRead<T>(
  read: Reader<T> | undefined,
  initial: Snapshot<T>,
  project: (value: T) => Snapshot<T>,
) {
  const source = useMemo(() => ({ read }), [read])
  const [view, setView] = useState(() => ({ source, state: initial, settled: false }))
  const owner = useRef<{ source: typeof source; pending: boolean } | undefined>(undefined)
  useEffect(() => {
    owner.current = { source, pending: false }
    return () => {
      owner.current = undefined
    }
  }, [source])

  const refresh = useCallback(async (): Promise<void> => {
    const current = owner.current
    if (!source.read || !current || current.source !== source || current.pending) return
    current.pending = true
    setView(previous => previous.source === source
      ? { ...previous, state: { ...previous.state, loading: true } }
      : { source, state: { loading: true }, settled: false })
    try {
      const result = await source.read()
      if (owner.current !== current) return
      const state = result.ok ? project(result.value) : { loading: false, error: result.error.message }
      setView({ source, state, settled: true })
    } catch (error) {
      if (owner.current !== current) return
      const message = error instanceof Error ? error.message : String(error)
      setView({ source, state: { loading: false, error: message }, settled: true })
    } finally {
      current.pending = false
    }
  }, [source, project])

  // Suppress a previous library's data before effects start the replacement read.
  const state: Snapshot<T> = view.source === source ? view.state : { loading: false }
  return { state, settled: view.source === source && view.settled, refresh }
}
