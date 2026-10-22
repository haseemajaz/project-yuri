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
export interface NotchLayout {
  displayId: number; hasNotch: boolean; notchWidth: number; notchHeight: number; window: Rect
  /** The folded shape's centre relative to the window's centre (non-zero only when the window cannot follow). */
  shapeOffsetX: number
  /** The open panel's centre relative to the window's centre, shifted to stay on screen. */
  openPanelOffsetX: number
}

/** The window's height, and the open panel's max width (the window itself spans the display). Fixed: it never resizes. */
export const NOTCH_WINDOW = { width: 960, height: 660 }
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

/** The camera strip's ears, each side (drawn outside the real notch). */
export const NOTCH_EAR = 70
/** The notch Yuri draws where the screen has none. */
export const VIRTUAL_NOTCH_WIDTH = 200
/** The open panel's width (keep in step with OPEN_WIDTH in the renderer). */
export const OPEN_PANEL_WIDTH = 880
/** The folded notch never goes closer than this to a screen edge. */
export const NOTCH_EDGE_MARGIN = 8
/** A pointer that moved less than this between press and release is a click, not a drag. */
export const DRAG_THRESHOLD_PX = 4
export const DOUBLE_CLICK_MS = 350

export function foldedWidth(hasNotch: boolean, notchWidth: number): number {
  return hasNotch ? notchWidth + 2 * NOTCH_EAR : VIRTUAL_NOTCH_WIDTH
}

export function isDrag(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX
}

export function isDoubleClick(
  prev: { t: number; x: number; y: number } | null,
  now: { t: number; x: number; y: number },
): boolean {
  return !!prev && now.t - prev.t <= DOUBLE_CLICK_MS && !isDrag(now.x - prev.x, now.y - prev.y)
}

export interface NotchPlacement {
  /** Absolute screen x of the window: the display's own left edge. */
  windowX: number
  /** The window's width: the display's. */
  windowWidth: number
  /** Folded shape centre, relative to the window's (= the display's) centre. */
  shapeOffsetX: number
  /** Open panel centre, relative to the window's centre, shifted to stay on screen. */
  openPanelOffsetX: number
  /** The fraction actually in force after clamping: save this. */
  fraction: number
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/**
 * Where the folded notch's centre goes (a fraction of the display width; centred when
 * unset). The window spans the whole display and NEVER moves: macOS reads a window
 * being moved along the top edge under a held button as the "drag to the top" gesture
 * (Mission Control), so a drag only changes where the shape is drawn inside it. The open
 * panel is shifted to stay fully on screen.
 */
export function notchPlacement(
  d: DisplayLike,
  fraction: number | undefined,
  opts: { foldedWidth: number; openWidth?: number },
): NotchPlacement {
  const W = d.bounds.width
  const ow = opts.openWidth ?? OPEN_PANEL_WIDTH
  const f = typeof fraction === 'number' && Number.isFinite(fraction) ? fraction : 0.5
  const lo = NOTCH_EDGE_MARGIN + opts.foldedWidth / 2
  const hi = W - NOTCH_EDGE_MARGIN - opts.foldedWidth / 2
  const centre = Math.round(lo > hi ? W / 2 : clamp(f * W, lo, hi))
  const panelCentre = ow > W ? W / 2 : clamp(centre, ow / 2, W - ow / 2)
  return {
    windowX: d.bounds.x,
    windowWidth: W,
    shapeOffsetX: centre - W / 2,
    openPanelOffsetX: panelCentre - W / 2,
    fraction: centre / W,
  }
}

export function computeNotchLayout(d: DisplayLike, positionFraction?: number): NotchLayout {
  const menuBar = d.workArea.y - d.bounds.y
  const hasNotch = d.internal && d.bounds.width / d.bounds.height < NOTCHED_ASPECT_MAX
  const notchWidth = hasNotch ? NOTCH_WIDTH_ESTIMATE : 0
  const p = notchPlacement(d, positionFraction, { foldedWidth: foldedWidth(hasNotch, notchWidth) })
  return {
    displayId: d.id,
    hasNotch,
    notchWidth,
    // As tall as the visible menu bar, so the strip lines up with it — over a real
    // notch, or as the notch Yuri draws on a screen without one. A hidden menu bar
    // (full screen) cannot tell us, so use the default.
    notchHeight: hasNotch ? Math.max(menuBar, NOTCH_HEIGHT_DEFAULT) : menuBar > 0 ? menuBar : NOTCH_HEIGHT_DEFAULT,
    window: {
      x: p.windowX,
      y: d.bounds.y,
      width: p.windowWidth,
      height: NOTCH_WINDOW.height,
    },
    shapeOffsetX: p.shapeOffsetX,
    openPanelOffsetX: p.openPanelOffsetX,
  }
}
