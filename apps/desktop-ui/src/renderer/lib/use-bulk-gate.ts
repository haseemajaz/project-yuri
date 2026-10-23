import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BULK_COOLDOWN_MS, bulkEnabled, initialGate, nextGate, noteView, viewOf } from './bulk-gate'

/**
 * The bulk-answer gate for one grouped approval card (pure rules in bulk-gate.ts). Attach
 * `listRef` and `onScroll` to the scrolling list; `enabled` and `ids` drive the bulk buttons.
 */
export function useBulkGate<T extends HTMLElement>(ids: readonly string[]) {
  const listRef = useRef<T>(null)
  const [gate, setGate] = useState(() => initialGate(ids, Date.now()))
  const [, rerender] = useState(0)
  const key = ids.join('\n')

  // Membership first, then what the list looks like with those rows — both before paint.
  useLayoutEffect(() => {
    setGate((g) => noteView(nextGate(g, ids, Date.now()), viewOf(listRef.current)))
  }, [key])

  // The list's box can change without a scroll (window resize, a row's text wrapping).
  useEffect(() => {
    const el = listRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setGate((g) => noteView(g, viewOf(el))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Re-render when the cooldown ends, so the buttons switch on by themselves.
  useEffect(() => {
    const left = gate.changedAt + BULK_COOLDOWN_MS - Date.now()
    if (left <= 0) return
    const t = setTimeout(() => rerender((n) => n + 1), left + 10)
    return () => clearTimeout(t)
  }, [gate.changedAt])

  const onScroll = useCallback(() => setGate((g) => noteView(g, viewOf(listRef.current))), [])
  const enabled = bulkEnabled(gate, Date.now())
  // Why the bulk buttons are off, for the visible hint they point aria-describedby at.
  const hint = !gate.seenAll ? 'Scroll to see them all' : !enabled ? 'The list just changed — check it' : null
  return { listRef, onScroll, ids: gate.ids, enabled, seenAll: gate.seenAll, hint }
}
