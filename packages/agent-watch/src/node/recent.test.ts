import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { contextTokensFromUsage, listRecentSessions } from './recent.js'

const DAY = 86_400_000
const NOW = Date.parse('2026-10-21T12:00:00.000Z')
let home: string
beforeEach(() => {
  home = fs.mkdtempSync('/tmp/aw-recent-')
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

function claudeFile(slug: string, id: string, lines: unknown[], ageMs: number): string {
  const dir = path.join(home, '.claude', 'projects', slug)
  fs.mkdirSync(dir, { recursive: true })
  const f = path.join(dir, `${id}.jsonl`)
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  const t = new Date(NOW - ageMs)
  fs.utimesSync(f, t, t)
  return f
}
const userLine = (text: unknown, cwd = '/p/app') => ({ type: 'user', cwd, message: { role: 'user', content: text } })

type Rows = Record<string, unknown[]>
/** Fake handle: dispatches on a substring of the SQL. */
const fakeDb = (rows: Rows) => ({
  prepare: (sql: string) => {
    const key = Object.keys(rows).find((k) => sql.includes(k))
    if (!key) throw new Error('no such table')
    return { all: () => rows[key], get: () => rows[key][0] }
  },
})
const touch = (rel: string) => {
  const f = path.join(home, rel)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, '')
}
/** An OpencodeHistory that lists these sessions (the daemon's OpencodeWatch in production). */
const history = (rows: Array<{ id: string; title: string; directory: string; updated: number }>) => ({
  listSessions: async () => rows,
  messages: async () => [],
})
const AGY = '.gemini/antigravity-cli/conversation_summaries.db'

describe('listRecentSessions', () => {
  it('merges the agents newest first', async () => {
    claudeFile('-p-app', 'c1', [userLine('fix the bug')], 2 * 3600_000)
    touch(AGY)
    const opencode = history([{ id: 'o1', title: 'oc work', directory: '/p/oc', updated: NOW - 1 * 3600_000 }])
    const openDb = () =>
      fakeDb({
        conversation_summaries: [
          { conversation_id: 'a1', title: 'agy work', workspace_uris: '["file:///p/agy","file:///p/other"]', last_modified_time: new Date(NOW - 3 * 3600_000).toISOString().replace('T', ' ').replace('Z', '+00:00') },
        ],
      })
    const out = await listRecentSessions({ home, openDb, opencode, now: () => NOW })
    expect(out.map((s) => [s.agent, s.sessionId])).toEqual([['opencode', 'o1'], ['claude', 'c1'], ['antigravity', 'a1']])
    expect(out[0]).toMatchObject({ title: 'oc work', cwd: '/p/oc' })
    expect(out[1]).toMatchObject({ title: 'fix the bug', cwd: '/p/app' })
    expect(out[2]).toMatchObject({ title: 'agy work', cwd: '/p/agy' })
  })

  it('drops sessions older than the cutoff and caps at the limit', async () => {
    claudeFile('-p-app', 'old', [userLine('old')], 31 * DAY)
    for (let i = 0; i < 5; i++) claudeFile('-p-app', `n${i}`, [userLine(`n${i}`)], (i + 1) * 3600_000)
    const all = await listRecentSessions({ home, now: () => NOW })
    expect(all.map((s) => s.sessionId)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4'])
    expect((await listRecentSessions({ home, now: () => NOW, limit: 2 })).map((s) => s.sessionId)).toEqual(['n0', 'n1'])
    expect((await listRecentSessions({ home, now: () => NOW, days: 40 })).map((s) => s.sessionId)).toContain('old')
  })

  it('head-reads a huge Claude file: title from the first user text, bounded', async () => {
    const big = 'x'.repeat(5 * 1024 * 1024)
    const f = claudeFile('-p-app', 'big', [{ type: 'summary' }, userLine([{ type: 'text', text: 'hello   there' }])], 1000)
    fs.appendFileSync(f, JSON.stringify(userLine(big)) + '\n')
    expect(fs.statSync(f).size).toBeGreaterThan(5 * 1024 * 1024)
    const out = await listRecentSessions({ home, now: () => NOW })
    expect(out).toHaveLength(1)
    expect(out[0].title).toBe('hello there')
  })

  it('does not find a first prompt beyond the 64 KB head, and trims titles to 120 chars', async () => {
    claudeFile('-p-a', 'late', [userLine('y'.repeat(200_000))], 1000)
    const long = claudeFile('-p-b', 'long', [userLine('z'.repeat(5000))], 2000)
    expect(fs.existsSync(long)).toBe(true)
    const out = await listRecentSessions({ home, now: () => NOW })
    // the 200 KB single line is cut in the head read: no parsable title, so a fallback label
    expect(out.find((s) => s.sessionId === 'late')?.title).toBe('(untitled)')
    expect(out.find((s) => s.sessionId === 'long')?.title).toHaveLength(120)
  })

  it('skips invalid session ids', async () => {
    claudeFile('-p-app', 'ok', [userLine('a')], 1000)
    claudeFile('-p-app', 'bad id', [userLine('b')], 1000)
    const opencode = history([{ id: '..', title: 't', directory: '/x', updated: NOW }, { id: 'a/b', title: 't', directory: '/x', updated: NOW }])
    expect((await listRecentSessions({ home, opencode, now: () => NOW })).map((s) => s.sessionId)).toEqual(['ok'])
  })

  it('missing or throwing databases leave that agent absent and never throw', async () => {
    claudeFile('-p-app', 'c1', [userLine('a')], 1000)
    expect((await listRecentSessions({ home, now: () => NOW })).map((s) => s.agent)).toEqual(['claude'])
    touch(AGY)
    const boom = () => { throw new Error('locked') }
    const down = { listSessions: async () => { throw new Error('not running') }, messages: async () => [] }
    expect((await listRecentSessions({ home, openDb: boom, opencode: down, now: () => NOW })).map((s) => s.agent)).toEqual(['claude'])
    expect(await listRecentSessions({ home: '/nonexistent/zzz', now: () => NOW })).toEqual([])
  })

  it('OpenCode rows come from the injected history: asked for the limit, old and untitled rows handled', async () => {
    const asked: unknown[] = []
    const opencode = {
      listSessions: async (o: unknown) => {
        asked.push(o)
        return [
          { id: 'o1', title: '', directory: '', updated: NOW - 1000 },
          { id: 'o2', title: 'old', directory: '/p', updated: NOW - 40 * DAY },
        ]
      },
      messages: async () => [],
    }
    const out = await listRecentSessions({ home, opencode, now: () => NOW, limit: 7 })
    expect(asked).toEqual([{ limit: 7 }])
    expect(out).toEqual([{ agent: 'opencode', sessionId: 'o1', title: '(untitled)', updatedAt: NOW - 1000 }])
  })
})

describe('hermes recent sessions', () => {
  const HM = '.hermes/state.db'
  const secs = (ms: number) => ms / 1000
  it('lists top-level, unarchived sessions from state.db (seconds → ms), merged newest first', async () => {
    claudeFile('-p-app', 'c1', [userLine('fix the bug')], 5 * 3600_000)
    touch(HM)
    const seen: string[] = []
    const openDb = (p: string) => {
      expect(p).toBe(path.join(home, HM))
      return {
        prepare: (sql: string) => {
          seen.push(sql)
          return {
            all: (...a: unknown[]) => {
              expect(a[0]).toBeCloseTo(secs(NOW - 30 * DAY), 3) // cutoff in seconds
              return [
                { id: '20261021_100000_ab12', title: 'Refactor auth', cwd: '/p/h', updated: secs(NOW - 1 * 3600_000) },
                { id: '20261020_090000_cd34', title: null, cwd: null, updated: secs(NOW - 8 * 3600_000) },
                { id: 'bad id', title: 'x', cwd: '/x', updated: secs(NOW) },
                { id: '..', title: 'x', cwd: '/x', updated: secs(NOW) },
                { id: 'old', title: 'x', cwd: '/x', updated: secs(NOW - 40 * DAY) },
                { id: 'nan', title: 'x', cwd: '/x', updated: 'soon' },
              ]
            },
            get: () => undefined,
          }
        },
      }
    }
    const out = await listRecentSessions({ home, openDb, now: () => NOW })
    expect(out.map((s) => [s.agent, s.sessionId])).toEqual([['hermes', '20261021_100000_ab12'], ['claude', 'c1'], ['hermes', '20261020_090000_cd34']])
    expect(out[0]).toMatchObject({ title: 'Refactor auth', cwd: '/p/h', updatedAt: NOW - 3600_000 })
    expect(out[2]).toMatchObject({ title: '(untitled)' })
    expect(out[2]!.cwd).toBeUndefined()
    expect(seen[0]).toContain('parent_session_id IS NULL')
    expect(seen[0]).toContain('archived = 0')
    expect(seen[0]).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i)
  })
  it('a missing or throwing state.db leaves Hermes absent', async () => {
    expect(await listRecentSessions({ home, openDb: () => fakeDb({ 'FROM sessions': [] }), now: () => NOW })).toEqual([])
    touch(HM)
    expect(await listRecentSessions({ home, openDb: () => { throw new Error('locked') }, now: () => NOW })).toEqual([])
  })
})

describe('contextTokensFromUsage', () => {
  it('sums input, cache read and cache creation tokens', async () => {
    expect(contextTokensFromUsage({ input_tokens: 10_000, cache_read_input_tokens: 80_000, cache_creation_input_tokens: 4_000 })).toBe(94_000)
    expect(contextTokensFromUsage({ input_tokens: 312_000 })).toBe(312_000)
  })
  it('is undefined without usable usage', async () => {
    expect(contextTokensFromUsage(undefined)).toBeUndefined()
    expect(contextTokensFromUsage({})).toBeUndefined()
    expect(contextTokensFromUsage({ input_tokens: -5 })).toBeUndefined()
  })
})
