import { describe, expect, it } from 'vitest'
import { HOME_NARROW_BELOW, homeLayout } from './layout'

describe('homeLayout', () => {
  it('wide: right column above the dock, chips capped at 520', () => {
    const l = homeLayout(1440, 900, 300)
    expect(l).toEqual({ compact: false, narrow: false, span: 520, rightMax: 900 - 72 - 300 - 18 - 12 })
  })
  it('compact: no right column', () => {
    const l = homeLayout(1150, 760, 300)
    expect(l.compact).toBe(true)
    expect(l.rightMax).toBeNull()
    expect(l.span).toBe(1150 - 468 - (26 + 272 + 24) + 40)
  })
  it('a tall dock leaves no room for the right column', () => {
    expect(homeLayout(1440, 600, 400).rightMax).toBeNull()
  })
  it('narrow below the threshold', () => {
    expect(homeLayout(HOME_NARROW_BELOW - 1, 760, 0).narrow).toBe(true)
    expect(homeLayout(HOME_NARROW_BELOW, 760, 0).narrow).toBe(false)
  })
  it('never a negative span', () => {
    expect(homeLayout(700, 760, 0).span).toBe(40)
  })
})
