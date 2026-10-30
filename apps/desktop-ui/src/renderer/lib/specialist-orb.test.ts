import { describe, expect, it } from 'vitest'
import { orbStateForTone } from './specialist-orb'

describe('orbStateForTone', () => {
  it('works as ribbons, needs you as the waiting pulse, everything else at rest', () => {
    expect(orbStateForTone('working')).toBe('working')
    expect(orbStateForTone('needs')).toBe('waiting')
    expect(orbStateForTone('done')).toBe('idle')
    expect(orbStateForTone('failed')).toBe('idle')
    expect(orbStateForTone('idle')).toBe('idle')
  })
})
