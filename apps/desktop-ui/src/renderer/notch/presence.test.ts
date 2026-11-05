import { describe, expect, it } from 'vitest'
import {
  compactSize, EYES_LIP_HEIGHT, EYES_TAB_HEIGHT, EYES_TAB_WIDTH, eyesState, gazeOffset, NEAR_PX, NEAR_RELEASE_PX,
  NOTCH_HIDE_INSET, notchPresence, TUCKED_TAB_HEIGHT, type PresenceInput,
} from './presence'

// A 1512-wide notched display: the real notch 200×32, the full strip 340 wide, centred at x=756.
const notched = { hasNotch: true, notchWidth: 200, notchHeight: 32 }
const virtual = { hasNotch: false, notchWidth: 0, notchHeight: 24 }
const base: PresenceInput = { cursor: null, centreX: 756, layout: notched, fullWidth: 340, prev: 'eyes', forced: false }
const at = (x: number, y: number, over: Partial<PresenceInput> = {}) => notchPresence({ ...base, cursor: { x, y }, ...over })

describe('notchPresence', () => {
  it('shows the eyes while the pointer is away from the top of the screen', () => {
    expect(notchPresence(base)).toBe('eyes')
    expect(at(756, 600)).toBe('eyes')
    expect(at(100, 20)).toBe('eyes')
  })
  it('tucks away when the pointer comes near without being on it (reaching for tabs)', () => {
    expect(at(756 + 170 + 40, 20)).toBe('tucked') // just right of the full strip
    expect(at(756, 32 + 60)).toBe('tucked') // just under it
  })
  it('grows into the full strip when the pointer is on it', () => {
    expect(at(756, 10)).toBe('full') // in the hardware notch
    expect(at(756, 10, { prev: 'tucked' })).toBe('full')
  })
  it('does not pick the full strip from a point outside its compact footprint', () => {
    // Inside the full strip's ears but off the compact (tucked) footprint: still only near.
    expect(at(756 + 150, 10, { prev: 'tucked' })).toBe('tucked')
  })
  it('keeps the full strip while the pointer stays on its grown size (no flicker as it grows)', () => {
    expect(at(756 + 160, 20, { prev: 'full' })).toBe('full')
    expect(at(756 + 160, 20, { prev: 'eyes' })).toBe('tucked')
  })
  it('has hysteresis between tucked and eyes', () => {
    const x = 756 + 170 + NEAR_PX + 20 // past NEAR, inside RELEASE
    expect(NEAR_RELEASE_PX).toBeGreaterThan(NEAR_PX + 20)
    expect(at(x, 20, { prev: 'eyes' })).toBe('eyes')
    expect(at(x, 20, { prev: 'tucked' })).toBe('tucked')
    expect(at(756 + 170 + NEAR_RELEASE_PX + 5, 20, { prev: 'tucked' })).toBe('eyes')
  })
  it('is the full strip whenever something must be seen or is in use', () => {
    expect(notchPresence({ ...base, forced: true })).toBe('full')
    expect(at(756, 600, { forced: true })).toBe('full')
  })
  it('on a screen without a notch, the top-edge tab is the target', () => {
    const v = { ...base, layout: virtual, fullWidth: 200 }
    expect(notchPresence({ ...v, cursor: { x: 756, y: 1 }, prev: 'tucked' })).toBe('full')
    expect(notchPresence({ ...v, cursor: { x: 756, y: 40 }, prev: 'eyes' })).toBe('tucked')
  })
})

describe('compactSize', () => {
  it('hides behind the real notch with a small eyes lip under it', () => {
    const hidden = 200 - 2 * NOTCH_HIDE_INSET
    expect(compactSize(notched, 'eyes')).toEqual({ width: hidden, height: 32, lip: EYES_LIP_HEIGHT })
    expect(compactSize(notched, 'tucked')).toEqual({ width: hidden, height: 32, lip: 0 })
  })
  it('stays narrower than the estimated notch, so nothing shows past a smaller real one (the tucked-corners bug)', () => {
    // Real 14"/16" notches are ~185 pt; the estimate is 200. Nothing may reach past 185.
    expect(compactSize(notched, 'tucked').width + 2 * 10 /* flares */).toBeLessThan(185)
  })
  it('is a small tab on a screen without a notch, a sliver when tucked', () => {
    expect(compactSize(virtual, 'eyes')).toEqual({ width: EYES_TAB_WIDTH, height: EYES_TAB_HEIGHT, lip: 0 })
    expect(compactSize(virtual, 'tucked')).toEqual({ width: EYES_TAB_WIDTH, height: TUCKED_TAB_HEIGHT, lip: 0 })
  })
})

describe('gazeOffset', () => {
  it('looks toward the pointer, capped', () => {
    expect(gazeOffset(0, 0)).toEqual({ x: 0, y: 0 })
    const far = gazeOffset(5000, 0)
    expect(far.x).toBeCloseTo(2.5)
    expect(far.y).toBeCloseTo(0)
    const down = gazeOffset(0, 5000)
    expect(down.y).toBeCloseTo(1.5)
  })
  it('moves less for a near pointer', () => {
    expect(gazeOffset(20, 0).x).toBeLessThan(gazeOffset(400, 0).x)
  })
})

describe('eyesState', () => {
  it('asks beats every voice state', () => {
    expect(eyesState({ voice: 'speaking', muted: false, asks: true, working: false })).toBe('asks')
  })
  it('maps each voice state', () => {
    const s = (voice: Parameters<typeof eyesState>[0]['voice']) => eyesState({ voice, muted: false, asks: false, working: false })
    expect(s('disconnected')).toBe('off')
    expect(s('connecting')).toBe('connecting')
    expect(s('listening')).toBe('listening')
    expect(s('speaking')).toBe('speaking')
    expect(s('watching')).toBe('watching')
    expect(s(undefined)).toBe('idle')
  })
  it('muted half-closes listening eyes; working agents show when voice is off', () => {
    expect(eyesState({ voice: 'listening', muted: true, asks: false, working: false })).toBe('muted')
    expect(eyesState({ voice: 'disconnected', muted: false, asks: false, working: true })).toBe('working')
  })
})
