import { useEffect, useState } from 'react'
import { useChatHistoryStore, type ChatSession } from '../../stores/chat-history'
import { useConnectionStore } from '../../stores/connection'
import { Icon } from '../ui'

/** Today shows a time; anything older shows the date too. */
function when(ts: number): string {
  try {
    const d = new Date(ts)
    const sameDay = d.toDateString() === new Date().toDateString()
    return sameDay
      ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

/**
 * Every conversation Yuri has had, from the daemon's SQLite. The dock carries
 * the live thread; this is the archive — which is why it is a view and not part
 * of the dock.
 */
export default function ChatView({ onRequest }: { onRequest: () => void }) {
  const sessions = useChatHistoryStore((s) => s.sessions)
  const loaded = useChatHistoryStore((s) => s.loaded)
  const [open, setOpen] = useState<Set<string>>(new Set())

  // Fetch fresh history when the view mounts (i.e. each time it is opened), and
  // again if the daemon link (re)opens while it is — one sent while the link is
  // down is dropped. Voice need not be on. Not keyed on `onRequest`: it is a new
  // closure every render, and depending on it would re-fire on the daemon's own
  // response and loop.
  const linkUp = useConnectionStore((s) => s.link === 'up')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (linkUp) onRequest() }, [linkUp])

  // Expand the newest conversation, once — never on later refreshes, or a
  // section the user deliberately collapsed would spring open again.
  useEffect(() => {
    if (sessions.length > 0) setOpen((prev) => (prev.size === 0 ? new Set([sessions[0].id]) : prev))
  }, [sessions])

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const nonEmpty = sessions.filter((s) => s.messages.length > 0)

  return (
    <>
      <h2 className="viewtitle">Conversations</h2>
      <p className="viewsub">Everything you and Yuri have said, kept locally.</p>

      {!loaded && <div className="empty">Loading…</div>}
      {loaded && nonEmpty.length === 0 && (
        <div className="empty">
          <b>Nothing yet</b>
          Once you have talked to her, every session shows up here.
        </div>
      )}

      <div className="rows">
        {nonEmpty.map((session: ChatSession, i: number) => {
          const expanded = open.has(session.id)
          const live = !session.endedAt && i === 0
          const title = session.summary || (session.endedAt ? 'Conversation' : 'Current session')
          return (
            <div key={session.id} className="row" data-tone={live ? 'acc' : undefined} style={{ flexDirection: 'column' }}>
              <button
                type="button"
                onClick={() => toggle(session.id)}
                aria-expanded={expanded}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, width: '100%',
                  background: 'none', border: 0, padding: 0, textAlign: 'left', color: 'inherit',
                }}
              >
                <span className="row-main">
                  <span className="row-title">{title}</span>
                  <span className="row-sub mono">
                    {when(session.startedAt)} · {session.messages.length} messages{live ? ' · live' : ''}
                  </span>
                </span>
                <Icon
                  name="chevron-down"
                  style={{
                    flex: '0 0 auto', color: 'var(--dim)',
                    transform: expanded ? 'none' : 'rotate(-90deg)', transition: 'transform .2s ease',
                  }}
                />
              </button>

              {expanded && (
                <div className="tx" style={{ marginTop: 10, width: '100%' }}>
                  {session.messages.map((m, idx) => (
                    <div key={idx} className={`tx-turn ${m.role === 'user' ? 'mine' : 'her'}`}>
                      <span className="tx-who">{m.role === 'user' ? 'You' : 'Yuri'}</span>
                      <span className="tx-text">{m.content}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}
