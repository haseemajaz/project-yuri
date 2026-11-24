import type { UsageSnapshot } from '../stores/usage'

/** Pure helpers behind the Spend pill and the Spending panel. */

/** `null` means the agent reported no price: "not reported", never "$0.00". */
export function fmtUsd(n: number | null): string {
  return n === null ? 'not reported' : `$${n.toFixed(2)}`
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${parseFloat((n / 1_000_000).toFixed(2))}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return String(n)
}

export interface BudgetLine {
  text: string
  status: 'on track' | 'over budget' | null
  pct: number
}

/** At the budget counts as over, like the daemon's gate (`>=`). */
export function isOverBudget(spent: number, budget: number | null): boolean {
  return budget !== null && budget > 0 && spent >= budget
}

const AGENT_LABEL: Record<string, string> = { claude: 'Claude Code', antigravity: 'Antigravity', opencode: 'opencode' }

/** The panel's "Biggest" rows: a ledger source as words; a delegated run names its agent. */
export function topSourceLabel(source: string, agent?: string): string {
  if (source === 'judge') return "Yuri's judgment"
  if (source === 'think') return 'Think'
  if (source === 'job' || source === 'brain-job') return 'Job'
  if (source === 'routine') return 'Routine'
  if (source === 'delegated') return (agent && AGENT_LABEL[agent]) || 'Claude Code'
  return source
}

/** The weekly budget is the daily one × 7. */
export function budgetLine(spent: number, budget: number | null, period: 'day' | 'week'): BudgetLine {
  if (budget === null || budget <= 0) return { text: 'No daily budget', status: null, pct: 0 }
  const limit = period === 'week' ? budget * 7 : budget
  return {
    text: `${fmtUsd(spent)} of your ${fmtUsd(limit)} ${period === 'week' ? 'weekly' : 'daily'} budget`,
    status: isOverBudget(spent, limit) ? 'over budget' : 'on track',
    pct: Math.min(100, Math.round((spent / limit) * 100)),
  }
}

export function deltaText(today: number, usual: number | null): string {
  if (usual === null || usual <= 0) return ''
  const pct = Math.round(Math.abs(today - usual) / usual * 100)
  return `${today >= usual ? '↑' : '↓'} ${pct}% vs your usual day`
}

/** How much of the free daily Gemini quota the gate models have used. */
export function freeTierPct(s: UsageSnapshot | null): number | null {
  if (!s) return null
  let best: number | null = null
  for (const m of s.models) {
    if ((m.role !== 'wake' && m.role !== 'classifier') || !m.limit) continue
    const pct = Math.round((m.requests / m.limit) * 100)
    if (best === null || pct > best) best = pct
  }
  return best
}

/** SVG polyline points for the pill's sparkline, 1px inset top and bottom. */
export function sparkPoints(days: { costUsd: number }[], w = 42, h = 14): string {
  if (days.length === 0) return ''
  const max = Math.max(...days.map((d) => d.costUsd), 0)
  const step = days.length > 1 ? w / (days.length - 1) : 0
  return days.map((d, i) => {
    const y = max > 0 ? h - 1 - (d.costUsd / max) * (h - 2) : h - 1
    return `${Math.round(i * step * 100) / 100},${Math.round(y * 100) / 100}`
  }).join(' ')
}

export interface SourceGroup {
  key: 'think' | 'job' | 'claude' | 'routine' | 'antigravity' | 'codex' | 'yuri-claude' | 'yuri-agy' | 'yuri-codex'
  label: string
  runs: number
  /** null = every run reported no cost ("not reported"). */
  costUsd: number | null
  /** True when some, but not all, runs reported no cost. */
  partial: boolean
  tokens: number
  agents: string
}

const GROUP_LABEL: Record<SourceGroup['key'], string> = {
  think: 'Thinks', job: 'Jobs', claude: 'Claude Code jobs', routine: 'Routines', antigravity: 'Antigravity jobs', codex: 'Codex jobs',
  'yuri-claude': 'Yuri (Claude Code)', 'yuri-agy': 'Yuri (Antigravity)', 'yuri-codex': 'Yuri (Codex)',
}
const GROUP_ORDER: SourceGroup['key'][] = ['think', 'job', 'claude', 'routine', 'antigravity', 'codex', 'yuri-claude', 'yuri-agy', 'yuri-codex']

interface SourceRowLike { source: string; agent: string; runs: number; costUsd: number; tokens: number; unpriced: number }

/** Folds the ledger's (source, agent) rows into the panel's rows. Antigravity
 *  is listed only when it ran; an unpriced group with no cost reads null.
 *
 *  Her own brain is booked as agent 'claude' / 'agy' / 'codex'; a worker CLI job as 'claude' /
 *  'antigravity' / 'codex'. So 'agy' is always her brain; a 'claude' think or 'brain-job' is too.
 *  A worker's Claude Code job books source 'job' / 'delegated' and stays under "Claude Code jobs". */
export function groupSources(rows: SourceRowLike[]): SourceGroup[] {
  const acc = new Map<SourceGroup['key'], SourceRowLike[]>()
  for (const r of rows) {
    const key: SourceGroup['key'] =
      r.agent === 'agy' ? 'yuri-agy'
      : r.agent === 'codex' && (r.source === 'think' || r.source === 'brain-job') ? 'yuri-codex'
      : r.agent === 'claude' && (r.source === 'think' || r.source === 'brain-job') ? 'yuri-claude'
      : r.agent === 'claude' ? 'claude'
      : r.agent === 'antigravity' ? 'antigravity'
      : r.agent === 'codex' ? 'codex'
      : r.source === 'think' ? 'think'
      : r.source === 'routine' ? 'routine'
      : 'job'
    acc.set(key, [...(acc.get(key) ?? []), r])
  }
  const out: SourceGroup[] = []
  for (const key of GROUP_ORDER) {
    const rs = acc.get(key)
    if (!rs && (key === 'antigravity' || key === 'yuri-claude' || key === 'yuri-agy' || key === 'codex' || key === 'yuri-codex')) continue
    const list = rs ?? []
    const cost = list.reduce((a, r) => a + r.costUsd, 0)
    const unpriced = list.reduce((a, r) => a + r.unpriced, 0)
    out.push({
      key,
      label: GROUP_LABEL[key],
      runs: list.reduce((a, r) => a + r.runs, 0),
      costUsd: unpriced > 0 && cost === 0 ? null : cost,
      partial: unpriced > 0 && cost > 0,
      tokens: list.reduce((a, r) => a + r.tokens, 0),
      agents: [...new Set(list.map((r) => r.agent))].join(', '),
    })
  }
  return out
}
