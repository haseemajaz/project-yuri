import { describe, expect, it } from 'vitest'
import { shouldCycle, UNFREEZE_COOLDOWN_MS, type UnfreezeCheck } from './unfreeze'

const frozen: UnfreezeCheck = { own: true, visible: true, minimized: false, focused: true, pageHidden: true, msSinceLastCycle: null }

describe('shouldCycle', () => {
  it('repairs the focused own window whose page is stuck hidden', () => {
    expect(shouldCycle(frozen)).toBe(true)
  })

  it('leaves a window that is merely covered by another one alone', () => {
    // The loop: an unfocused window reads hidden because something covers it.
    expect(shouldCycle({ ...frozen, focused: false })).toBe(false)
  })

  it('never touches a third-party window (the opencode window)', () => {
    expect(shouldCycle({ ...frozen, own: false })).toBe(false)
  })

  it('does nothing for a healthy, hidden or minimized window', () => {
    expect(shouldCycle({ ...frozen, pageHidden: false })).toBe(false)
    expect(shouldCycle({ ...frozen, visible: false })).toBe(false)
    expect(shouldCycle({ ...frozen, minimized: true })).toBe(false)
  })

  it('repairs a window at most once per cooldown, so it cannot loop', () => {
    expect(shouldCycle({ ...frozen, msSinceLastCycle: 400 })).toBe(false)
    expect(shouldCycle({ ...frozen, msSinceLastCycle: UNFREEZE_COOLDOWN_MS })).toBe(true)
  })
})
