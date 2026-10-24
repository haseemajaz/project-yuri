import { describe, expect, it } from 'vitest'
import { quickActions } from './quick-actions'
import { routine } from './fixtures'

describe('quickActions', () => {
  it('defaults when nothing is stored', () => {
    expect(quickActions(null, [])).toEqual(['Brief me', 'What did I miss?', 'Plan my afternoon'])
  })
  it('adds Run <first enabled routine>, de-duplicates and caps at 6', () => {
    const routines = [routine({ name: 'Off', enabled: false }), routine({ name: 'Digest' })]
    expect(quickActions(['a', 'b'], routines)).toEqual(['a', 'b', 'Run Digest'])
    expect(quickActions(['Run Digest', 'x'], routines)).toEqual(['Run Digest', 'x'])
    expect(quickActions(['1', '2', '3', '4', '5', '6'], routines)).toHaveLength(6)
  })
})
