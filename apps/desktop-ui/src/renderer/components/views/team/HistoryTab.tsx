import { useState, useEffect } from 'react'
import {
  type HistoryRowUI,
  useSpecialistsStore,
} from '../../../stores/specialists'
import { costText } from '../../../lib/team/specialist-ui'

export interface HistoryTabProps {
  onSend: (msg: Record<string, unknown>) => void
  linkUp: boolean
}

function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

function timeAgo(t: number): string {
  const d = Date.now() - t
  const M = 60 * 1000
  if (d < M) return 'just now'
  if (d < 60 * M) return `${Math.round(d / M)}m ago`
  if (d < 24 * 60 * M) return `${Math.round(d / (60 * M))}h ago`
  const days = Math.round(d / (24 * 60 * M))
  return days === 1 ? 'yesterday' : `${days} days ago`
}

const OUTCOME_LABELS: Record<string, { label: string; tone: string }> = {
  done: { label: 'Done', tone: 'good' },
  failed: { label: 'Failed', tone: 'bad' },
  declined: { label: 'Declined', tone: 'warn' },
  cancelled: { label: 'Cancelled', tone: '' },
}

function requestId(): string {
  return `history_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

export default function HistoryTab({ onSend, linkUp }: HistoryTabProps) {
  const specialists = useSpecialistsStore((s) => s.specialists)
  const history = useSpecialistsStore((s) => s.history)
  const setExpectedHistoryRequestId = useSpecialistsStore((s) => s.setExpectedHistoryRequestId)
  const [filterId, setFilterId] = useState<string>('all')
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null)

  // Query specialist history on mount and when filter changes
  useEffect(() => {
    if (!linkUp) return
    const reqId = requestId()
    setExpectedHistoryRequestId(reqId)
    const query: Record<string, unknown> = {
      type: 'get_specialist_history',
      requestId: reqId,
      limit: 50,
    }
    if (filterId !== 'all') {
      query.specialistId = filterId
    }
    onSend(query)
  }, [filterId, linkUp, onSend, setExpectedHistoryRequestId])

  const toggleExpand = (jobId: string) => {
    setExpandedJobId((prev) => (prev === jobId ? null : jobId))
  }

  return (
    <div className="viewsec">
      <div className="chips tm-hfilter" role="group" aria-label="Filter by specialist">
        <button
          type="button"
          className="chip"
          data-on={filterId === 'all'}
          onClick={() => setFilterId('all')}
        >
          All
        </button>
        {specialists.map((s) => (
          <button
            key={s.id}
            type="button"
            className="chip"
            data-on={filterId === s.id}
            onClick={() => setFilterId(s.id)}
          >
            {s.name}
          </button>
        ))}
      </div>

      <div className="rows" style={{ marginTop: 12 }}>
        {history.rows.length === 0 ? (
          <div className="empty">
            <b>Nothing yet</b>
            <p>Specialist runs land here when they finish.</p>
          </div>
        ) : (
          history.rows.map((row: HistoryRowUI) => {
            const out = OUTCOME_LABELS[row.status] ?? {
              label: row.status,
              tone: '',
            }
            const dur = row.endedAt ? row.endedAt - row.startedAt : 0
            const expanded = expandedJobId === row.jobId

            return (
              <div
                key={row.jobId}
                className="row tight tm-hrow"
                style={{ flexDirection: 'column', alignItems: 'stretch' }}
                onClick={() => toggleExpand(row.jobId)}
              >
                <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 8 }}>
                  <div className="row-main">
                    <span className="row-title">{row.task}</span>
                    <span className="row-sub">
                      {row.specialistName || 'Specialist'} · {row.brain} · {row.model}
                    </span>
                  </div>
                  <span className={`pill ${out.tone}`}>{out.label}</span>
                  {row.flagged && <span className="pill warn" title="Its report contained text that looked like instructions; Yuri treated it as data.">flagged</span>}
                  <span className="tm-hnum">{dur ? fmtDuration(dur) : '—'}</span>
                  <span className="tm-hnum">{costText(row)}</span>
                  <span className="tm-hwhen">{timeAgo(row.startedAt)}</span>
                </div>

                {expanded && (
                  <div className="tm-houtcome" onClick={(e) => e.stopPropagation()}>
                    <strong>Outcome:</strong>
                    <div>{row.outcome || 'No outcome text recorded.'}</div>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
