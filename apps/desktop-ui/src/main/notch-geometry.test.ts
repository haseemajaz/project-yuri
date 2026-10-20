import { describe, expect, it } from 'vitest'
import { chooseNotchDisplay, computeNotchLayout, type DisplayLike } from './notch-geometry'

const pro14: DisplayLike = { id: 1, internal: true, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 38, width: 1512, height: 944 } }
const air: DisplayLike = { id: 2, internal: true, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 875 } }
const external: DisplayLike = { id: 3, internal: false, bounds: { x: 1512, y: 0, width: 2560, height: 1440 }, workArea: { x: 1512, y: 25, width: 2560, height: 1415 } }

describe('computeNotchLayout', () => {
  it('finds the notch on a 14" MacBook Pro and centres the window over it', () => {
    expect(computeNotchLayout(pro14)).toEqual({
      displayId: 1, hasNotch: true, notchWidth: 200, notchHeight: 38,
      window: { x: 396, y: 0, width: 720, height: 660 },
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

  it('uses the pill on an external display, centred on that display', () => {
    const l = computeNotchLayout(external)
    expect(l.hasNotch).toBe(false)
    expect(l.window.x).toBe(1512 + 920)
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
