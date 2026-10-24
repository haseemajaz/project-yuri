import { describe, it, expect, vi } from 'vitest'
import { spriteScale, GlowTextureCache, nodeLook } from './glow-sprite'

describe('GlowTextureCache', () => {
  it('makes one texture per colour', () => {
    const make = vi.fn((c: string) => ({ c }))
    const cache = new GlowTextureCache(make)
    expect(cache.get('red')).toBe(cache.get('red'))
    cache.get('blue')
    expect(make).toHaveBeenCalledTimes(2)
  })
  it('clear forgets textures', () => {
    const make = vi.fn((c: string) => ({ c }))
    const cache = new GlowTextureCache(make)
    cache.get('red'); cache.clear(); cache.get('red')
    expect(make).toHaveBeenCalledTimes(2)
  })
})

describe('spriteScale', () => {
  it('grows with val', () => {
    expect(spriteScale(14, 3)).toBeGreaterThan(spriteScale(6, 3))
    expect(spriteScale(6, 3)).toBeGreaterThan(spriteScale(1, 3))
  })
  it('matches the old sphere diameter', () => {
    expect(spriteScale(8, 3)).toBeCloseTo(12, 5) // 2 * 3 * cbrt(8)
  })
})

describe('nodeLook', () => {
  it('brightens selected and matched nodes', () => {
    expect(nodeLook({ selected: true, match: false, dimmed: false })).toEqual({ opacity: 1, scaleMul: 1.35 })
    expect(nodeLook({ selected: false, match: true, dimmed: false })).toEqual({ opacity: 1, scaleMul: 1.35 })
  })
  it('dims non-neighbours', () => {
    expect(nodeLook({ selected: false, match: false, dimmed: true }).opacity).toBe(0.25)
  })
  it('is plain otherwise', () => {
    expect(nodeLook({ selected: false, match: false, dimmed: false })).toEqual({ opacity: 0.85, scaleMul: 1 })
  })
})
