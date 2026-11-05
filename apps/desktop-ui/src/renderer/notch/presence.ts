// How much of the folded notch shows, from where the pointer is. Pure, so it is tested.
//
//   eyes   — pointer away: a small tab of two eyes (under the real notch, or a tab of her own).
//   tucked — pointer near but not on it (reaching for the tabs or the menu bar): it pulls in
//            flush, out of the way.
//   full   — pointer on it, or something must be seen (open, bubble, asks, banner, drag):
//            the strip as before, avatar and counts.
//
// The window forwards mouse moves only while the pointer is over it, so "no pointer" reads as away.

import type { VoiceState } from './host'

export type NotchPresence = 'eyes' | 'tucked' | 'full'

/** The tab drawn where the screen has no notch is this wide and tall. */
export const EYES_TAB_WIDTH = 64
export const EYES_TAB_HEIGHT = 20
/** Below a real notch: how far the eyes lip hangs (its width is in notch.css, .notch-eyes-lip). */
export const EYES_LIP_HEIGHT = 16
/**
 * Compact over a real notch, the shape hides behind the hardware. Its width is an estimate
 * (NOTCH_WIDTH_ESTIMATE, 200) wider than some real notches, so the shape is pulled in this far
 * each side: at full estimate width its corners and flares showed past the hardware when tucked.
 */
export const NOTCH_HIDE_INSET = 24
/** Without a notch, tucked still leaves a sliver at the top edge, so it can be found and hovered. */
export const TUCKED_TAB_HEIGHT = 3
/** Closer than this to the full strip = near: tuck. Further than RELEASE = away again (hysteresis). */
export const NEAR_PX = 120
export const NEAR_RELEASE_PX = 170
/** Slack around what is drawn before the pointer counts as on it. */
const ON_PAD = 6

export interface PresenceLayout { hasNotch: boolean; notchWidth: number; notchHeight: number }

export interface PresenceInput {
  /** Window (= display) coordinates; null when the pointer is outside the window. */
  cursor: { x: number; y: number } | null
  /** The folded shape's centre x in window coordinates. */
  centreX: number
  layout: PresenceLayout
  /** The full strip's width. */
  fullWidth: number
  prev: NotchPresence
  /** Open, bubble, asks, banner or a press/drag in progress: always the full strip. */
  forced: boolean
}

export function compactSize(l: PresenceLayout, p: Exclude<NotchPresence, 'full'>): { width: number; height: number; lip: number } {
  if (l.hasNotch) {
    const width = Math.max(EYES_TAB_WIDTH, l.notchWidth - 2 * NOTCH_HIDE_INSET)
    return { width, height: l.notchHeight, lip: p === 'eyes' ? EYES_LIP_HEIGHT : 0 }
  }
  return { width: EYES_TAB_WIDTH, height: p === 'eyes' ? EYES_TAB_HEIGHT : TUCKED_TAB_HEIGHT, lip: 0 }
}

/** Distance from a point to a rect hanging from the top edge (0 inside). */
function distToRect(x: number, y: number, left: number, right: number, bottom: number): number {
  const dx = x < left ? left - x : x > right ? x - right : 0
  const dy = y > bottom ? y - bottom : 0
  return Math.hypot(dx, dy)
}

export function notchPresence(i: PresenceInput): NotchPresence {
  if (i.forced) return 'full'
  if (!i.cursor) return 'eyes'
  const { x, y } = i.cursor
  const l = i.layout
  // On it: its grown size once full (so it does not fold while growing under the pointer),
  // else the compact footprint, lip included.
  if (i.prev === 'full') {
    const half = i.fullWidth / 2 + ON_PAD
    if (Math.abs(x - i.centreX) <= half && y <= l.notchHeight + ON_PAD) return 'full'
  } else {
    const c = compactSize(l, i.prev)
    const half = c.width / 2 + ON_PAD
    if (Math.abs(x - i.centreX) <= half && y <= c.height + c.lip + ON_PAD) return 'full'
  }
  const half = i.fullWidth / 2
  const d = distToRect(x, y, i.centreX - half, i.centreX + half, l.notchHeight)
  const near = i.prev === 'eyes' ? NEAR_PX : NEAR_RELEASE_PX
  return d <= near ? 'tucked' : 'eyes'
}

/** How far (px) the eyes look toward a pointer dx/dy away: up to 2.5 sideways, 1.5 down/up. */
export function gazeOffset(dx: number, dy: number): { x: number; y: number } {
  const d = Math.hypot(dx, dy)
  if (d === 0) return { x: 0, y: 0 }
  const reach = Math.min(1, d / 300)
  return { x: (dx / d) * 2.5 * reach, y: (dy / d) * 1.5 * reach }
}

export type EyesState = 'idle' | 'off' | 'connecting' | 'listening' | 'speaking' | 'watching' | 'muted' | 'asks' | 'working'

/** What the eyes say. Someone waiting on the user beats everything; then her voice state. */
export function eyesState(i: { voice: VoiceState | undefined; muted: boolean; asks: boolean; working: boolean }): EyesState {
  if (i.asks) return 'asks'
  if (i.voice === undefined) return i.working ? 'working' : 'idle'
  if (i.voice === 'disconnected') return i.working ? 'working' : 'off'
  if (i.muted && (i.voice === 'listening' || i.voice === 'watching')) return 'muted'
  return i.voice
}
