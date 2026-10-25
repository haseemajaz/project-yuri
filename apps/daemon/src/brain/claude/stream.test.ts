import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fromClaudeResult } from '../../spend/usage'
import { classifyFailure, parseClaudeLine, parseClaudeLines, type ClaudeEvent } from './stream'

const fixture = (name: string): string[] =>
  readFileSync(join(__dirname, '__fixtures__', name), 'utf8').split('\n').filter(Boolean)
const events = (name: string): ClaudeEvent[] =>
  fixture(name).map(parseClaudeLine).filter((e): e is ClaudeEvent => e !== null)
type Result = Extract<ClaudeEvent, { type: 'result' }>
const resultOf = (name: string): Result => events(name).find((e): e is Result => e.type === 'result')!

describe('parseClaudeLine', () => {
  it('parses init/assistant/result from stream-think.jsonl', () => {
    const evs = events('stream-think.jsonl')
    expect(evs.map((e) => e.type)).toEqual(['init', 'assistant', 'result'])
    const [init, asst, res] = evs as [any, any, Result]
    expect(init.sessionId).toBe('370b7d13-7102-4ab8-ac1f-ae9ceb2def92')
    expect(init.model).toBe('claude-haiku-5-5')
    expect(init.tools[0]).toBe('Task')
    expect(asst.text).toBe('Hi! What can I help you with today?')
    expect(asst.toolUses).toEqual([])
    expect(res.ok).toBe(true)
    expect(res.subtype).toBe('success')
    expect(res.text).toBeTruthy()
    expect(res.sessionId).toBe(init.sessionId)
  })

  it('usage equals fromClaudeResult', () => {
    const raw = JSON.parse(fixture('stream-think.jsonl').find((l) => l.includes('"type":"result"'))!)
    expect(resultOf('stream-think.jsonl').usage).toEqual(fromClaudeResult(raw))
    expect(resultOf('stream-think.jsonl').usage).not.toBeNull()
  })

  it('reads tool_use and tool_result from stream-tool.jsonl', () => {
    const evs = events('stream-tool.jsonl')
    const withTool = evs.find((e) => e.type === 'assistant' && e.toolUses.length) as any
    expect(withTool.toolUses[0]).toMatchObject({ id: 'toolu_01CifBeBSg5GStkkRAA9ZLXH', name: 'Bash' })
    expect(evs.find((e) => e.type === 'tool_result')).toEqual({
      type: 'tool_result',
      id: 'toolu_01CifBeBSg5GStkkRAA9ZLXH',
      isError: false,
    })
  })

  it('a not-logged-in result is a failure even though subtype says success', () => {
    const r = resultOf('stream-error.jsonl')
    expect(r.ok).toBe(false)
    expect(r.subtype).toBe('success')
    expect(r.errors).toEqual(['Not logged in · Please run /login'])
  })

  it('a deny is an error tool_result and the turn continues to a successful result (synthetic)', () => {
    const evs = events('stream-deny.jsonl')
    expect(evs.map((e) => e.type)).toEqual(['init', 'assistant', 'tool_result', 'assistant', 'result'])
    expect(evs[2]).toMatchObject({ type: 'tool_result', id: 'toolu_deny1', isError: true })
    expect((evs[4] as Result).ok).toBe(true)
  })

  it('marks a sub-agent event with its parent tool_use id (synthetic)', () => {
    const evs = events('stream-subagent.jsonl') as any[]
    expect(evs[1].toolUses[0].name).toBe('Agent')
    expect(evs[1].parentToolUseId).toBeUndefined()
    expect(evs[2]).toMatchObject({ parentToolUseId: 'toolu_agent1' })
    expect(evs[3]).toMatchObject({ type: 'tool_result', parentToolUseId: 'toolu_agent1', isError: true })
    expect(evs[4]).toMatchObject({ type: 'assistant', parentToolUseId: 'toolu_agent1' })
  })

  it('SIGINT yields an error_during_execution result with usage (synthetic)', () => {
    const r = resultOf('stream-sigint.jsonl')
    expect(r).toMatchObject({ ok: false, subtype: 'error_during_execution', text: null })
    expect(r.usage).not.toBeNull()
  })

  it('ignores non-JSON, other shapes and unrelated system events', () => {
    expect(parseClaudeLine('')).toBeNull()
    expect(parseClaudeLine('warning: something on stdout')).toBeNull()
    expect(parseClaudeLine('{"broken":')).toBeNull()
    expect(parseClaudeLine('[1,2]')).toBeNull()
    expect(parseClaudeLine('{"type":"rate_limit_event"}')).toBeNull()
    expect(parseClaudeLine('{"type":"system","subtype":"post_turn_summary"}')).toBeNull()
    expect(parseClaudeLine('{"type":"user","message":{"role":"user","content":"plain"}}')).toBeNull()
  })
})

describe('parseClaudeLines', () => {
  it('yields every tool_result of a user line, and parseClaudeLine returns the first', () => {
    const line = JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'a', is_error: false, content: 'x' },
          { type: 'tool_result', tool_use_id: 'b', is_error: true, content: 'y' },
        ],
      },
    })
    expect(parseClaudeLines(line)).toEqual([
      { type: 'tool_result', id: 'a', isError: false },
      { type: 'tool_result', id: 'b', isError: true },
    ])
    expect(parseClaudeLine(line)).toEqual({ type: 'tool_result', id: 'a', isError: false })
  })
  it('returns [] for noise and one event for other lines', () => {
    expect(parseClaudeLines('nope')).toEqual([])
    expect(parseClaudeLines(fixture('stream-think.jsonl').find((l) => l.includes('"type":"result"'))!)).toHaveLength(1)
  })
})

describe('classifyFailure', () => {
  const r = (text: string | null, errors: string[] = []): Result => ({
    type: 'result',
    ok: false,
    subtype: 'success',
    text,
    errors,
    usage: null,
    sessionId: 's',
  })
  it('not logged in (recorded fixture) → unavailable', () => {
    expect(classifyFailure(resultOf('stream-error.jsonl'), '')).toBe('unavailable')
  })
  it.each([
    'Claude AI usage limit reached|1790000000',
    'You have hit your rate limit',
    'API Error: 429 Too Many Requests',
    'API Error: 529 overloaded_error',
    "You've hit your limit \u00b7 resets 3pm",
    '5-hour limit reached',
    "You've hit your weekly limit",
    'limit reached \u00b7 resets 3pm',
    'resets at 11:30 PM',
  ])('limit shape %s → unavailable', (text) => {
    expect(classifyFailure(r(text), '')).toBe('unavailable')
    expect(classifyFailure(r(null), text)).toBe('unavailable')
  })
  it.each(['model claude-foo not found', 'The model `x` is not available for this account', 'Unknown model: zzz'])(
    '%s → model_unavailable',
    (text) => expect(classifyFailure(r(text), '')).toBe('model_unavailable'),
  )
  it.each([
    'Max turns limit reached',
    'error: context limit reached, compacting',
    'Tool output limit reached',
    'Read failed: line limit reached',
    'cache resets 2 times',
    'Bash command timed out; resets 3 retries',
  ])('benign text %s → error (result text, errors and stderr)', (text) => {
    expect(classifyFailure(r(text), '')).toBe('error')
    expect(classifyFailure(r(null, [text]), '')).toBe('error')
    expect(classifyFailure(r(null), text)).toBe('error')
  })
  it('subtype error_max_turns → error, never unavailable', () => {
    expect(classifyFailure({ ...r('Reached max turns (1)'), subtype: 'error_max_turns' }, '')).toBe('error')
    expect(classifyFailure({ ...r('rate limit'), subtype: 'error_max_turns' }, '')).toBe('error')
  })
  it('stderr is a source only when the result carries no failure text', () => {
    expect(classifyFailure(r('boom'), 'API Error: 429')).toBe('error')
    expect(classifyFailure(r(null), 'API Error: 429')).toBe('unavailable')
  })
  it('anything else → error', () => {
    expect(classifyFailure(r('boom'), '')).toBe('error')
    expect(classifyFailure(r(null), 'Unknown --effort value')).toBe('error')
    expect(classifyFailure(r('tool failed with exit 429000'), '')).toBe('error')
  })
})
