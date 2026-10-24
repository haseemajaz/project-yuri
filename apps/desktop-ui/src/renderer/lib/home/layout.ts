import { DOCK_W, HOME_COMPACT_BELOW, homeInset } from '../orb'

/** Below this stage width the orb's free span is too small for the dial, its ? and the chips
 *  (her radius bottoms out at 40px and the ring's labels reach the card column and the dock),
 *  so those hide and the card column, her name and her line stay. */
export const HOME_NARROW_BELOW = 960

const RIGHT_TOP = 72
const DOCK_BOTTOM = 18
const RIGHT_GAP = 12
/** Shorter than this, the right column would show a header and nothing else, so it goes. */
const RIGHT_MIN = 140

export interface HomeLayout {
  compact: boolean
  narrow: boolean
  /** Width the naming block and the chips may take, centred on her. */
  span: number
  /** Max height of the right column above the dock, or null when it is hidden. */
  rightMax: number | null
}

export function homeLayout(w: number, h: number, dockH: number): HomeLayout {
  const compact = w < HOME_COMPACT_BELOW
  const free = Math.max(0, w - DOCK_W - homeInset(w))
  const room = h - RIGHT_TOP - dockH - DOCK_BOTTOM - RIGHT_GAP
  return {
    compact,
    narrow: w < HOME_NARROW_BELOW,
    // Her free span plus most of the gaps either side: the text may run a little past
    // her ring, never under a column.
    span: Math.min(520, free + 40),
    rightMax: compact || room < RIGHT_MIN ? null : room,
  }
}
