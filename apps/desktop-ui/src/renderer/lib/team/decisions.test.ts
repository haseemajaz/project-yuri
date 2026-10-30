import { describe, expect, it } from 'vitest'
import { canVerdict, reasonTypeLabel } from './decisions'
import type { DecisionRowUI, ReasonType } from '../../stores/specialists'

const row = (over: Partial<DecisionRowUI> = {}): DecisionRowUI => ({
  id: 'd1', at: 1, runId: 'r1', specialistId: 's1', kind: 'shell', target: 'pnpm test',
  decision: 'allow', reasonType: 'rule', reason: 'safe', verdict: null, costUsd: null, ...over,
})

describe('decision helpers', () => {
  it('labels every reason type', () => {
    const labels: Record<ReasonType, string> = {
      hard_line: 'Your call', grant: 'Its folders', rule: 'Rule', verdict_rule: 'Your rule',
      brain: 'Yuri judged', brain_timeout: 'Yuri unsure', cap: 'Daily limit', headless: 'No window',
    }
    expect(reasonTypeLabel).toEqual(labels)
  })

  it('offers verdicts only for unreviewed non-hard-line rows', () => {
    expect(canVerdict(row())).toBe(true)
    expect(canVerdict(row({ reasonType: 'hard_line' }))).toBe(false)
    expect(canVerdict(row({ verdict: 'wrong' }))).toBe(false)
  })
})
