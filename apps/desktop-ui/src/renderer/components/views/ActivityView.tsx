import { useEffect, useMemo, useRef, useState } from 'react'
import { useActivityStore, type ActivityEvent, type ActivityKind, type ActivityStatus } from '../../stores/activity'
import { composeRows, isFiltered } from '../../lib/activity-history'
import { debugText, hasDebug } from '../../lib/activity-debug'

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

const STATUS_FILTERS: Array<{ label: string; statuses: ActivityStatus[] | null }> = [
  { label: 'All', statuses: null },
  { label: 'Running', statuses: ['running'] },
  { label: 'Failed', statuses: ['failed'] },
  { label: 'OK', statuses: ['ok'] },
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
 * The evidence behind one entry: the real error, the facts around it, what was
 * tried, the tail of what it printed, and the log on disk. Shown inline under
 * the row so a failure can be diagnosed without opening a terminal.
 */
function DebugPanel({ e }: { e: ActivityEvent }) {
  const d = e.debug ?? {}
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    const text = debugText(e)
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch (err) {
      console.error('[YURI:activity] navigator.clipboard.writeText failed:', err)
      // Fallback: use Electron's clipboard via IPC
      try {
        const copyFn = (window as any).yuri?.copyText
        if (copyFn) {
          await copyFn(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } else {
          console.error('[YURI:activity] yuri.copyText not available on window.yuri')
        }
      } catch (e2) {
        console.error('[YURI:activity] Electron clipboard also failed:', e2)
      }
    }
  }
  const reveal = () => { void (window as any).yuri?.revealLog?.(d.logFile) }
  return (
    <div className="actdebug" onClick={(ev) => ev.stopPropagation()}>
      {d.error && (
        <section>
          <h4>Error</h4>
          <pre className="actdebug-pre bad selectable">{d.error}</pre>
        </section>
      )}
      {d.facts && Object.keys(d.facts).length > 0 && (
        <section>
          <h4>Facts</h4>
          <dl className="actdebug-facts selectable">
            {Object.entries(d.facts).map(([k, v]) => (
              <div key={k}><dt>{k}</dt><dd>{String(v)}</dd></div>
            ))}
          </dl>
        </section>
      )}
      {d.trace && d.trace.length > 0 && (
        <section>
          <h4>What was tried</h4>
          <ol className="actdebug-trace selectable">
            {d.trace.map((l, i) => <li key={i}>{l}</li>)}
          </ol>
        </section>
      )}
      {d.output && (
        <section>
          <h4>Output <span className="actdebug-note">(last lines)</span></h4>
          <pre className="actdebug-pre selectable">{d.output}</pre>
        </section>
      )}
      <div className="actdebug-actions">
        <button type="button" className="btn" onClick={copy}>{copied ? 'Copied' : 'Copy details'}</button>
        {d.logFile && <button type="button" className="btn" onClick={reveal} title={d.logFile}>Show log</button>}
        {d.logFile && <span className="actdebug-path mono selectable">{d.logFile}</span>}
      </div>
    </div>
  )
}

/**
 * Everything Yuri has done, newest first: tool calls, background thinking,
 * scheduled tasks, MCP lifecycle, and every failure. This is where a toast the
 * user missed can be found again.
 */
export default function ActivityView({ onSend }: { onSend: (msg: Record<string, unknown>) => void }) {
  const events = useActivityStore((s) => s.events)
  const clear = useActivityStore((s) => s.clear)
  const history = useActivityStore((s) => s.history)
  const hasMore = useActivityStore((s) => s.hasMore)
  const loading = useActivityStore((s) => s.loading)
  const loadOlder = useActivityStore((s) => s.loadOlder)
  const setServerFilter = useActivityStore((s) => s.setFilter)
  const storeFilter = useActivityStore((s) => s.filter)
  const { kind: filter, status: statusFilter, text } = useActivityStore((s) => s.ui)
  const setUi = useActivityStore((s) => s.setUi)
  const [query, setQuery] = useState(text.trim())
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 250)
    return () => clearTimeout(t)
  }, [text])
  // Keyed by refId-or-id, matching the store's upsert key, so an entry that is
  // updated in place (running → failed) stays open across the update.
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const toggle = (k: string) => setOpen((s) => {
    const n = new Set(s)
    if (n.has(k)) n.delete(k); else n.add(k)
    return n
  })

  const kinds = FILTERS[filter].kinds
  const statuses = STATUS_FILTERS[statusFilter].statuses
  const active = useMemo(
    () => ({ kinds: kinds ?? undefined, statuses: statuses ?? undefined, query: query || undefined }),
    [kinds, statuses, query],
  )
  // A filter that differs from the store's restarts the server list. On remount they agree, so
  // the list the store already holds is kept.
  useEffect(() => {
    if (JSON.stringify(active) !== JSON.stringify(storeFilter)) setServerFilter(active, onSend)
  }, [active, storeFilter, onSend, setServerFilter])

  const clearedAt = useActivityStore((s) => s.clearedAt)
  const rows = useMemo(() => composeRows(events, history, active, clearedAt), [events, history, active, clearedAt])

  const footer = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = footer.current
    if (!el || !hasMore || loading || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => { if (entries.some((x) => x.isIntersecting)) loadOlder(onSend) })
    io.observe(el)
    return () => io.disconnect()
  }, [hasMore, loading, history.length, rows.length, loadOlder, onSend])

  return (
    <>
      <header className="viewhead">
        <h2 className="viewtitle">Activity</h2>
        <p className="viewsub">Everything she has done, newest first.</p>
      </header>

      <div className="frow split" style={{ marginTop: 0, marginBottom: 14 }}>
        <div className="seg" role="group" aria-label="Filter activity">
          {FILTERS.map((f, i) => (
            <button
              key={f.label}
              type="button"
              aria-pressed={i === filter}
              onClick={() => setUi({ kind: i })}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Filter by status">
          {STATUS_FILTERS.map((f, i) => (
            <button key={f.label} type="button" aria-pressed={i === statusFilter} onClick={() => setUi({ status: i })}>{f.label}</button>
          ))}
        </div>
        <input type="search" placeholder="Search activity…" aria-label="Search activity" value={text} onChange={(e) => setUi({ text: e.target.value })} />
        {(events.length > 0 || history.length > 0) && (
          <button type="button" className="btn danger" onClick={clear}>Clear</button>
        )}
      </div>

      {rows.length === 0 && !hasMore ? (
        <div className="empty">
          {isFiltered(active) ? (
            <><b>Nothing matches</b>Try a different filter or search.</>
          ) : (
            <><b>Nothing logged</b>Every tool she reaches for, and every failure, lands here.</>
          )}
        </div>
      ) : (
        <div className="rows">
          {rows.map((e) => {
            const key = e.refId ?? e.id
            const expandable = hasDebug(e)
            const isOpen = expandable && open.has(key)
            return (
              <div
                key={e.id}
                className={`row tight${expandable ? ' expandable' : ''}`}
                data-tone={toneFor(e) || undefined}
                data-open={isOpen || undefined}
                role={expandable ? 'button' : undefined}
                tabIndex={expandable ? 0 : undefined}
                aria-expanded={expandable ? isOpen : undefined}
                onClick={expandable ? () => toggle(key) : undefined}
                onKeyDown={expandable ? (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(key) } } : undefined}
              >
                <div className="row-main">
                  <div className="row-title">
                    {e.title}
                    {' '}
                    <span className={`pill ${toneFor(e)}`} style={{ marginLeft: 4 }}>{e.status}</span>
                    {expandable && <span className="actdebug-hint">{isOpen ? 'hide details' : 'details'}</span>}
                  </div>
                  {e.detail && <div className="row-sub mono">{e.detail}</div>}
                  {isOpen && <DebugPanel e={e} />}
                </div>
                <span className="row-time">{rel(e.ts)}</span>
              </div>
            )
          })}
        </div>
      )}
      <div ref={footer} className="row-sub" style={{ textAlign: 'center', padding: '12px 0' }}>
        {hasMore || loading ? 'Loading…' : rows.length > 0 ? 'No more' : null}
      </div>
    </>
  )
}
