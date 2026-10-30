import { describe, expect, it } from 'vitest'
import { agentLabel, canOpenInTerminal, formatElapsed, isCancellable, isFinished, liveThinkText, stageLabel, taskElapsed, type BrainProgress } from './brain-progress'

const task = (over: Partial<BrainProgress> = {}): BrainProgress => ({
  taskId: 't', kind: 'think', title: 'x', stage: 'thinking', agent: 'opencode', model: 'm', tier: 'deep',
  startedAt: 0, updatedAt: 0, log: [], ...over,
})

describe('stageLabel', () => {
  it('reads each stage', () => {
    expect(stageLabel({ stage: 'thinking' })).toBe('Thinking')
    expect(stageLabel({ stage: 'using_tool', detail: 'Reading server.ts' })).toBe('Reading server.ts')
    expect(stageLabel({ stage: 'using_tool' })).toBe('Using a tool')
    expect(stageLabel({ stage: 'waiting_approval' })).toBe('Waiting for your OK')
    expect(stageLabel({ stage: 'waiting_answer' })).toBe('Waiting for your answer')
    expect(stageLabel({ stage: 'retrying', detail: 'Claude was busy — trying opencode' })).toBe('Claude was busy — trying opencode')
    expect(stageLabel({ stage: 'cancelled' })).toBe('Cancelled')
    expect(stageLabel({ stage: 'blocked' })).toBe('Blocked on you')
  })
})

describe('elapsed', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatElapsed(12_000)).toBe('12s')
    expect(formatElapsed(185_000)).toBe('3m 05s')
    expect(formatElapsed(3_720_000)).toBe('1h 02m')
    expect(formatElapsed(-5)).toBe('0s')
  })
  it('stops counting when the task ends', () => {
    expect(taskElapsed({ stage: 'thinking', startedAt: 0, updatedAt: 0 }, 9000)).toBe('9s')
    expect(taskElapsed({ stage: 'done', startedAt: 0, updatedAt: 4000 }, 90_000)).toBe('4s')
  })
})

describe('agentLabel', () => {
  it('shows one product name per agent', () => {
    expect(agentLabel('agy')).toBe('Antigravity')
    expect(agentLabel('antigravity')).toBe('Antigravity')
    expect(agentLabel('claude')).toBe('Claude Code')
    expect(agentLabel('opencode')).toBe('opencode')
  })
})

describe('cancellable', () => {
  it('running thinks and jobs only', () => {
    expect(isCancellable(task())).toBe(true)
    expect(isCancellable(task({ kind: 'job' }))).toBe(true)
    expect(isCancellable(task({ kind: 'summary' }))).toBe(false)
    expect(isCancellable(task({ stage: 'done' }))).toBe(false)
    expect(isFinished(task({ stage: 'blocked' }))).toBe(true)
    expect(isCancellable(task({ stage: 'blocked' }))).toBe(false)
  })
})

describe('liveThinkText (the Doing pill)', () => {
  it('is the live stage text while a think runs', () => {
    expect(liveThinkText([task({ stage: 'using_tool', detail: 'Reading server.ts' })])).toBe('Thinking — reading server.ts')
    expect(liveThinkText([task({ stage: 'waiting_approval' })])).toBe('Waiting for your OK')
  })
  it('is null (today\'s label) with no running think', () => {
    expect(liveThinkText([])).toBeNull()
    expect(liveThinkText([task({ stage: 'done' }), task({ kind: 'job', stage: 'using_tool', detail: 'x' })])).toBeNull()
    expect(liveThinkText([task({ stage: 'thinking' })])).toBeNull()
  })
  it('follows the newest running think', () => {
    expect(liveThinkText([
      task({ taskId: 'a', startedAt: 1, stage: 'using_tool', detail: 'Reading a.ts' }),
      task({ taskId: 'b', startedAt: 5, stage: 'using_tool', detail: 'Running: pnpm test' }),
    ])).toBe('Thinking — running: pnpm test')
  })
})

describe('canOpenInTerminal', () => {
  it('only her own brain jobs and opencode jobs with a session (worker Claude/agy jobs have no terminal path)', () => {
    expect(canOpenInTerminal({ agent: 'opencode', sessionId: 's' })).toBe(true)
    expect(canOpenInTerminal({ agent: 'claude', viaBrain: true, sessionId: 's' })).toBe(true)
    expect(canOpenInTerminal({ agent: 'agy', viaBrain: true, sessionId: 's' })).toBe(true)
    expect(canOpenInTerminal({ agent: 'claude', sessionId: 's' })).toBe(false)
    expect(canOpenInTerminal({ agent: 'agy', viaBrain: false, sessionId: 's' })).toBe(false)
    expect(canOpenInTerminal({ agent: 'opencode' })).toBe(false)
  })
})
