import { describe, expect, it } from 'vitest'
import { budgetLine, deltaText, fmtTokens, fmtUsd, freeTierPct, groupSources, isOverBudget, sparkPoints, topSourceLabel } from './spend'
import type { UsageSnapshot } from '../stores/usage'

describe('fmtUsd', () => {
  it('formats cents, zero and unknown', () => {
    expect(fmtUsd(2.14)).toBe('$2.14')
    expect(fmtUsd(0)).toBe('$0.00')
    expect(fmtUsd(null)).toBe('not reported')
  })
})

describe('fmtTokens', () => {
  it('abbreviates', () => {
    expect(fmtTokens(556)).toBe('556')
    expect(fmtTokens(640_000)).toBe('640k')
    expect(fmtTokens(1_920_000)).toBe('1.92M')
  })
})

describe('budgetLine', () => {
  it('flags over budget', () => {
    expect(budgetLine(3.4, 3, 'day').status).toBe('over budget')
    expect(budgetLine(3, 3, 'day').status).toBe('over budget') // exactly at the budget = over, like the gate
    expect(budgetLine(21, 3, 'week').status).toBe('over budget')
    expect(budgetLine(2.99, 3, 'day').status).toBe('on track')
    expect(budgetLine(2.14, 3, 'day')).toMatchObject({ text: '$2.14 of your $3.00 daily budget', status: 'on track' })
  })
  it('weekly budget is daily x 7', () => {
    expect(budgetLine(11.8, 3, 'week').text).toBe('$11.80 of your $21.00 weekly budget')
  })
  it('no budget', () => {
    expect(budgetLine(5, null, 'day')).toEqual({ text: 'No daily budget', status: null, pct: 0 })
  })
  it('caps pct at 100', () => {
    expect(budgetLine(9, 3, 'day').pct).toBe(100)
  })
})

describe('deltaText', () => {
  it('compares with the usual day', () => {
    expect(deltaText(2.14, 1.81)).toBe('↑ 18% vs your usual day')
    expect(deltaText(1.7, 1.81)).toBe('↓ 6% vs your usual day')
  })
  it('is empty without a baseline', () => {
    expect(deltaText(2, null)).toBe('')
    expect(deltaText(2, 0)).toBe('')
  })
})

describe('freeTierPct', () => {
  const snap = (models: Partial<UsageSnapshot['models'][number]>[]): UsageSnapshot => ({
    day: 'd', timeZone: '', cooldownUntil: 0,
    models: models.map((m) => ({
      provider: 'gemini', model: 'm', requests: 0, tokensIn: 0, tokensOut: 0, errors: 0, limit: null, lastUsedAt: null, lastErrorAt: null, ...m,
    })),
  })
  it('takes the highest wake/classifier ratio', () => {
    expect(freeTierPct(snap([
      { role: 'wake', requests: 5, limit: 20 },
      { role: 'classifier', requests: 620, limit: 1000 },
      { role: 'live', requests: 99, limit: 100 },
    ]))).toBe(62)
  })
  it('is null when nothing qualifies', () => {
    expect(freeTierPct(null)).toBeNull()
    expect(freeTierPct(snap([{ role: 'wake', requests: 5, limit: null }]))).toBeNull()
  })
})

describe('sparkPoints', () => {
  it('scales to the box, lowest at the bottom', () => {
    expect(sparkPoints([{ costUsd: 0 }, { costUsd: 2 }], 42, 14)).toBe('0,13 42,1')
  })
  it('is flat when all zero', () => {
    expect(sparkPoints([{ costUsd: 0 }, { costUsd: 0 }])).toBe('0,13 42,13')
  })
  it('empty input gives no points', () => {
    expect(sparkPoints([])).toBe('')
  })
})

describe('groupSources', () => {
  const row = (source: string, agent: string, costUsd: number, unpriced = 0) =>
    ({ source, agent, runs: 2, costUsd, tokens: 100, unpriced })
  it('maps rows and hides antigravity unless present', () => {
    const g = groupSources([row('think', 'opencode', 0.9), row('delegated', 'claude', 0.7), row('job', 'claude', 0.1)])
    expect(g.map((x) => x.label)).toEqual(['Thinks', 'Jobs', 'Claude Code jobs', 'Routines'])
    expect(g[2]).toMatchObject({ runs: 4, costUsd: expect.closeTo(0.8, 5) })
  })
  it('buckets her own Claude Code / Antigravity brain apart from workers', () => {
    const g = groupSources([
      row('think', 'claude', 0.4), row('think', 'agy', 0.2), row('routine', 'agy', 0.1),
      row('brain-job', 'claude', 0.5), row('job', 'claude', 0.2), row('delegated', 'claude', 0.7), row('job', 'antigravity', 0.3), row('think', 'opencode', 0.9),
    ])
    const by = Object.fromEntries(g.map((x) => [x.label, x]))
    expect(by['Yuri (Claude Code)']).toMatchObject({ runs: 4, costUsd: expect.closeTo(0.9, 5) })
    expect(by['Yuri (Antigravity)']).toMatchObject({ runs: 4, costUsd: expect.closeTo(0.3, 5) })
    expect(by['Claude Code jobs']).toMatchObject({ runs: 4, costUsd: expect.closeTo(0.9, 5) })
    expect(by['Antigravity jobs']).toMatchObject({ runs: 2, costUsd: 0.3 })
    expect(by['Thinks']).toMatchObject({ runs: 2, costUsd: 0.9 })
  })
  it('lists the Yuri buckets only when her brain ran there', () => {
    expect(groupSources([row('think', 'opencode', 1)]).map((x) => x.label)).toEqual(['Thinks', 'Jobs', 'Claude Code jobs', 'Routines'])
  })
  it('unpriced with zero cost reads null, never 0', () => {
    const g = groupSources([row('job', 'antigravity', 0, 2)])
    const a = g.find((x) => x.key === 'antigravity')!
    expect(a.costUsd).toBeNull()
    expect(a.tokens).toBe(100)
  })
  it('flags partial pricing', () => {
    expect(groupSources([row('job', 'opencode', 0.5, 1)])[1]).toMatchObject({ costUsd: 0.5, partial: true })
  })
})

describe('isOverBudget', () => {
  it('is >= the budget, never with no budget', () => {
    expect(isOverBudget(3, 3)).toBe(true)
    expect(isOverBudget(2.99, 3)).toBe(false)
    expect(isOverBudget(100, null)).toBe(false)
  })
})

describe('topSourceLabel', () => {
  it('names each source; a delegated run by its agent', () => {
    expect(topSourceLabel('think')).toBe('Think')
    expect(topSourceLabel('job', 'opencode')).toBe('Job')
    expect(topSourceLabel('routine')).toBe('Routine')
    expect(topSourceLabel('delegated', 'claude')).toBe('Claude Code')
    expect(topSourceLabel('delegated', 'antigravity')).toBe('Antigravity')
    expect(topSourceLabel('delegated')).toBe('Claude Code')
  })
})
