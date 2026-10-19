import { useEffect } from 'react'
import { useRoutinesStore, type RoutineCardUI } from '../stores/routines'
import { Icon } from './ui'
import Markdown from './ui/Markdown'

function when(ms: number): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString()
    ? `Today ${time}`
    : `${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`
}

function Card({ c, titled }: { c: RoutineCardUI; titled: boolean }) {
  return (
    <article className="rt-card" data-status={c.status}>
      {titled && <h3 className="rt-card-name">{c.name}</h3>}
      <div className="rt-card-time">{when(c.at)}{c.status === 'failed' ? ' · failed' : ''}</div>
      {c.summary && <p className="rt-card-sum">{c.summary}</p>}
      {c.status === 'failed' && (
        <div className="rt-card-err selectable">
          <Icon name="alert" size={13} /> {c.error || 'The run failed without saying why.'}
        </div>
      )}
      {/* Raw HTML is disabled in Markdown, so a run's output cannot inject markup. */}
      {c.detailsMd && <div className="rt-card-details"><Markdown source={c.detailsMd} /></div>}
    </article>
  )
}

/**
 * What a routine found, pushed by the daemon (`routine_result`, broadcast; only the dashboard mounts this) or opened
 * from a row's last result. Several arrive together as one overlay, newest first — the same
 * scrim + modal as PushedModal, because it is Yuri asking for attention.
 */
export default function RoutineResultCard() {
  const cards = useRoutinesStore((s) => s.cards)
  const close = useRoutinesStore((s) => s.closeCards)
  const open = cards !== null && cards.length > 0

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, close])

  if (!open) return null
  const sorted = [...cards].sort((a, b) => b.at - a.at)
  const single = sorted.length === 1
  const title = single ? sorted[0].name : `${sorted.length} routine results`

  return (
    <div className="scrim" onClick={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="iconbtn" onClick={close} aria-label="Close">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="modal-body scrollarea selectable">
          {sorted.map((c) => <Card key={c.runId} c={c} titled={!single} />)}
        </div>
      </div>
    </div>
  )
}
