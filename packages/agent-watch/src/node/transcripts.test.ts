import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeProjectSlug } from './adapters/claude.js'
import { lastAssistantReply, opencodeV2Entries, readTranscript } from './transcripts.js'

let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-tr-'))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const jl = (rows: unknown[]) => rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n'
const put = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body)
}

describe('claude', () => {
  const cwd = '/work/my_app'
  const file = () => path.join(home, '.claude', 'projects', claudeProjectSlug(cwd), 's1.jsonl')
  const rows = [
    { type: 'queue-operation' },
    { type: 'user', timestamp: '2026-10-21T10:00:00Z', message: { role: 'user', content: 'fix the bug' } },
    { type: 'assistant', timestamp: '2026-10-21T10:00:01Z', message: { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'On it.' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/a.ts', old_string: 'x', new_string: 'y' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: '/b.ts', content: 'hello' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'All done.' }] } },
  ]

  it('maps roles, tools and diffs; skips noise and malformed lines', async () => {
    put(file(), jl([...rows.slice(0, 3), 'not json{', ...rows.slice(3)]))
    const t = await readTranscript('claude', 's1', { cwd, home })
    expect(t.map((e) => e.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'tool', 'assistant'])
    expect(t[0]).toMatchObject({ text: 'fix the bug', at: Date.parse('2026-10-21T10:00:00Z') })
    expect(t[2]).toMatchObject({ tool: 'Edit', diff: { file: '/a.ts', before: 'x', after: 'y' } })
    expect(t[3]).toMatchObject({ tool: 'Write', diff: { file: '/b.ts', after: 'hello' } })
    expect(t[3].diff?.before).toBeUndefined()
    expect(t[4]).toMatchObject({ tool: 'Bash', text: 'ls' })
    expect(lastAssistantReply(t)).toBe('All done.')
  })
  it('MultiEdit gives one entry per edit', async () => {
    put(file(), jl([{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'MultiEdit', input: { file_path: '/m.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] } }] } }]))
    const t = await readTranscript('claude', 's1', { cwd, home })
    expect(t.map((e) => e.diff)).toEqual([{ file: '/m.ts', before: 'a', after: 'b' }, { file: '/m.ts', before: 'c', after: 'd' }])
  })
  it('limit keeps the newest, oldest first; reads only the tail of a big file', async () => {
    const big = Array.from({ length: 300 }, (_, i) => ({ type: 'user', message: { content: `m${i}` } }))
    put(file(), jl(big))
    const t = await readTranscript('claude', 's1', { cwd, home, limit: 3 })
    expect(t.map((e) => e.text)).toEqual(['m297', 'm298', 'm299'])
    expect(await readTranscript('claude', 's1', { cwd, home })).toHaveLength(200)
  })
  it('tail window: drops a cut first line even when its remainder parses as JSON', async () => {
    const inner = '{"type":"user","message":{"content":"INNER"}}'
    const body = '{"a":1}' + inner + '\n' + jl([{ type: 'user', message: { content: 'last' } }])
    put(file(), body)
    const tailBytes = Buffer.byteLength(body) - Buffer.byteLength('{"a":1}')
    const t = await readTranscript('claude', 's1', { cwd, home, tailBytes })
    expect(t.map((e) => e.text)).toEqual(['last'])
  })
  it('tail window: a multi-byte char split at the seek boundary does not break later lines', async () => {
    const first = jl([{ type: 'user', message: { content: 'caf\u00e9 \u{1F600} first' } }])
    const rest = jl([{ type: 'user', message: { content: 'na\u00efve second' } }, { type: 'user', message: { content: 'third \u2603' } }])
    put(file(), first + rest)
    // start one byte into the 2-byte e-acute
    const tailBytes = Buffer.byteLength(first + rest) - (Buffer.byteLength('{"type":"user","message":{"content":"caf') + 1)
    const t = await readTranscript('claude', 's1', { cwd, home, tailBytes })
    expect(t.map((e) => e.text)).toEqual(['na\u00efve second', 'third \u2603'])
  })
  it('a file smaller than the window keeps its first line', async () => {
    put(file(), jl([{ type: 'user', message: { content: 'one' } }, { type: 'user', message: { content: 'two' } }]))
    expect((await readTranscript('claude', 's1', { cwd, home })).map((e) => e.text)).toEqual(['one', 'two'])
    expect((await readTranscript('claude', 's1', { cwd, home, tailBytes: 1_000_000 })).map((e) => e.text)).toEqual(['one', 'two'])
  })
  it('rejects session ids that could escape the folder', async () => {
    put(path.join(home, '.claude', 'projects', 'x.jsonl'), jl([{ type: 'user', message: { content: 'secret' } }]))
    for (const id of ['../x', 'a/b', '..', '.', '', '/etc/x']) {
      expect(await readTranscript('claude', id, { cwd: '/', home })).toEqual([])
    }
  })
  it('clips large diff sides', async () => {
    put(file(), jl([{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: '/big', content: 'z'.repeat(50_000) } }] } }]))
    const d = (await readTranscript('claude', 's1', { cwd, home }))[0].diff
    expect(d?.after?.length).toBeLessThan(4100)
    expect(d?.after?.endsWith('…')).toBe(true)
  })
  it('missing file, missing cwd -> []', async () => {
    expect(await readTranscript('claude', 'nope', { cwd, home })).toEqual([])
    expect(await readTranscript('claude', 's1', { home })).toEqual([])
  })
})

describe('antigravity', () => {
  const file = () => path.join(home, '.gemini', 'antigravity-cli', 'brain', 'c1', '.system_generated', 'logs', 'transcript.jsonl')
  it('maps user, assistant, tool calls (JSON-quoted args) and write diffs', async () => {
    put(file(), jl([
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-10-20T18:36:02Z', content: '<USER_REQUEST>\ncount files\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>' },
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: '"find . | wc -l"' } }, { name: 'write_file', args: { Path: '"/w.txt"', Content: '"hi\\nthere"', Overwrite: 'true' } }] },
      'garbage',
      { step_index: 2, type: 'GENERIC', content: 'tool output' },
      { step_index: 3, type: 'PLANNER_RESPONSE', content: 'There are 5 files.' },
    ]))
    const t = await readTranscript('antigravity', 'c1', { home })
    expect(t.map((e) => e.role)).toEqual(['user', 'tool', 'tool', 'assistant'])
    expect(t[0].text).toBe('count files')
    expect(t[1]).toMatchObject({ tool: 'run_command', text: 'find . | wc -l' })
    expect(t[2]).toMatchObject({ tool: 'write_file', diff: { file: '/w.txt', after: 'hi\nthere' } })
    expect(lastAssistantReply(t)).toBe('There are 5 files.')
  })
  it('limit and missing file', async () => {
    put(file(), jl(Array.from({ length: 5 }, (_, i) => ({ type: 'PLANNER_RESPONSE', content: `a${i}` }))))
    expect((await readTranscript('antigravity', 'c1', { home, limit: 2 })).map((e) => e.text)).toEqual(['a3', 'a4'])
    expect(await readTranscript('antigravity', 'zz', { home })).toEqual([])
    for (const id of ['../c1', 'a/b', '..']) expect(await readTranscript('antigravity', id, { home })).toEqual([])
  })
})

describe('opencode (v2 messages, through the injected history)', () => {
  // GET /api/session/{id}/message, newest first (fixture shapes: brain/__fixtures__/v2/message-list.json).
  const v2 = [
    { id: 'm5', type: 'idle', outcome: 'succeeded', time: { created: 5 } },
    { id: 'm4', type: 'assistant', time: { created: 4 }, content: [{ type: 'text', text: 'Finished.' }] },
    {
      id: 'm3', type: 'assistant', time: { created: 3 }, content: [
        { type: 'reasoning', text: 'thinking…' },
        { type: 'tool', name: 'edit', state: { status: 'completed', input: { filePath: '/e.ts', oldString: 'a', newString: 'b' } } },
        { type: 'tool', name: 'write', state: { input: { filePath: '/w.ts', content: 'c' } } },
        { type: 'tool', name: 'shell', state: { input: { command: 'ls' } } },
      ],
    },
    { id: 'm2', type: 'system', time: { created: 2 }, text: 'noise' },
    { id: 'm1', type: 'user', time: { created: 1 }, text: 'hello' },
  ]

  it('maps user text, assistant text and tool calls oldest first; edit/write -> diff', async () => {
    const t = opencodeV2Entries(v2)
    expect(t.map((e) => e.role)).toEqual(['user', 'tool', 'tool', 'tool', 'assistant'])
    expect(t[0]).toMatchObject({ text: 'hello', at: 1 })
    expect(t[1]).toMatchObject({ tool: 'edit', diff: { file: '/e.ts', before: 'a', after: 'b' } })
    expect(t[2]).toMatchObject({ tool: 'write', diff: { file: '/w.ts', after: 'c' } })
    expect(t[3]).toMatchObject({ tool: 'shell', text: 'ls' })
    expect(lastAssistantReply(t)).toBe('Finished.')
    expect(opencodeV2Entries('garbage' as never)).toEqual([])
  })

  it('reads through the injected history; [] without one, when it throws, or for an unsafe id', async () => {
    const asked: Array<[string, number]> = []
    const opencode = {
      listSessions: async () => [],
      messages: async (id: string, limit: number) => { asked.push([id, limit]); return opencodeV2Entries(v2) },
    }
    expect((await readTranscript('opencode', 'ses1', { home, opencode })).map((e) => e.text)).toEqual(['hello', '/e.ts', '/w.ts', 'ls', 'Finished.'])
    expect((await readTranscript('opencode', 'ses1', { home, opencode, limit: 1 })).map((e) => e.text)).toEqual(['Finished.'])
    expect(asked).toEqual([['ses1', 200], ['ses1', 1]])
    expect(await readTranscript('opencode', 'ses1', { home })).toEqual([])
    expect(await readTranscript('opencode', 'ses1', { home, opencode: { ...opencode, messages: async () => { throw new Error('down') } } })).toEqual([])
    expect(await readTranscript('opencode', '../x', { home, opencode })).toEqual([])
  })
})

describe('hermes', () => {
  const DB = () => path.join(home, '.hermes', 'state.db')
  const fake = (rows: object[], onSql?: (sql: string, args: unknown[]) => void) => (p: string) => {
    expect(p).toBe(DB())
    return { prepare: (sql: string) => ({ get: () => undefined, all: (...a: unknown[]) => (onSql?.(sql, a), [...rows].reverse()) }) } // real SQL is newest-first
  }
  const m = (role: string, content: string | null, t: number, extra: object = {}) => ({ role, content, timestamp: t, ...extra })
  const call = (name: string, args: object) => JSON.stringify([{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }])

  it('maps user/assistant text and tool calls (with diffs); skips tool results and empty content', async () => {
    put(DB(), '')
    const rows = [
      m('user', 'fix it', 1700000000),
      m('assistant', 'On it.', 1700000001, { tool_calls: call('write_file', { path: '/w.ts', content: 'c' }) }),
      m('tool', 'ok', 1700000002, { tool_name: 'write_file' }),
      m('assistant', null, 1700000003, { tool_calls: call('terminal', { command: 'ls' }) }),
      m('assistant', '   ', 1700000004),
      m('assistant', 'Done.', 1700000005, { tool_calls: 'not json' }),
    ]
    const t = await readTranscript('hermes', 's1', { home, openDb: fake(rows) })
    expect(t.map((e) => e.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'assistant'])
    expect(t[0]).toMatchObject({ text: 'fix it', at: 1700000000_000 })
    expect(t[2]).toMatchObject({ tool: 'write_file', diff: { file: '/w.ts', after: 'c' } })
    expect(t[3]).toMatchObject({ tool: 'terminal', text: 'ls' })
    expect(lastAssistantReply(t)).toBe('Done.')
    expect((await readTranscript('hermes', 's1', { home, openDb: fake(rows), limit: 1 })).map((e) => e.text)).toEqual(['Done.'])
  })
  it('queries read-only, scoped to the session, newest-first with a bound', async () => {
    put(DB(), '')
    const seen: { sql: string; args: unknown[] }[] = []
    await readTranscript('hermes', 's1', { home, openDb: fake([], (sql, args) => seen.push({ sql, args })), limit: 5 })
    expect(seen[0]!.sql).toMatch(/FROM messages/)
    expect(seen[0]!.sql).toMatch(/ORDER BY timestamp DESC/i)
    expect(seen[0]!.sql).toMatch(/LIMIT \?/)
    expect(seen[0]!.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i)
    expect(seen[0]!.args[0]).toBe('s1')
    expect(seen[0]!.args[seen[0]!.args.length - 1]).toBeGreaterThan(0)
  })
  it('no db file, no openDb, a throwing db or an unsafe id gives []', async () => {
    expect(await readTranscript('hermes', 's1', { home, openDb: fake([m('user', 'x', 1)]) })).toEqual([])
    put(DB(), '')
    expect(await readTranscript('hermes', 's1', { home })).toEqual([])
    expect(await readTranscript('hermes', 's1', { home, openDb: () => { throw new Error('boom') } })).toEqual([])
    expect(await readTranscript('hermes', '../x', { home, openDb: fake([m('user', 'x', 1)]) })).toEqual([])
  })
})

describe('lastAssistantReply', () => {
  it('latest non-empty assistant text, else null', async () => {
    expect(lastAssistantReply([])).toBeNull()
    expect(lastAssistantReply([{ role: 'user', text: 'q' }])).toBeNull()
    expect(lastAssistantReply([{ role: 'assistant', text: 'a' }, { role: 'tool', text: 't' }, { role: 'assistant', text: '  ' }])).toBe('a')
  })
})
