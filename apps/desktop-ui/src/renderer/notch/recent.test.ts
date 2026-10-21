import { describe, expect, it } from 'vitest'
import type { NotchSession } from '@yuri/agent-watch'
import { AGENT_LABEL, CLAUDE_LIMITS_NOTE, filterRecent, formatTokens, relativeTime, usageStripModel, type RecentRow } from './recent'

const row = (o: Partial<RecentRow> = {}): RecentRow => ({ agent: 'claude', sessionId: 's1', title: 'Fix the login bug', cwd: '/Users/a/api', updatedAt: 1000, ...o })

describe('filterRecent', () => {
  const list = [
    row(),
    row({ agent: 'opencode', sessionId: 's2', title: 'Refactor (parser) *fast*', cwd: '/Users/a/tools' }),
    row({ agent: 'antigravity', sessionId: 's3', title: 'Write docs', cwd: undefined }),
    row({ agent: 'hermes', sessionId: 's4', title: 'Tidy notes', cwd: '/Users/a/notes' }),
  ]
  it('returns everything for a blank query', () => {
    expect(filterRecent(list, '')).toBe(list)
    expect(filterRecent(list, '   ')).toBe(list)
  })
  it('matches title, folder and agent label case-insensitively', () => {
    expect(filterRecent(list, 'LOGIN').map((r) => r.sessionId)).toEqual(['s1'])
    expect(filterRecent(list, '/tools').map((r) => r.sessionId)).toEqual(['s2'])
    expect(filterRecent(list, 'antigrav').map((r) => r.sessionId)).toEqual(['s3'])
    expect(filterRecent(list, 'claude code').map((r) => r.sessionId)).toEqual(['s1'])
    expect(filterRecent(list, 'hermes').map((r) => r.sessionId)).toEqual(['s4'])
    expect(AGENT_LABEL.hermes).toBe('Hermes')
  })
  it('treats regex characters as plain text', () => {
    expect(filterRecent(list, '(parser)').map((r) => r.sessionId)).toEqual(['s2'])
    expect(filterRecent(list, '*fast*').map((r) => r.sessionId)).toEqual(['s2'])
    expect(() => filterRecent(list, '(')).not.toThrow()
    expect(filterRecent(list, '\\')).toEqual([])
    expect(filterRecent(list, '.*')).toEqual([])
  })
  it('does not mutate and keeps the order', () => {
    const before = [...list]
    expect(filterRecent(list, 'a').length).toBeGreaterThan(0)
    expect(list).toEqual(before)
  })
})

describe('relativeTime', () => {
  const now = 10_000_000_000
  it('reads naturally', () => {
    expect(relativeTime(now - 5_000, now)).toBe('just now')
    expect(relativeTime(now - 5 * 60_000, now)).toBe('5m ago')
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe('3h ago')
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe('2d ago')
    expect(relativeTime(now + 60_000, now)).toBe('just now')
  })
})

describe('usageStripModel', () => {
  const live = (o: Partial<NotchSession>): NotchSession => ({
    id: 'claude:a', agent: 'claude', source: 'user', name: 'api', folder: '~/api', state: 'idle', pending: [], startedAt: 0, updatedAt: 0, ...o,
  })
  const model = (o: Record<string, unknown>) => ({ provider: 'gemini', model: 'm', requests: 0, tokensIn: 0, tokensOut: 0, errors: 0, limit: 20, lastUsedAt: null, lastErrorAt: null, ...o }) as never
  const key = (coolingModels: string[]) => ({ index: 0, masked: '', primary: false, coolingModels })
  it('says Claude limits are not available and has no buckets without a snapshot', () => {
    const m = usageStripModel(null, [], 0)
    expect(m).toEqual({ gemini: [], claudeNote: CLAUDE_LIMITS_NOTE, contexts: [] })
    expect(CLAUDE_LIMITS_NOTE).toBe("Claude limits aren't available")
  })
  it('a cooldown on one gate model marks only that model, never voice/memory/embeddings (real roles)', () => {
    const snap = {
      day: 'd', timeZone: 'z', cooldownUntil: 5000,
      models: [
        model({ model: 'flash-lite', role: 'wake', requests: 7 }),
        model({ model: 'flash', role: 'classifier', requests: 3 }),
        model({ model: 'flash-mem', role: 'memory', requests: 1 }),
        model({ model: 'embed', role: 'embeddings', requests: 4, limit: null }),
        model({ model: 'live', role: 'voice', requests: 2, limit: null }),
        model({ provider: 'other', model: 'x' }),
      ],
      geminiKeys: [key(['flash-lite']), key(['flash-lite', 'flash'])],
    } as never
    const m = usageStripModel(snap, [], 1000)
    expect(m.gemini.map((b) => [b.label, b.coolingDown])).toEqual([
      ['wake', true], ['classifier', false], ['memory', false], ['embeddings', false], ['voice', false],
    ])
    expect(m.gemini[0]).toMatchObject({ id: 'gemini/flash-lite', used: 7, limit: 20 })
  })
  it('the voice chip never shows a limit (the Live model has no 20/day cap), even if the snapshot carries one', () => {
    const snap = { day: '', timeZone: '', cooldownUntil: 0, models: [model({ model: 'live', role: 'voice', requests: 2, limit: 20 })] } as never
    expect(usageStripModel(snap, [], 1).gemini[0]).toMatchObject({ label: 'voice', used: 2, limit: null })
  })
  it('a global cooldown with no per-key detail marks nothing', () => {
    const snap = { day: '', timeZone: '', cooldownUntil: 9999, models: [model({ model: 'live', role: 'voice' })] } as never
    expect(usageStripModel(snap, [], 1).gemini[0]!.coolingDown).toBe(false)
  })
  it('chips are keyed by model id and labels tell models sharing a role apart', () => {
    const snap = { day: '', timeZone: '', cooldownUntil: 0, models: [model({ model: 'a', role: 'wake' }), model({ model: 'b', role: 'wake' }), model({ model: 'c' })] } as never
    const g = usageStripModel(snap, [], 0).gemini
    expect(new Set(g.map((b) => b.id)).size).toBe(3)
    expect(g.map((b) => b.label)).toEqual(['wake · a', 'wake · b', 'c'])
  })
  it('lists live Claude sessions with a context token count', () => {
    const m = usageStripModel(null, [
      live({ id: 'claude:a', name: 'api', contextTokens: 84_000 }),
      live({ id: 'claude:c', name: 'none' }),
      live({ id: 'opencode:d', agent: 'opencode', contextTokens: 10 }),
    ], 0)
    expect(m.contexts).toEqual([{ id: 'claude:a', name: 'api', tokens: 84_000 }])
  })
})

describe('formatTokens', () => {
  it('abbreviates', () => {
    expect([formatTokens(84_000), formatTokens(840), formatTokens(312_400), formatTokens(1_000_000), formatTokens(1_250_000)]).toEqual(['84k', '840', '312k', '1M', '1.3M'])
  })
})
