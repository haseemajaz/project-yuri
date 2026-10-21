import { describe, expect, it } from 'vitest'
import { chooseNotchDisplay, computeNotchLayout, foldedWidth, isDoubleClick, isDrag, notchPlacement, type DisplayLike } from './geometry'

const pro14: DisplayLike = { id: 1, internal: true, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 38, width: 1512, height: 944 } }
const air: DisplayLike = { id: 2, internal: true, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 875 } }
const external: DisplayLike = { id: 3, internal: false, bounds: { x: 1512, y: 0, width: 2560, height: 1440 }, workArea: { x: 1512, y: 25, width: 2560, height: 1415 } }

describe('computeNotchLayout', () => {
  it('finds the notch on a 14" MacBook Pro; the window spans the whole display', () => {
    expect(computeNotchLayout(pro14)).toEqual({
      displayId: 1, hasNotch: true, notchWidth: 200, notchHeight: 38,
      window: { x: 0, y: 0, width: 1512, height: 660 },
      shapeOffsetX: 0, openPanelOffsetX: 0,
    })
  })

  it('draws its own notch, as tall as the menu bar, on a built-in display without one', () => {
    const l = computeNotchLayout(air)
    expect(l.hasNotch).toBe(false)
    expect(l.notchHeight).toBe(25)
    expect(l.notchWidth).toBe(0)
  })

  it('falls back to 32 pt when a full-screen app hides the menu bar of a notchless screen', () => {
    expect(computeNotchLayout({ ...air, workArea: { ...air.bounds } }).notchHeight).toBe(32)
  })

  it('uses the pill on an external display, spanning that display', () => {
    const l = computeNotchLayout(external)
    expect(l.hasNotch).toBe(false)
    expect(l.window).toMatchObject({ x: 1512, width: 2560 })
  })
})

describe('chooseNotchDisplay', () => {
  it('prefers the built-in display even when an external one is primary', () => {
    expect(chooseNotchDisplay([external, pro14], external.id)).toBe(pro14)
  })

  it('falls back to the primary display with the lid closed', () => {
    expect(chooseNotchDisplay([external], external.id)).toBe(external)
  })
})

describe('notch detection does not trust the menu bar', () => {
  it("treats a 16:10 built-in screen as notchless even with macOS 27's 30 pt menu bar", () => {
    const air30: DisplayLike = { ...air, workArea: { ...air.workArea, y: 30, height: 870 } }
    // No notch, so Yuri draws one as tall as the menu bar it hangs over.
    expect(computeNotchLayout(air30)).toMatchObject({ hasNotch: false, notchWidth: 0, notchHeight: 30 })
  })

  it('still finds the notch when a full-screen app hides the menu bar', () => {
    const fullScreen: DisplayLike = { ...pro14, workArea: { ...pro14.bounds } }
    expect(computeNotchLayout(fullScreen)).toMatchObject({ hasNotch: true, notchWidth: 200, notchHeight: 32 })
  })

  it('finds the notch at a scaled resolution of a notched panel', () => {
    const scaled: DisplayLike = { id: 9, internal: true, bounds: { x: 0, y: 0, width: 1800, height: 1169 }, workArea: { x: 0, y: 38, width: 1800, height: 1131 } }
    expect(computeNotchLayout(scaled).hasNotch).toBe(true)
  })
})

describe('notchPlacement', () => {
  const opts = { foldedWidth: 340 }
  // Offsets are measured from the window's centre, and the window is the display.
  const centreOf = (d: DisplayLike, p: { shapeOffsetX: number }) => d.bounds.width / 2 + p.shapeOffsetX

  it('always spans the display: the window never moves', () => {
    for (const f of [undefined, 0, 0.25, 1]) {
      expect(notchPlacement(pro14, f, opts)).toMatchObject({ windowX: 0, windowWidth: 1512 })
      expect(notchPlacement(external, f, opts)).toMatchObject({ windowX: 1512, windowWidth: 2560 })
    }
  })

  it('centres by default', () => {
    expect(notchPlacement(pro14, undefined, opts)).toMatchObject({ shapeOffsetX: 0, openPanelOffsetX: 0, fraction: 0.5 })
  })

  it('places the folded centre at fraction x display width', () => {
    const p = notchPlacement(pro14, 0.25, opts)
    expect(centreOf(pro14, p)).toBe(378)
    expect(p.fraction).toBe(0.25)
  })

  it('clamps to an 8 px margin at the left edge', () => {
    const p = notchPlacement(pro14, 0, opts)
    expect(centreOf(pro14, p)).toBe(8 + 170)
    expect(p.fraction).toBeCloseTo(178 / 1512, 6)
  })

  it('clamps to an 8 px margin at the right edge', () => {
    expect(centreOf(pro14, notchPlacement(pro14, 1, opts))).toBe(1512 - 8 - 170)
  })

  it('shifts the open panel to stay on screen at both edges', () => {
    const l = notchPlacement(pro14, 0, opts)
    expect(1512 / 2 + l.openPanelOffsetX).toBe(440)
    const r = notchPlacement(pro14, 1, opts)
    expect(1512 / 2 + r.openPanelOffsetX).toBe(1512 - 440)
  })

  it('does not shift the open panel when it fits under the notch', () => {
    expect(notchPlacement(pro14, 0.4, opts).openPanelOffsetX).toBe(Math.round(0.4 * 1512) - 756)
    expect(notchPlacement(pro14, 0.5, opts).openPanelOffsetX).toBe(0)
  })

  it('uses the narrower non-notched width for the clamp', () => {
    const p = notchPlacement(air, 0, { foldedWidth: foldedWidth(false, 0) })
    expect(centreOf(air, p)).toBe(8 + 100)
  })

  it('round-trips a saved fraction', () => {
    const a = notchPlacement(pro14, 0.3, opts)
    const b = notchPlacement(pro14, a.fraction, opts)
    expect(b).toEqual(a)
    // and survives a resolution change as the same relative spot
    const c = notchPlacement(air, a.fraction, opts)
    expect(c.fraction).toBeCloseTo(0.3, 2)
  })
})

describe('computeNotchLayout with a saved position', () => {
  it('keeps the full-width window and exposes the offsets', () => {
    const l = computeNotchLayout(pro14, 0)
    expect(l.window).toEqual({ x: 0, y: 0, width: 1512, height: 660 })
    expect(l.shapeOffsetX).toBeLessThan(0)
    expect(l.openPanelOffsetX).toBeLessThan(0)
  })
})

describe('foldedWidth', () => {
  it('is the notch plus an ear each side, or the virtual notch', () => {
    expect(foldedWidth(true, 200)).toBe(340)
    expect(foldedWidth(false, 0)).toBe(200)
  })
})

describe('isDrag / isDoubleClick', () => {
  it('treats under 4 px as a click', () => {
    expect(isDrag(0, 0)).toBe(false)
    expect(isDrag(3, 0)).toBe(false)
    expect(isDrag(-3, 2)).toBe(false)
  })
  it('treats 4 px or more as a drag', () => {
    expect(isDrag(4, 0)).toBe(true)
    expect(isDrag(0, -5)).toBe(true)
    expect(isDrag(3, 3)).toBe(true)
  })
  it('detects two close, quick clicks', () => {
    expect(isDoubleClick({ t: 0, x: 10, y: 10 }, { t: 200, x: 12, y: 11 })).toBe(true)
    expect(isDoubleClick({ t: 0, x: 10, y: 10 }, { t: 600, x: 10, y: 10 })).toBe(false)
    expect(isDoubleClick({ t: 0, x: 10, y: 10 }, { t: 100, x: 40, y: 10 })).toBe(false)
    expect(isDoubleClick(null, { t: 100, x: 0, y: 0 })).toBe(false)
  })
})
