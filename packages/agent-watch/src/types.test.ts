import { describe, expect, it } from 'vitest'
import { WATCHED_AGENTS, isWatchedAgent } from './types.js'

describe('WATCHED_AGENTS', () => {
  it('is the one list, hermes included', () => {
    expect([...WATCHED_AGENTS]).toEqual(['claude', 'opencode', 'antigravity', 'hermes'])
    for (const a of WATCHED_AGENTS) expect(isWatchedAgent(a)).toBe(true)
    for (const v of ['yuri', 'x', '', undefined, null, 3]) expect(isWatchedAgent(v)).toBe(false)
  })
})
