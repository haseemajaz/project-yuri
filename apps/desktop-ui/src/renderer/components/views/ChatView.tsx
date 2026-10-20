import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { buildThreadItems, isNearBottom, type ThreadMessage } from '../../lib/thread'
import { useChatHistoryStore } from '../../stores/chat-history'
import { useConnectionStore } from '../../stores/connection'

const PAGE = 14

function Turn({ m }: { m: ThreadMessage }) {
  return (
    <div className={`tx-turn ${m.role === 'user' ? 'mine' : 'her'}`}>
      <span className="tx-who">{m.role === 'user' ? 'You' : 'Yuri'}</span>
      <span className="tx-text">{m.content}</span>
    </div>
  )
}

/**
 * The one continuous conversation with Yuri, from the daemon's SQLite: older
 * days are collapsed cards (opened on click), yesterday and today are inline
 * under dividers, and earlier cards load as you scroll up. The dock carries the
 * live voice session; this is the whole thread — which is why it is a view.
 */
export default function ChatView({ send }: { send: (msg: Record<string, unknown>) => void }) {
  const days = useChatHistoryStore((s) => s.days)
  const messages = useChatHistoryStore((s) => s.messages)
  const hasMore = useChatHistoryStore((s) => s.hasMore)
  const loaded = useChatHistoryStore((s) => s.loaded)
  const loadingOlder = useChatHistoryStore((s) => s.loadingOlder)
  const olderPaused = useChatHistoryStore((s) => s.olderPaused)
  const today = useChatHistoryStore((s) => s.today)
  const yesterday = useChatHistoryStore((s) => s.yesterday)
  const archives = useChatHistoryStore((s) => s.archives)
  const refreshTick = useChatHistoryStore((s) => s.refreshTick)

  const rootRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  // scrollHeight at the moment older days were requested; non-null = a prepend is pending.
  const prependFrom = useRef<number | null>(null)
  const scrolledToEnd = useRef(false)
  // Where the reader was as of their last scroll; content growing fires no scroll, so this still
  // says where they were before a refresh added turns.
  const nearBottom = useRef(true)
  // The first render can still hold a previous visit's rows (loaded = true); only
  // a reply that arrives after reopen() flipped it to false counts as fresh.
  const sawUnloaded = useRef(false)
  if (!loaded) sawUnloaded.current = true

  // Fetch fresh history when the view mounts (i.e. each time it is opened), and
  // again if the daemon link (re)opens while it is — one sent while the link is
  // down is dropped. Voice need not be on. Not keyed on `send`: it is a new
  // closure every render, and depending on it would re-fire on the daemon's own
  // response and loop.
  const linkUp = useConnectionStore((s) => s.link === 'up')
  const linkDown = useConnectionStore((s) => s.link === 'down')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (linkUp) send({ type: 'get_thread', limit: PAGE }) }, [linkUp])

  // Opened fresh: the next reply replaces whatever a previous visit left, and
  // the scroll-to-newest waits for it rather than acting on stale rows.
  useLayoutEffect(() => { useChatHistoryStore.getState().reopen() }, [])

  // New turns while the view is open: re-ask (the store merges). Debounced, as
  // transcriptions arrive in fragments.
  const lastTick = useRef(refreshTick)
  useEffect(() => {
    if (refreshTick === lastTick.current) return
    lastTick.current = refreshTick
    const t = setTimeout(() => send({ type: 'get_thread', limit: PAGE }), 1500)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick])

  const items = useMemo(
    () => (loaded && today && yesterday ? buildThreadItems(days, messages, today, yesterday) : []),
    [loaded, days, messages, today, yesterday],
  )

  const oldest = days[0]?.day
  const panel = () => rootRef.current?.closest<HTMLElement>('.vpanel-body') ?? null

  // Older days are prepended above the reader: restore the scroll offset so the
  // content they were looking at stays put. The first load goes to the newest.
  useLayoutEffect(() => {
    const el = panel()
    if (!el) return
    if (prependFrom.current !== null && !loadingOlder) {
      // Also covers a cancelled request: nothing was added, so the delta is 0.
      el.scrollTop += el.scrollHeight - prependFrom.current
      prependFrom.current = null
    } else if (prependFrom.current !== null) {
      return
    } else if (loaded && sawUnloaded.current && !scrolledToEnd.current && items.length > 0) {
      el.scrollTop = el.scrollHeight
      scrolledToEnd.current = true
    } else if (scrolledToEnd.current && nearBottom.current) {
      // A refresh added turns while they were following along: keep the newest in view.
      el.scrollTop = el.scrollHeight
    }
  }, [items, loaded, loadingOlder])

  useEffect(() => {
    const el = panel()
    if (!el) return
    const onScroll = () => { nearBottom.current = isNearBottom(el) }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])

  // Not firing while a page is in flight: the effect re-subscribes when it lands.
  useEffect(() => {
    const target = sentinelRef.current
    const root = panel()
    if (!target || !root || !hasMore || !loaded || loadingOlder || olderPaused || !oldest) return
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        io.disconnect()
        prependFrom.current = root.scrollHeight
        useChatHistoryStore.getState().requestOlder()
        send({ type: 'get_thread', before: oldest, limit: PAGE })
      },
      { root },
    )
    io.observe(target)
    return () => io.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasMore, loaded, loadingOlder, olderPaused, oldest])

  const toggle = (day: string) => {
    const store = useChatHistoryStore.getState()
    if (store.archives[day] !== undefined) {
      store.collapse(day)
    } else {
      store.markArchiveLoading(day)
      send({ type: 'get_day_archive', day })
    }
  }

  return (
    <div ref={rootRef}>
      <header className="viewhead">
        <h2 className="viewtitle">Conversations</h2>
        <p className="viewsub">One conversation with Yuri, kept locally.</p>
      </header>

      {!loaded && linkDown && (
        <div className="empty">
          <b>Waiting for Yuri&apos;s daemon…</b>
          The conversation appears as soon as it answers.
        </div>
      )}
      {!loaded && !linkDown && <div className="empty">Loading…</div>}
      {loaded && items.length === 0 && (
        <div className="empty">
          <b>Nothing yet</b>
          Once you have talked to her, every session shows up here.
        </div>
      )}

      {hasMore && <div ref={sentinelRef} aria-hidden="true" style={{ height: 1 }} />}

      <div className="tx thread">
        {items.map((item) => {
          if (item.kind === 'divider') {
            return <div key={`d-${item.day}`} className="daydiv">— {item.label.toUpperCase()} —</div>
          }
          if (item.kind === 'message') {
            return <Turn key={item.message.id} m={item.message} />
          }
          const archive = archives[item.day]
          const expanded = archive !== undefined
          const regionId = `daycard-${item.day}`
          return (
            <div key={`c-${item.day}`}>
              <button
                type="button"
                className="daycard"
                onClick={() => toggle(item.day)}
                aria-expanded={expanded}
                aria-controls={regionId}
              >
                <span className="daycard-date">{expanded ? '▾' : '▸'} {item.label}</span>
                <span className="daycard-sum">{item.summary || 'Not summarized yet'}</span>
                <span className="daycard-n">{item.messageCount} messages</span>
              </button>
              <div id={regionId} role="region" aria-label={`${item.label} messages`} hidden={!expanded}>
                {archive === 'loading' && <div className="daycard-load">Loading…</div>}
                {Array.isArray(archive) && (
                  <div className="tx daycard-msgs">
                    {archive.map((m) => <Turn key={m.id} m={m} />)}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
