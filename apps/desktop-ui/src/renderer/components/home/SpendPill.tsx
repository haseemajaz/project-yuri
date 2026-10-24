import { useSpendStore } from '../../stores/spend'
import { fmtTokens, fmtUsd, isOverBudget, sparkPoints } from '../../lib/spend'

/** The top strip's Spend pill: today's cost, a 7-day sparkline, tokens. Opens
 *  the Spending panel. */
export default function SpendPill() {
  const state = useSpendStore((s) => s.state)
  const open = useSpendStore((s) => s.open)
  const setOpen = useSpendStore((s) => s.setOpen)

  const cost = state?.today.costUsd ?? 0
  const over = !!state && isOverBudget(cost, state.budgetUsd)
  const tokens = state ? state.today.tokens + state.today.geminiTokens : 0
  // Spend with no price reported at all must not read as a confident $0.00.
  const unknown = !!state && state.today.unpriced > 0 && cost === 0

  return (
    <button
      type="button"
      className="qpill"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label="Spending today"
      data-over={over}
      onClick={() => setOpen(!open)}
    >
      <span className="qk">Spend</span>
      <svg className="spark" viewBox="0 0 42 14" aria-hidden="true">
        <polyline points={state ? sparkPoints(state.days) : ''} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
      <span className="qcost">{state ? (unknown ? fmtUsd(null) : fmtUsd(cost)) : '—'}</span>
      <span className="qn">{state ? fmtTokens(tokens) : ''}</span>
    </button>
  )
}
