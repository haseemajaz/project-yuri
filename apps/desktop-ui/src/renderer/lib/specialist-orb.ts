import type { OrbState } from './orb'

/**
 * Small orbs for specialists and Yuri's other runs: the same particle renderer as Yuri (lib/orb-render.ts), a
 * few hundred points, in the specialist's colour. The shape says what it is doing (ribbons while working, a
 * slow pulse while it needs you, a resting sphere otherwise); the colour says who it is.
 */

export type RunTone = 'working' | 'needs' | 'failed' | 'done' | 'idle'

/** Few points: a 30–60px orb cannot show more, and up to a dozen draw at once (Live view + satellites). */
export const MINI_ORB_POINTS = 220
export const MINI_ORB_POINTS_REDUCED = 120
/** Small orbs move at half Yuri's rate; nobody watches a 40px orb for frame pacing. */
export const MINI_ORB_FPS = 30

export function orbStateForTone(tone: RunTone): OrbState {
  if (tone === 'working') return 'working'
  if (tone === 'needs') return 'waiting'
  return 'idle'
}
