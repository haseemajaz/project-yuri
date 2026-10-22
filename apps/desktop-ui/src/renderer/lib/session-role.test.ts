import { describe, it, expect } from 'vitest'
import { lostPrimary } from './session-role'

describe('lostPrimary', () => {
  it('is true only on the primary -> not-primary transition', () => {
    expect(lostPrimary(true, false)).toBe(true)
    expect(lostPrimary(false, false)).toBe(false)
    expect(lostPrimary(true, true)).toBe(false)
    expect(lostPrimary(false, true)).toBe(false)
  })
})
