import { useEffect, useState } from 'react'
import { useSpecialistsStore } from '../../../stores/specialists'
import { canVerdict, reasonTypeLabel } from '../../../lib/team/decisions'

export interface DecisionsTabProps {
  onSend: (msg: Record<string, unknown>) => void
  linkUp: boolean
}

function requestId(): string {
  return `decisions_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

export default function DecisionsTab({ onSend, linkUp }: DecisionsTabProps) {
  const page = useSpecialistsStore((s) => s.decisions)
  const rules = useSpecialistsStore((s) => s.policy)
  const specialists = useSpecialistsStore((s) => s.specialists)
  const clearDecisions = useSpecialistsStore((s) => s.clearDecisions)
  const setExpectedDecisionsRequestId = useSpecialistsStore((s) => s.setExpectedDecisionsRequestId)
  const [filterId, setFilterId] = useState('all')

  useEffect(() => {
    if (!linkUp) return
    clearDecisions()
    const reqId = requestId()
    setExpectedDecisionsRequestId(reqId)
    onSend({ type: 'get_specialist_decisions', requestId: reqId, limit: 50,
      ...(filterId !== 'all' ? { specialistId: filterId } : {}) })
  }, [filterId, linkUp, onSend, clearDecisions, setExpectedDecisionsRequestId])

  const loadMore = () => {
    const last = page.rows[page.rows.length - 1]
    if (!last) return
    const reqId = requestId()
    setExpectedDecisionsRequestId(reqId)
    onSend({ type: 'get_specialist_decisions', requestId: reqId, limit: 50,
      ...(filterId !== 'all' ? { specialistId: filterId } : {}), before: last.at })
  }

  const rows = page.rows.filter((row) => filterId === 'all' || row.specialistId === filterId)

  return (
    <div className="viewsec tm-decisions">
      <p className="tm-decision-note">Your own agent 'always' rules apply first and are not listed here.</p>
      <div className="chips tm-hfilter" role="group" aria-label="Filter decisions by specialist">
        <button type="button" className="chip" data-on={filterId === 'all'} onClick={() => setFilterId('all')}>All</button>
        {specialists.map((s) => <button key={s.id} type="button" className="chip" data-on={filterId === s.id} onClick={() => setFilterId(s.id)}>{s.name}</button>)}
      </div>
      <div className="rows tm-decision-rows">
        {rows.length === 0 ? <div className="empty"><b>No decisions yet</b><p>Specialist decisions will appear here.</p></div> : rows.map((row) => (
          <article className="row tm-decision" key={row.id}>
            <div className="tm-decision-main">
              <span className="tm-decision-time">{new Date(row.at).toLocaleString()}</span>
              <strong>{row.decision === 'allow' ? 'Allowed' : row.decision === 'deny' ? 'Declined' : 'Sent to you'}</strong>
              <code>{row.target}</code>
              <span className="tm-dim">{reasonTypeLabel[row.reasonType]} · {row.reason}</span>
            </div>
            {canVerdict(row) && <div className="tm-decision-actions">
              <button type="button" className="btn" onClick={() => onSend({ type: 'set_decision_verdict', requestId: requestId(), id: row.id, verdict: 'wrong' })}>Shouldn't have</button>
              <button type="button" className="btn" onClick={() => onSend({ type: 'set_decision_verdict', requestId: requestId(), id: row.id, verdict: 'always_fine' })}>Always fine</button>
            </div>}
          </article>
        ))}
      </div>
      {page.hasMore && <button type="button" className="btn" onClick={loadMore}>Load more</button>}

      <section className="tm-policy">
        <h3>Policy rules</h3>
        {rules.length === 0 ? <p className="tm-dim">No saved rules.</p> : rules.map((rule) => (
          <div className="tm-policy-row" key={rule.id}>
            <span><strong>{rule.decision === 'allow' ? 'Always fine' : 'Never allow'}</strong> · {rule.kind} · <code>{rule.pattern}</code></span>
            <button type="button" className="btn" onClick={() => onSend({ type: 'delete_specialist_rule', requestId: requestId(), id: rule.id })}>Delete</button>
          </div>
        ))}
      </section>
    </div>
  )
}
