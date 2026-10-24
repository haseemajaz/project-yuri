import type { RoutineViewUI } from '../../stores/routines'

export const DEFAULT_QUICK_ACTIONS = ['Brief me', 'What did I miss?', 'Plan my afternoon']
const MAX_ACTIONS = 6

/** Stored chips (or the defaults), plus "Run <first enabled routine>"; de-duplicated, capped. */
export function quickActions(stored: string[] | null, routines: RoutineViewUI[]): string[] {
  const list = [...(stored ?? DEFAULT_QUICK_ACTIONS)]
  const first = routines.find((r) => r.enabled)
  if (first) list.push(`Run ${first.name}`)
  return [...new Set(list)].slice(0, MAX_ACTIONS)
}

/** At most this many stored chips, so the "Run <routine>" chip always fits under the cap. */
export const MAX_STORED_ACTIONS = MAX_ACTIONS - 1
const MAX_ACTION_LENGTH = 60

/** The stored list from localStorage, or null when it is missing or not a list of strings. */
export function parseStoredActions(raw: string | null): string[] | null {
  if (!raw) return null
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null
  } catch {
    return null
  }
}

/** `stored` (or the defaults) plus `text`; null when it is empty, already there, or the list is full. */
export function addAction(stored: string[] | null, text: string): string[] | null {
  const list = stored ?? DEFAULT_QUICK_ACTIONS
  const t = text.trim().slice(0, MAX_ACTION_LENGTH)
  if (!t || list.includes(t) || list.length >= MAX_STORED_ACTIONS) return null
  return [...list, t]
}

/** A chip the user added themselves (not a default, not the Run chip): only these can be removed. */
export function isCustomAction(stored: string[] | null, text: string): boolean {
  return !!stored && stored.includes(text) && !DEFAULT_QUICK_ACTIONS.includes(text)
}

/** `stored` without the custom chip `text`; null when `text` is not a removable chip. */
export function removeAction(stored: string[] | null, text: string): string[] | null {
  if (!isCustomAction(stored, text)) return null
  return stored!.filter((t) => t !== text)
}
