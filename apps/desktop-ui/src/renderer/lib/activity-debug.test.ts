import { describe, expect, it } from 'vitest'
import { debugText, hasDebug } from './activity-debug'
import type { ActivityEvent } from '../stores/activity'

const base: ActivityEvent = { id: '1', ts: 0, kind: 'job', title: 'job · claude failed', status: 'failed' }

describe('hasDebug', () => {
  it('is false with no debug or only empty fields', () => {
    expect(hasDebug(base)).toBe(false)
    expect(hasDebug({ ...base, debug: { facts: {} } })).toBe(false)
  })
  it('is true when any evidence is present', () => {
    expect(hasDebug({ ...base, debug: { error: 'x' } })).toBe(true)
    expect(hasDebug({ ...base, debug: { trace: ['a'] } })).toBe(true)
  })
})

describe('debugText', () => {
  it('puts error, facts, trace, output and log in that order', () => {
    const t = debugText({
      ...base,
      detail: 'exited with code 1',
      debug: { error: 'boom', facts: { 'exit code': 1 }, trace: ['tried a'], output: 'last line', logFile: '/x.log' },
    })
    const order = ['Error:', 'Facts:', 'Trace:', 'Output (tail):', 'Log: /x.log'].map((k) => t.indexOf(k))
    expect(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1]))).toBe(true)
    expect(t).toContain('  exit code: 1')
    expect(t).toContain('  1. tried a')
  })
  it('works for an entry with no debug at all', () => {
    expect(debugText(base)).toContain('job · claude failed — failed')
  })
})
