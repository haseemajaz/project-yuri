import { describe, expect, it } from 'vitest'
import { DEFAULT_QUICK_ACTIONS, addAction, parseStoredActions, quickActions } from './quick-actions'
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

describe('parseStoredActions', () => {
  it('reads a list of strings', () => {
    expect(parseStoredActions('["a","b"]')).toEqual(['a', 'b'])
  })
  it('ignores anything else', () => {
    expect(parseStoredActions(null)).toBeNull()
    expect(parseStoredActions('nope')).toBeNull()
    expect(parseStoredActions('{"a":1}')).toBeNull()
    expect(parseStoredActions('[1]')).toBeNull()
  })
})

describe('addAction', () => {
  it('appends to the defaults the first time', () => {
    expect(addAction(null, '  Check the build ')).toEqual([...DEFAULT_QUICK_ACTIONS, 'Check the build'])
  })
  it('refuses empty, duplicate and over-full', () => {
    expect(addAction(['a'], '   ')).toBeNull()
    expect(addAction(['a'], 'a')).toBeNull()
    expect(addAction(['1', '2', '3', '4', '5'], 'x')).toBeNull()
  })
})
