import type { DecisionRowUI, ReasonType } from '../../stores/specialists'

export const reasonTypeLabel: Record<ReasonType, string> = {
  hard_line: 'Your call',
  grant: 'Its folders',
  rule: 'Rule',
  verdict_rule: 'Your rule',
  brain: 'Yuri judged',
  brain_timeout: 'Yuri unsure',
  cap: 'Daily limit',
  headless: 'No window',
}

export function canVerdict(row: DecisionRowUI): boolean {
  return row.reasonType !== 'hard_line' && row.verdict === null
}
