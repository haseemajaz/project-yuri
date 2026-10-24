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
