// Where the notch window goes. Pure, so it can be tested without Electron.
//
// Electron does not expose the notch rectangle, and the menu bar is no guide: macOS 27's
// plain menu bar is 30 pt (as tall as some notches) and a full-screen app hides it. The
// screen's shape is: every notched MacBook panel is taller than 16:10 (1512×982 ≈ 1.54,
// 1728×1117 ≈ 1.55, 1470×956 ≈ 1.54) because the notch strip is added on top, while
// notchless ones are 16:10 (1.6) — at any scaled resolution. A Swift helper reading
// NSScreen.safeAreaInsets could replace this if a future panel breaks the rule.

export interface Rect { x: number; y: number; width: number; height: number }
export interface DisplayLike { id: number; internal: boolean; bounds: Rect; workArea: Rect }
export interface NotchLayout { displayId: number; hasNotch: boolean; notchWidth: number; notchHeight: number; window: Rect }

/** Fixed size: the panel opens inside it, so the window never resizes (no resize jank). */
export const NOTCH_WINDOW = { width: 720, height: 660 }
/** Real notches are ~180–200 pt wide; the ears are drawn outside this. */
export const NOTCH_WIDTH_ESTIMATE = 200
/** Below 16:10 (1.6) with room for rounding; notched panels are ~1.54. */
const NOTCHED_ASPECT_MAX = 1.58
/** The camera housing's height when the menu bar is hidden and cannot tell us. */
const NOTCH_HEIGHT_DEFAULT = 32

export function chooseNotchDisplay(displays: DisplayLike[], primaryId: number): DisplayLike {
  return displays.find((d) => d.internal)
    ?? displays.find((d) => d.id === primaryId)
    ?? displays[0]
}

export function computeNotchLayout(d: DisplayLike): NotchLayout {
  const menuBar = d.workArea.y - d.bounds.y
  const hasNotch = d.internal && d.bounds.width / d.bounds.height < NOTCHED_ASPECT_MAX
  return {
    displayId: d.id,
    hasNotch,
    notchWidth: hasNotch ? NOTCH_WIDTH_ESTIMATE : 0,
    // As tall as the visible menu bar, so the strip lines up with it — over a real
    // notch, or as the notch Yuri draws on a screen without one. A hidden menu bar
    // (full screen) cannot tell us, so use the default.
    notchHeight: hasNotch ? Math.max(menuBar, NOTCH_HEIGHT_DEFAULT) : menuBar > 0 ? menuBar : NOTCH_HEIGHT_DEFAULT,
    window: {
      x: d.bounds.x + Math.round((d.bounds.width - NOTCH_WINDOW.width) / 2),
      y: d.bounds.y,
      width: NOTCH_WINDOW.width,
      height: NOTCH_WINDOW.height,
    },
  }
}
