import type { BannerItem } from '@yuri/agent-watch'
// Folded ⇄ open, as a pure reducer. Only a click or a command (shortcut, wake word)
// opens it — hovering the top of the screen never does. Leaving the open panel folds it
// after a short delay (so a pointer that slips off the edge for a moment does not close
// it). The caller runs the timer for whatever is `pending` and sends `timer` when it fires.

/** `companion`: the small bubble under the folded notch while she talks (it never takes focus). */
export type NotchView = 'folded' | 'companion' | 'open'
export type NotchTab = 'sessions' | 'settings'

export interface NotchUiState {
  view: NotchView
  pointerInside: boolean
  pending: 'fold' | null
  tab: NotchTab
}

export type NotchUiEvent =
  | { type: 'pointer'; inside: boolean }
  | { type: 'timer' }
  | { type: 'command'; command: 'toggle' | 'open' | 'fold' }
  | { type: 'escape' }
  | { type: 'tab'; tab: NotchTab }
  /** The bubble should be showing (or not): companionView said so. Ignored while open. */
  | { type: 'companion'; show: boolean }

export const FOLD_DELAY_MS = 250

export const INITIAL_NOTCH_UI: NotchUiState = { view: 'folded', pointerInside: false, pending: null, tab: 'sessions' }

const folded = (s: NotchUiState): NotchUiState => ({ ...s, view: 'folded', pending: null, tab: 'sessions' })
const opened = (s: NotchUiState): NotchUiState => ({ ...s, view: 'open', pending: null })

export function notchUiReducer(s: NotchUiState, e: NotchUiEvent): NotchUiState {
  switch (e.type) {
    case 'pointer': {
      const next = { ...s, pointerInside: e.inside }
      if (s.view !== 'open') return { ...next, pending: null }
      return { ...next, pending: e.inside ? null : 'fold' }
    }
    case 'timer':
      if (s.pending === 'fold') return folded(s)
      return s
    case 'command':
      if (e.command === 'open') return opened(s)
      if (e.command === 'fold') return folded(s)
      return s.view === 'open' ? folded(s) : opened(s)
    case 'escape':
      return folded(s)
    case 'tab':
      return { ...s, tab: e.tab }
    case 'companion':
      if (e.show) return s.view === 'folded' ? { ...s, view: 'companion' } : s
      return s.view === 'companion' ? folded(s) : s
  }
}

/**
 * Why the view last changed, kept for focusEffect. The companion sync is automatic (not a
 * user action), so it must leave a pending cause alone: a shortcut open still focuses.
 */
export function causeAfter(prev: 'command' | 'pointer' | 'other', e: NotchUiEvent, why: 'command' | 'pointer' | 'other'): 'command' | 'pointer' | 'other' {
  return e.type === 'companion' ? prev : why
}

// ── keyboard ──────────────────────────────────────────────

const CONTROL_TAGS = new Set(['BUTTON', 'A', 'INPUT', 'TEXTAREA', 'SELECT'])
const CONTROL_ROLES = new Set(['button', 'link', 'switch', 'checkbox', 'menuitem', 'tab'])

/**
 * Whether ↩ means "give the selected request its primary answer". Never when a control
 * has focus: the user may have tabbed to "No", and Enter must press THAT, not approve.
 */
export function enterAnswers(target: { tag: string; role?: string | null } | null): boolean {
  if (!target) return true
  if (CONTROL_TAGS.has(target.tag.toUpperCase())) return false
  return !(target.role && CONTROL_ROLES.has(target.role))
}

/** The row ↩ acts on before the user picks one: the first that is waiting on them. */
export function defaultSelection(sessions: Array<{ id: string; pending: unknown[] }>): string | null {
  return (sessions.find((s) => s.pending.length > 0) ?? sessions[0])?.id ?? null
}

// ── focus ─────────────────────────────────────────────────

/**
 * The notch takes keyboard focus only when the user asked for it from the keyboard (a
 * command), and hands it back whenever it folds, so typing never vanishes into an
 * invisible window. Hover-open never takes it.
 */
export function focusEffect(prev: NotchView, next: NotchView, cause: 'command' | 'pointer' | 'other'): 'focus' | 'blur' | null {
  if (prev === next) return null
  // The bubble neither takes the keyboard nor has anything to give back.
  if (next === 'companion' || (prev === 'companion' && next === 'folded')) return null
  if (next === 'folded') return 'blur'
  return cause === 'command' ? 'focus' : null
}

// ── banner ────────────────────────────────────────────────

export interface BannerState { item: BannerItem | null; hover: boolean }
export type BannerEvent = { type: 'show'; item: BannerItem } | { type: 'clear' } | { type: 'hover'; inside: boolean }

export const EMPTY_BANNER: BannerState = { item: null, hover: false }

/** Hover belongs to one banner: an unmounted banner never reports mouseleave. */
export function bannerReducer(s: BannerState, e: BannerEvent): BannerState {
  switch (e.type) {
    case 'show': return { item: e.item, hover: false }
    case 'clear': return EMPTY_BANNER
    case 'hover': return s.item ? { ...s, hover: e.inside } : s
  }
}
