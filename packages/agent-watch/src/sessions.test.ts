import { describe, it, expect } from 'vitest'
import type { NotchSession, PendingRequest } from './types.js'
import { bannerFor, groupSessions, stateCounts } from './sessions.js'

function s(over: Partial<NotchSession> & { id: string }): NotchSession {
  return { agent: 'claude', source: 'user', name: over.id, state: 'working', pending: [], startedAt: 0, updatedAt: 0, ...over }
}
function req(id: string, title = 'Allow Bash?'): PendingRequest {
  return { id, kind: 'approval', title, choices: [{ id: 'once', label: 'Yes', primary: true }], askedAt: 0 }
}

describe('groupSessions', () => {
  it("puts Yuri's jobs first even when a user session is newer", () => {
    const groups = groupSessions([
      s({ id: 'u', where: 'iTerm', folder: '~/a', updatedAt: 100 }),
      s({ id: 'y', source: 'yuri', agent: 'opencode', updatedAt: 1 }),
    ])
    expect(groups.map((g) => g.key)).toEqual(['yuri', 'iTerm › ~/a'])
    expect(groups[0].title).toBe("Yuri's jobs")
  })

  it('sorts a session that asks above a newer one that does not', () => {
    const [g] = groupSessions([
      s({ id: 'new', where: 'iTerm', folder: '~/a', updatedAt: 50 }),
      s({ id: 'asking', where: 'iTerm', folder: '~/a', updatedAt: 10, pending: [req('r1')] }),
    ])
    expect(g.sessions.map((x) => x.id)).toEqual(['asking', 'new'])
  })

  it('titles a user group by where and folder', () => {
    const [g] = groupSessions([s({ id: 'u', where: 'iTerm', folder: '~/work/api' })])
    expect(g.title).toBe('iTerm › ~/work/api')
  })

  it('orders user groups by their newest session', () => {
    const groups = groupSessions([
      s({ id: 'a', where: 'iTerm', folder: '~/old', updatedAt: 1 }),
      s({ id: 'b', where: 'iTerm', folder: '~/new', updatedAt: 9 }),
    ])
    expect(groups.map((g) => g.key)).toEqual(['iTerm › ~/new', 'iTerm › ~/old'])
  })
})

describe('stateCounts', () => {
  it('counts sessions that ask apart from their state, and waiting as idle', () => {
    expect(stateCounts([
      s({ id: 'a', state: 'asks', pending: [req('r')] }),
      s({ id: 'b', state: 'working' }),
      s({ id: 'c', state: 'waiting' }),
      s({ id: 'd', state: 'done' }),
    ])).toEqual({ asks: 1, working: 1, idle: 1, done: 1, error: 0 })
  })
})

describe('bannerFor', () => {
  it('gives one banner per new request, in arrival order, and none for one that went away', () => {
    const prev = [s({ id: 'x', pending: [req('old')] }), s({ id: 'y' })]
    const next = [
      s({ id: 'x', pending: [req('a', 'first')] }),
      s({ id: 'y', pending: [req('b', 'second'), req('c', 'third')] }),
    ]
    const items = bannerFor(prev, next)
    expect(items.map((i) => [i.kind, i.key, i.line])).toEqual([
      ['asks', 'a', 'first'], ['asks', 'b', 'second'], ['asks', 'c', 'third'],
    ])
  })

  it('announces a session that just finished, once', () => {
    const working = [s({ id: 'x', state: 'working' })]
    const done = [s({ id: 'x', state: 'done', activity: '4 files changed' })]
    expect(bannerFor(working, done)).toEqual([
      { key: 'x:done', sessionId: 'x', kind: 'done', title: 'x', line: '4 files changed' },
    ])
    expect(bannerFor(done, done)).toEqual([])
  })

  it('does not announce sessions already finished when they first appear', () => {
    expect(bannerFor([], [s({ id: 'x', state: 'done' })])).toEqual([])
  })
})
