import { useMemo, useState } from 'react'
import { useActivityStore, type ActivityEvent, type ActivityKind } from '../../stores/activity'

/** Which token each kind of event borrows. Everything is a token — no hex here. */
const KIND_TONE: Record<ActivityKind, 'good' | 'warn' | 'bad' | 'acc' | ''> = {
  tool: 'acc', think: 'acc', task: 'good', job: 'warn', error: 'bad', mcp: 'good', system: '',
}

const FILTERS: Array<{ label: string; kinds: ActivityKind[] | null }> = [
  { label: 'All', kinds: null },
  { label: 'Tools', kinds: ['tool'] },
  { label: 'Thinking', kinds: ['think'] },
  { label: 'Tasks', kinds: ['task', 'job'] },
  { label: 'Problems', kinds: ['error'] },
]

function rel(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 5) return 'now'
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.round(s / 60)}m`
  return `${Math.round(s / 3600)}h`
}

/** Failure is the one status that has to be legible without reading. */
function toneFor(e: ActivityEvent): 'good' | 'warn' | 'bad' | 'acc' | '' {
  if (e.status === 'failed') return 'bad'
  if (e.status === 'running') return 'warn'
  return KIND_TONE[e.kind]
}

/**
 * Everything Yuri has done, newest first: tool calls, background thinking,
 * scheduled tasks, MCP lifecycle, and every failure. This is where a toast the
 * user missed can be found again.
 */
export default function ActivityView() {
  const events = useActivityStore((s) => s.events)
  const clear = useActivityStore((s) => s.clear)
  const [filter, setFilter] = useState(0)

  const kinds = FILTERS[filter].kinds
  const rows = useMemo(
    () => [...events].reverse().filter((e) => !kinds || kinds.includes(e.kind)),
    [events, kinds],
  )

  return (
    <>
      <h2 className="viewtitle">Activity</h2>
      <p className="viewsub">Everything she has done, newest first.</p>

      <div className="frow split" style={{ marginTop: 0, marginBottom: 14 }}>
        <div className="seg" role="group" aria-label="Filter activity">
          {FILTERS.map((f, i) => (
            <button
              key={f.label}
              type="button"
              aria-pressed={i === filter}
              onClick={() => setFilter(i)}
            >
              {f.label}
            </button>
          ))}
        </div>
        {events.length > 0 && (
          <button type="button" className="btn danger" onClick={clear}>Clear</button>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="empty">
          <b>Nothing logged</b>
          Every tool she reaches for, and every failure, lands here.
        </div>
      ) : (
        <div className="rows">
          {rows.map((e) => (
            <div key={e.id} className="row tight" data-tone={toneFor(e) || undefined}>
              <div className="row-main">
                <div className="row-title">
                  {e.title}
                  {' '}
                  <span className={`pill ${toneFor(e)}`} style={{ marginLeft: 4 }}>{e.status}</span>
                </div>
                {e.detail && <div className="row-sub mono">{e.detail}</div>}
              </div>
              <span className="row-time">{rel(e.ts)}</span>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
