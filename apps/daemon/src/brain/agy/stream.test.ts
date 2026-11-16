import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fixtureLines } from './test-fixtures'
import { classifyAgyFailure, isInterrupted, parseAgyLine, softDenials, type AgyEvent, type AgyResultEvent } from './stream'

const events = (name: string): AgyEvent[] => fixtureLines(name).map((l) => parseAgyLine(l)!)
const resultOf = (name: string): AgyResultEvent =>
  events(name).find((e): e is AgyResultEvent => e.type === 'result')!

describe('parseAgyLine', () => {
  it('parses init/step_update/result; usage tokens incl. thinking; cost absent -> costUsd null', () => {
    const [init, user, a1, a2, res] = events('stream-think.jsonl')
    expect(init).toMatchObject({ type: 'init', conversationId: '58cc5033-1834-4078-9a1d-6acf62dea77a', model: 'gemini-3.8-flash-low' })
    expect((init as Extract<AgyEvent, { type: 'init' }>).tools).toContain('run_command')
    expect(user).toMatchObject({ type: 'step', kind: 'user_input', state: 'DONE' })
    expect(a1).toMatchObject({ kind: 'agent_response', state: 'ACTIVE', textDelta: 'Hi! How can I help you today?' })
    expect(a2).toMatchObject({ state: 'DONE', textDelta: '\n' })
    expect(res).toMatchObject({ type: 'result', status: 'SUCCESS', response: 'Hi! How can I help you today?\n', error: null })
    expect((res as AgyResultEvent).usage).toEqual({ costUsd: null, tokensIn: 11004, tokensOut: 9, tokensCache: 0 })
    const withThinking = parseAgyLine(fixtureLines('stream-steperror.jsonl').at(-1)!) as AgyResultEvent
    expect(withThinking.usage).toEqual({ costUsd: null, tokensIn: 22000, tokensOut: 42, tokensCache: 0 })
  })

  it('parses tool steps with parameters and output', () => {
    const tools = events('stream-tool.jsonl').filter((e) => e.type === 'step' && e.kind === 'tool')
    expect(tools[0]).toMatchObject({ state: 'ACTIVE', tool: { name: 'run_command', parameters: { CommandLine: 'touch agy-ok-hold' } } })
    expect(tools[1]).toMatchObject({ state: 'DONE', tool: { output: expect.stringContaining('exited with code 0') } })
  })

  it('a hook-denied tool step is a tool error while the result stays SUCCESS (R7)', () => {
    const evs = events('stream-steperror.jsonl')
    const denied = evs.find((e) => e.type === 'step' && e.tool?.error)!
    expect(denied).toMatchObject({ state: 'DONE', tool: { name: 'run_command', error: expect.stringContaining('denied by pre-tool hook') } })
    expect(resultOf('stream-steperror.jsonl').status).toBe('SUCCESS')
  })

  it('reads denied_actions from the result', () => {
    expect(resultOf('stream-softdeny.jsonl')).toMatchObject({ status: 'SUCCESS', response: '', deniedActions: ['mcp:CallMcpTool'] })
  })

  it('ignores junk, unknown events and unknown step types; unknown status -> INVALID', () => {
    expect(parseAgyLine('not json')).toBeNull()
    expect(parseAgyLine('[1]')).toBeNull()
    expect(parseAgyLine('{"event":"mystery"}')).toBeNull()
    expect(parseAgyLine('{"event":"step_update","step_update":{"step_type":"zzz","state":"DONE"}}')).toBeNull()
    expect(parseAgyLine('{"event":"result","result":{"status":"WAT"}}')).toMatchObject({ status: 'INVALID' })
  })
})

describe('isInterrupted', () => {
  it('recognises R7 (ERROR + "interrupted") and a literal INTERRUPTED', () => {
    const r = resultOf('stream-interrupted.jsonl')
    expect(r).toMatchObject({ status: 'ERROR', error: 'interrupted' })
    expect(isInterrupted(r)).toBe(true)
    expect(isInterrupted({ ...r, status: 'INTERRUPTED', error: null })).toBe(true)
    expect(isInterrupted(resultOf('stream-error.jsonl'))).toBe(false)
    expect(isInterrupted(null)).toBe(false)
  })
})

describe('classifyAgyFailure', () => {
  it('exit 0 with status ERROR is still a failure the caller must read (error class)', () => {
    const r = { ...resultOf('stream-interrupted.jsonl'), error: 'boom' }
    expect(classifyAgyFailure(r, 0, '')).toBe('error')
  })
  it('exit 3 + AGY_ERROR quota line -> unavailable', () => {
    const err = 'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED","code":429,"retryable":false,"message":"weekly quota exhausted"}'
    expect(classifyAgyFailure(null, 3, err)).toBe('unavailable')
    expect(classifyAgyFailure(null, 3, 'AGY_ERROR: {"status":"INTERNAL","message":"bug"}')).toBe('error')
  })
  it('not signed in -> unavailable', () => {
    expect(classifyAgyFailure(resultOf('stream-error.jsonl'), 1, 'Authentication required. Please visit the URL to log in')).toBe('unavailable')
    expect(classifyAgyFailure(resultOf('stream-error.jsonl'), 1, '')).toBe('unavailable')
  })
  it('an account Google disabled -> unavailable (retrying it can never work)', () => {
    const r = {
      ...resultOf('stream-error.jsonl'),
      error: 'This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.',
    }
    expect(classifyAgyFailure(r, 1, '')).toBe('unavailable')
    expect(classifyAgyFailure(null, 1, 'error: account suspended')).toBe('unavailable')
  })
  it('unknown / invalid model -> model_unavailable', () => {
    const r = { ...resultOf('stream-error.jsonl'), error: 'invalid model selection (--model nope)' }
    expect(classifyAgyFailure(r, 1, 'error: invalid model selection')).toBe('model_unavailable')
    expect(classifyAgyFailure(null, 1, 'error: --effort is not supported for model "claude-opus-4-6-thinking"')).toBe('model_unavailable')
  })
  it('an interruption is a plain error', () => {
    expect(classifyAgyFailure(resultOf('stream-interrupted.jsonl'), 1, 'error: interrupted')).toBe('error')
  })
})

describe('softDenials', () => {
  it('picks the tools named in agy stderr soft-deny notices, once each', () => {
    const txt = readFileSync(join(__dirname, '__fixtures__', 'stream-softdeny.stderr.txt'), 'utf8')
    expect(softDenials(txt)).toEqual(['mcp'])
    expect(softDenials(`${txt}\n${txt}\njetski: a tool required the "shell" permission that headless mode cannot prompt for`)).toEqual(['mcp', 'shell'])
    expect(softDenials('all fine')).toEqual([])
  })
})
