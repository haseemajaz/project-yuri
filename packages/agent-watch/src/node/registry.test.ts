import { describe, expect, it, vi } from 'vitest'
import { ENDED_LINGER_MS, IDLE_DROP_MS, SILENT_DROP_MS, SessionRegistry } from './registry.js'
import type { AgentEvent } from './adapters/types.js'

const HOME = '/Users/ankur'
function setup() {
  let t = 1_000_000
  const reg = new SessionRegistry(HOME, () => t)
  const cb = vi.fn()
  reg.onChange(cb)
  return { reg, cb, tick: (ms: number) => { t += ms }, now: () => t }
}
const sess = (state: 'working' | 'idle' | 'waiting' | 'ended', extra: Record<string, unknown> = {}): AgentEvent =>
  ({ kind: 'session', sessionId: 's1', cwd: '/Users/ankur/Projects/yuri', state, at: 5, term: 'w0t0p0:ABC', ...extra }) as AgentEvent

describe('SessionRegistry', () => {
  it('maps a session event to a user NotchSession', () => {
    const { reg } = setup()
    reg.apply('claude', sess('working', { model: 'opus' }))
    const [s] = reg.list()
    expect(s).toMatchObject({ id: 'claude:s1', agent: 'claude', source: 'user', name: 'yuri', folder: '~/Projects/yuri', where: 'iTerm', state: 'working', model: 'opus', updatedAt: 5, pending: [] })
  })

  it('never shows the <synthetic> model and keeps the last real one', () => {
    const { reg } = setup()
    reg.apply('claude', sess('working', { model: '<synthetic>' }))
    expect(reg.list()[0].model).toBeUndefined()
    reg.apply('claude', sess('working', { model: 'opus' }))
    reg.apply('claude', sess('idle', { model: '<synthetic>' }))
    reg.setInfo('claude', 's1', { model: '<synthetic>' })
    expect(reg.list()[0].model).toBe('opus')
  })

  it('working → request → asks → removed → working', () => {
    const { reg } = setup()
    reg.apply('claude', sess('working'))
    reg.addRequest('claude', 's1', 'aw-1')
    expect(reg.list()[0].state).toBe('asks')
    reg.removeRequest('aw-1')
    expect(reg.list()[0].state).toBe('working')
  })

  it('stays asks until every request is gone', () => {
    const { reg } = setup()
    reg.apply('claude', sess('working'))
    reg.addRequest('claude', 's1', 'a')
    reg.addRequest('claude', 's1', 'b')
    reg.removeRequest('a')
    expect(reg.list()[0].state).toBe('asks')
    reg.removeRequest('b')
    expect(reg.list()[0].state).toBe('working')
  })

  it('unknown request id is a no-op and does not fire', () => {
    const { reg, cb } = setup()
    reg.removeRequest('nope')
    expect(cb).not.toHaveBeenCalled()
  })

  it('ended shows done, then is pruned after the linger', () => {
    const { reg, tick, cb } = setup()
    reg.apply('claude', sess('working'))
    reg.apply('claude', sess('ended'))
    expect(reg.list()[0].state).toBe('done')
    tick(ENDED_LINGER_MS - 1)
    reg.prune()
    expect(reg.list()).toHaveLength(1)
    cb.mockClear()
    tick(1)
    reg.prune()
    expect(reg.list()).toHaveLength(0)
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('drops an idle OpenCode or agy row after 30 min with no activity (they report no session end)', () => {
    for (const agent of ['opencode', 'antigravity'] as const) {
      const { reg, tick } = setup()
      reg.apply(agent, sess('idle'))
      tick(IDLE_DROP_MS - 1)
      reg.prune()
      expect(reg.list()).toHaveLength(1)
      tick(1)
      reg.prune()
      expect(reg.list()).toHaveLength(0)
    }
  })

  it('keeps an idle Claude row, a working row and a row with a pending request past 30 min', () => {
    const { reg, tick } = setup()
    reg.apply('claude', sess('idle', { sessionId: 'c1' }))
    reg.apply('opencode', sess('working', { sessionId: 'o1' }))
    reg.apply('opencode', sess('idle', { sessionId: 'o2' }))
    reg.addRequest('opencode', 'o2', 'aw-1')
    tick(IDLE_DROP_MS + 1)
    reg.prune()
    expect(reg.list().map((s) => s.id).sort()).toEqual(['claude:c1', 'opencode:o1', 'opencode:o2'])
  })

  it('drops a silent session after 6h', () => {
    const { reg, tick } = setup()
    reg.apply('claude', sess('idle'))
    tick(SILENT_DROP_MS - 1)
    reg.prune()
    expect(reg.list()).toHaveLength(1)
    tick(1)
    reg.prune()
    expect(reg.list()).toHaveLength(0)
  })

  it('prune fires only when something was removed', () => {
    const { reg, cb } = setup()
    reg.apply('claude', sess('idle'))
    cb.mockClear()
    reg.prune()
    expect(cb).not.toHaveBeenCalled()
  })

  it('derives where from term', () => {
    const { reg } = setup()
    reg.apply('claude', sess('idle', { term: '' }))
    reg.apply('opencode', { ...sess('idle'), term: undefined } as AgentEvent)
    expect(reg.list().map((s) => s.where)).toEqual(['Terminal', 'Terminal'])
  })

  it('tildes only a real home prefix', () => {
    const { reg } = setup()
    reg.apply('claude', sess('idle', { sessionId: 'a', cwd: '/Users/ankur' }))
    reg.apply('claude', sess('idle', { sessionId: 'b', cwd: '/Users/ankurx/p' }))
    const by = Object.fromEntries(reg.list().map((s) => [s.id, s.folder]))
    expect(by['claude:a']).toBe('~')
    expect(by['claude:b']).toBe('/Users/ankurx/p')
  })

  it('resolved with no session creates nothing; approval creates one without a request', () => {
    const { reg, cb } = setup()
    reg.apply('claude', { kind: 'resolved', nativeId: 'x' })
    expect(reg.list()).toHaveLength(0)
    expect(cb).not.toHaveBeenCalled()
    reg.apply('claude', { kind: 'approval', sessionId: 's9', cwd: '/tmp/p', at: 7, title: 't', canAnswer: true, canAlways: false, raw: {} })
    const [s] = reg.list()
    expect(s).toMatchObject({ id: 'claude:s9', name: 'p', updatedAt: 7 })
    expect(s.state).toBe('working')
  })

  it('fires once per real change, not for no-ops', () => {
    const { reg, cb } = setup()
    reg.apply('claude', sess('working'))
    expect(cb).toHaveBeenCalledTimes(1)
    reg.apply('claude', sess('working'))
    expect(cb).toHaveBeenCalledTimes(1)
    reg.setInfo('claude', 's1', { model: 'm' })
    expect(cb).toHaveBeenCalledTimes(2)
    reg.setInfo('claude', 's1', { model: 'm' })
    reg.setInfo('claude', 'ghost', { model: 'm' })
    expect(cb).toHaveBeenCalledTimes(2)
  })

  it('unsubscribe stops callbacks', () => {
    const { reg } = setup()
    const f = vi.fn()
    const off = reg.onChange(f)
    off()
    reg.apply('claude', sess('working'))
    expect(f).not.toHaveBeenCalled()
  })

  it('never silently drops a session with a pending request; addRequest refreshes lastSeen', () => {
    const { reg, tick } = setup()
    reg.apply('opencode', sess('working'))
    reg.addRequest('opencode', 's1', 'r1')
    tick(SILENT_DROP_MS + 1)
    reg.prune()
    expect(reg.list()).toHaveLength(1)
    reg.removeRequest('r1')
    tick(SILENT_DROP_MS - 1)
    reg.prune()
    expect(reg.list()).toHaveLength(1)
    reg.addRequest('opencode', 's1', 'r2')
    reg.removeRequest('r2')
    tick(SILENT_DROP_MS - 1)
    reg.prune()
    expect(reg.list()).toHaveLength(1)
  })

  it('ended clears pending requests so the row is done; later removeRequest is a no-op', () => {
    const { reg, cb } = setup()
    reg.apply('claude', sess('working'))
    reg.addRequest('claude', 's1', 'r1')
    reg.apply('claude', sess('ended'))
    expect(reg.list()[0].state).toBe('done')
    cb.mockClear()
    reg.removeRequest('r1')
    expect(cb).not.toHaveBeenCalled()
  })

  it('an approval on a lingering ended session clears endedAt', () => {
    const { reg, tick } = setup()
    reg.apply('claude', sess('ended'))
    tick(ENDED_LINGER_MS - 1)
    reg.apply('claude', { kind: 'approval', sessionId: 's1', at: 9, title: 't', canAnswer: true, canAlways: false, raw: {} })
    tick(ENDED_LINGER_MS * 2)
    reg.prune()
    expect(reg.list()).toHaveLength(1)
  })

  it('dropAgent removes only that agent\'s rows and their requests, firing once', () => {
    const { reg, cb } = setup()
    reg.apply('opencode', sess('working'))
    reg.apply('claude', sess('working'))
    reg.addRequest('opencode', 's1', 'r1')
    cb.mockClear()
    reg.dropAgent('opencode')
    expect(reg.list().map((s) => s.id)).toEqual(['claude:s1'])
    expect(cb).toHaveBeenCalledTimes(1)
    reg.removeRequest('r1') // its owner is gone: a no-op
    reg.dropAgent('opencode')
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('maps waiting', () => {
    const { reg } = setup()
    reg.apply('claude', sess('waiting'))
    expect(reg.list()[0].state).toBe('waiting')
  })

  it('setInfo model and updatedAt show in list()', () => {
    const { reg } = setup()
    reg.apply('claude', sess('idle'))
    reg.setInfo('claude', 's1', { model: 'sonnet', updatedAt: 99 })
    expect(reg.list()[0]).toMatchObject({ model: 'sonnet', updatedAt: 99 })
  })

  it('revives after ended', () => {
    const { reg, tick } = setup()
    reg.apply('claude', sess('ended'))
    reg.apply('claude', sess('working'))
    tick(ENDED_LINGER_MS * 2)
    reg.prune()
    expect(reg.list()[0].state).toBe('working')
  })

  it('names a cwd-less session after its agent', () => {
    const { reg } = setup()
    reg.apply('opencode', { kind: 'session', sessionId: 'z', state: 'idle', at: 1 })
    expect(reg.list()[0]).toMatchObject({ name: 'opencode', folder: undefined })
  })

  it('list() exposes sessionId, raw cwd and term', () => {
    const { reg } = setup()
    reg.apply('claude', sess('working'))
    expect(reg.list()[0]).toMatchObject({ sessionId: 's1', cwd: '/Users/ankur/Projects/yuri', term: 'w0t0p0:ABC' })
    expect(reg.list()[0].viaServer).toBeUndefined()
  })

  it('markViaServer is sticky and suppresses term', () => {
    const { reg, cb } = setup()
    reg.apply('opencode', sess('working'))
    cb.mockClear()
    reg.markViaServer('opencode', 's1')
    expect(cb).toHaveBeenCalledTimes(1)
    reg.apply('opencode', sess('idle'))
    const s = reg.list()[0]
    expect(s.viaServer).toBe(true)
    expect(s.term).toBeUndefined()
  })
})
