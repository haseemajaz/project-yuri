import { describe, expect, it } from 'vitest'
import { agyArgv, agyEnv, agyMode } from './argv'

const base = { prompt: 'why?', model: { model: 'gemini-3.8-flash-high' }, profile: 'readonly' as const, hardMs: 90_000 }

describe('agyMode', () => {
  it('maps profiles; summary has no mode', () => {
    expect(agyMode('readonly')).toBe('plan')
    expect(agyMode('default')).toBe('accept-edits')
    expect(agyMode('routine-allow')).toBe('accept-edits')
    expect(agyMode('summary')).toBeNull()
  })
})

describe('agyArgv', () => {
  it('builds the headless argv with the brief ahead of the task', () => {
    expect(agyArgv({ ...base, brief: 'BRIEF' })).toEqual([
      '-p', 'BRIEF\n\n## Your task\nwhy?', '--output-format', 'stream-json',
      '--model', 'gemini-3.8-flash-high', '--mode', 'plan', '--print-timeout', '90s',
    ])
  })
  it('no brief -> just the prompt', () => {
    expect(agyArgv(base)[1]).toBe('why?')
  })
  it('resume adds --conversation', () => {
    const a = agyArgv({ ...base, conversationId: 'c-1' })
    expect(a.slice(a.indexOf('--conversation'), a.indexOf('--conversation') + 2)).toEqual(['--conversation', 'c-1'])
    expect(agyArgv(base)).not.toContain('--conversation')
  })
  it('never passes --effort, whatever the tier effort', () => {
    for (const effort of ['low', 'high', 'max'] as const) {
      expect(agyArgv({ ...base, model: { model: 'gemini-3.8-flash-low', effort } })).not.toContain('--effort')
    }
  })
  it('summary profile has no --mode', () => {
    expect(agyArgv({ ...base, profile: 'summary' })).not.toContain('--mode')
  })
  it('print-timeout is whole seconds, at least 1s', () => {
    expect(agyArgv({ ...base, hardMs: 1500 })).toContain('2s')
    expect(agyArgv({ ...base, hardMs: 10 })).toContain('1s')
  })
  it('never skips permissions', () => {
    expect(agyArgv(base)).not.toContain('--dangerously-skip-permissions')
  })
})

describe('agyEnv', () => {
  it('job id is brain_<runId> so /agy/approve can tell brain runs from agy worker jobs', () => {
    const env = agyEnv({ runId: 'r1', url: 'http://127.0.0.1:4198', token: 'tok' })
    expect(env).toEqual({ YURI_AGY_JOB: 'brain_r1', YURI_AGY_URL: 'http://127.0.0.1:4198', YURI_AGY_TOKEN: 'tok' })
  })
  it('the token is never in argv', () => {
    expect(agyArgv({ ...base, brief: 'b' }).join(' ')).not.toContain('tok')
  })
})
