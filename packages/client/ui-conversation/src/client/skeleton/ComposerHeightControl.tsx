import { useLayoutEffect, useRef, type RefObject } from 'react'
import css from './InputBar.module.css'

const HEIGHT_KEY = 'dsh.conversation.inputHeight'

/**
 * Resize only the draft scrollport, retaining the transcript and its scroll position.
 * @param props - Composer elements and localized separator label.
 * @returns A pointer- and keyboard-accessible height separator.
 */
export function ComposerHeightControl({ card, scroll, label }: {
  card: RefObject<HTMLDivElement | null>
  scroll: RefObject<HTMLDivElement | null>
  label: string
}) {
  const drag = useRef<{ pointerId: number; origin: number; height: number; next: number } | null>(null)
  const frame = useRef<number | null>(null)
  const apply = (height: number | null): number | undefined => {
    const element = scroll.current
    const parent = card.current
    if (element === null || parent === null) return
    if (height === null) { element.style.removeProperty('height'); element.style.removeProperty('max-height'); return }
    const workspace = parent.closest<HTMLElement>('[data-conversation-content]')
    const chrome = Math.max(0, parent.offsetHeight - element.offsetHeight)
    const maximum = Math.max(48, (workspace?.clientHeight || window.innerHeight) * 0.55 - chrome)
    element.style.maxHeight = `${maximum}px`
    const clamped = Math.max(48, Math.min(height, Math.floor(maximum)))
    element.style.height = `${clamped}px`
    return clamped
  }
  const restore = (): void => {
    const saved = Number(localStorage.getItem(HEIGHT_KEY))
    apply(Number.isFinite(saved) && saved > 0 ? saved : null)
  }
  const cancelFrame = (): void => {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null
  }
  const finish = (commit: boolean): void => {
    const state = drag.current
    if (state === null) return
    cancelFrame()
    drag.current = null
    if (commit && state.next !== state.height) {
      const clamped = apply(state.next)
      if (clamped !== undefined) localStorage.setItem(HEIGHT_KEY, String(clamped))
    }
    restore()
  }
  useLayoutEffect(() => {
    restore()
    const workspace = card.current?.closest('[data-conversation-content]')
    const observer = new ResizeObserver(() => { if (drag.current === null) restore() })
    if (workspace) observer.observe(workspace)
    return () => { observer.disconnect(); cancelFrame() }
  }, [card, scroll])
  const reset = (): void => { localStorage.removeItem(HEIGHT_KEY); restore() }
  return <div
    className={css.heightHandle}
    data-composer-height-handle=""
    role="separator"
    aria-orientation="horizontal"
    aria-label={label}
    tabIndex={0}
    onClick={(event) => { event.stopPropagation() }}
    onDoubleClick={reset}
    onKeyDown={(event) => {
      if (event.key === 'Home') { event.preventDefault(); reset(); return }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      const height = (scroll.current?.offsetHeight ?? 48) + (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 40 : 8)
      const clamped = apply(height)
      if (clamped !== undefined) localStorage.setItem(HEIGHT_KEY, String(clamped))
    }}
    onPointerDown={(event) => {
      if (event.button !== 0 || drag.current !== null) return
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.setPointerCapture(event.pointerId)
      const height = scroll.current?.offsetHeight ?? 48
      drag.current = { pointerId: event.pointerId, origin: event.clientY, height, next: height }
    }}
    onPointerMove={(event) => {
      const state = drag.current
      if (state === null || state.pointerId !== event.pointerId) return
      state.next = state.height + state.origin - event.clientY
      frame.current ??= requestAnimationFrame(() => {
        frame.current = null
        if (drag.current !== null) apply(drag.current.next)
      })
    }}
    onPointerUp={(event) => {
      if (drag.current?.pointerId !== event.pointerId) return
      drag.current.next = drag.current.height + drag.current.origin - event.clientY
      finish(true)
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    }}
    onPointerCancel={(event) => { if (drag.current?.pointerId === event.pointerId) finish(false) }}
    onLostPointerCapture={(event) => { if (drag.current?.pointerId === event.pointerId) finish(false) }}
  />
}
