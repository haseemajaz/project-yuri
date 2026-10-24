/**
 * When a grouped approval card's "Allow all" / "Reject all" may be pressed, and for which ids.
 * A bulk answer covers ONLY rows the user has seen: the buttons wait until the list fits or was
 * scrolled to its end, and a row that joins the group takes a fresh snapshot and switches them
 * off for a moment, so a click aimed at the old list never approves the new row.
 */

/** How long the bulk buttons stay off after the card appears or a row joins it. */
export const BULK_COOLDOWN_MS = 750

export interface BulkGate {
  /** The rows a bulk answer covers: exactly what was listed when the gate last changed. */
  ids: string[]
  /** When the membership last grew (or the card appeared). */
  changedAt: number
  /** The whole list has been in view (it fitted, or was scrolled to its end) since then. */
  seenAll: boolean
}

export interface ListView {
  /** The list is taller than its box. */
  overflows: boolean
  /** Scrolled to (within a pixel or two of) its end. */
  atEnd: boolean
}

export function initialGate(ids: readonly string[], now: number): BulkGate {
  return { ids: [...ids], changedAt: now, seenAll: false }
}

/** The group's rows now. A new row restarts everything; a resolved row only shrinks the snapshot. */
export function nextGate(g: BulkGate, ids: readonly string[], now: number): BulkGate {
  const had = new Set(g.ids)
  if (ids.some((id) => !had.has(id))) return initialGate(ids, now)
  if (ids.length === g.ids.length) return g
  return { ...g, ids: [...ids] }
}

/** What the list looks like now (on layout, resize and scroll). Seeing the end is never taken back. */
export function noteView(g: BulkGate, v: ListView): BulkGate {
  if (g.seenAll || (v.overflows && !v.atEnd)) return g
  return { ...g, seenAll: true }
}

export function bulkEnabled(g: BulkGate, now: number, cooldownMs = BULK_COOLDOWN_MS): boolean {
  return g.seenAll && now - g.changedAt >= cooldownMs && g.ids.length > 0
}

/** Measures a scrolling list element. */
export function viewOf(el: HTMLElement | null): ListView {
  if (!el) return { overflows: false, atEnd: true }
  const overflows = el.scrollHeight > el.clientHeight + 1
  return { overflows, atEnd: el.scrollTop + el.clientHeight >= el.scrollHeight - 2 }
}
