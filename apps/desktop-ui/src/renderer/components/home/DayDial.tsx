import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { useCalendarStore } from '../../stores/calendar'
import { useRoutinesStore } from '../../stores/routines'
import { useUIStore } from '../../stores/ui'
import { target as orbTarget } from '../../lib/orb'
import {
  RING, arcPath, briefMeInput, dialItems, hitDial, pointAt, scheduleInput, type DialItem,
} from '../../lib/home/day-dial'
import { dialKey, dialPopover, fmtHour, itemHour, stepDial, type DialAction, type DialTarget } from '../../lib/home/dial-popover'
import HomePopover from './HomePopover'

interface DayDialProps {
  away: boolean
  /** The stage is too narrow for the ring (lib/home/layout.ts). */
  hidden: boolean
  w: number
  h: number
  now: number
  onSend: (msg: Record<string, unknown>) => void
  onSendText: (text: string) => void
}

const POP_W = 272
const GUIDE_W = 300
const newRequestId = () => `home-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const hourOfNow = (now: number) => { const d = new Date(now); return d.getHours() + d.getMinutes() / 60 }

/** 24 hours around her: the day so far, calendar events as arcs, routines as dots, and now. */
export default function DayDial({ away, hidden, w, h, now, onSend, onSendText }: DayDialProps) {
  const routines = useRoutinesStore((s) => s.routines)
  const opResult = useRoutinesStore((s) => s.opResult)
  const glance = useCalendarStore((s) => s.glance)
  const setView = useUIStore((s) => s.setView)

  const events = glance?.status === 'ok' ? glance.events : null
  const items = useMemo(() => dialItems({ routines, events: events ?? [], now }), [routines, events, now])

  // Resting position only: the dial is hidden while a view is open and she is in the corner.
  const c = useMemo(() => orbTarget(w, h, false, true), [w, h])
  const R = c.r * RING

  const [hover, setHover] = useState<DialTarget | null>(null)
  const [pinned, setPinned] = useState<DialTarget | null>(null)
  const [guideOpen, setGuideOpen] = useState(false)
  const [pending, setPending] = useState<{ requestId: string; create: boolean } | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  // The pinned item, as it is now (the stores may have changed it); gone if it left the dial.
  const live: DialTarget | null = useMemo(() => {
    if (!pinned) return null
    if (pinned.kind === 'empty') return pinned
    return items.find((i) => dialKey(i) === dialKey(pinned)) ?? null
  }, [pinned, items])

  const close = useCallback(() => { setPinned(null); setPending(null) }, [])
  const open = useCallback((t: DialTarget) => {
    setGuideOpen(false)
    setPending(null)
    setPinned(t)
  }, [])

  useEffect(() => { if (pinned && !live) close() }, [pinned, live, close])
  useEffect(() => { if (away || hidden) { close(); setGuideOpen(false); setHover(null) } }, [away, hidden, close])

  const answer = pending && opResult && opResult.requestId === pending.requestId ? opResult : null
  const error = answer && !answer.ok ? (answer.error ?? 'That did not work.') : null
  // A routine she just created lands on the dial by itself; the popover has done its job.
  useEffect(() => { if (answer?.ok && pending?.create) close() }, [answer, pending, close])

  const hitAt = (ev: { clientX: number; clientY: number }) => {
    const box = svgRef.current?.getBoundingClientRect()
    if (!box) return null
    return hitDial(items, { dx: ev.clientX - box.left - c.x, dy: ev.clientY - box.top - c.y, r: c.r, now })
  }

  // Esc closes; with a popover open, ← → step through the dial's items in time order.
  useEffect(() => {
    if (!pinned && !guideOpen) return
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') { close(); setGuideOpen(false); return }
      if (!live || (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight')) return
      const el = ev.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      const next = stepDial(items, live, ev.key === 'ArrowRight' ? 1 : -1)
      if (next) { ev.preventDefault(); open(next) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pinned, guideOpen, live, items, close, open])

  // A click anywhere but the ring, a popover or the ? closes what is open.
  useEffect(() => {
    if (!pinned && !guideOpen) return
    const onDown = (ev: PointerEvent) => {
      const el = ev.target as Element | null
      if (el?.closest('.hpop, .dial-band, .ringhelp')) return
      close()
      setGuideOpen(false)
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [pinned, guideOpen, close])

  const act = (id: DialAction, text?: string) => {
    if (!live) return
    const requestId = newRequestId()
    const routineOp = (type: string) => {
      if (live.kind !== 'routine') return
      setPending({ requestId, create: false })
      onSend({ type, id: live.routine.id, requestId })
    }
    switch (id) {
      case 'brief_me': onSendText('Brief me'); close(); return
      case 'what_missed': onSendText('What did I miss?'); close(); return
      case 'open_result': case 'open_log': case 'edit': setView('routines'); return
      case 'run_now': routineOp('run_routine_now'); return
      case 'pause': routineOp('pause_routine'); return
      case 'skip_today': routineOp('skip_routine_today'); return
      case 'open_calendar':
        if (live.kind === 'event' && live.event.link) window.open(live.event.link, '_blank', 'noopener')
        return
      case 'brief_before': {
        if (live.kind !== 'event') return
        const input = briefMeInput(live.event, Date.now())
        if (!input) return
        setPending({ requestId, create: true })
        onSend({ type: 'create_routine', requestId, input })
        return
      }
      case 'schedule': case 'repeat_daily': {
        if (live.kind !== 'empty' || !text) return
        setPending({ requestId, create: true })
        onSend({ type: 'create_routine', requestId, input: scheduleInput(text, live.h, Date.now(), id === 'schedule' ? 'once' : 'daily') })
        return
      }
    }
  }

  // Re-render only when what is under the pointer changes, not on every move.
  const onMove = (ev: ReactPointerEvent) => {
    const t = hitAt(ev)
    setHover((prev) => (prev && t && dialKey(prev) === dialKey(t) ? prev : t))
  }
  const onClick = (ev: ReactMouseEvent) => { const t = hitAt(ev); if (t) open(t) }

  // ---- drawing (the spec's drawDial) ----
  const nowH = hourOfNow(now)
  const focusKey = live ? dialKey(live) : hover ? dialKey(hover) : null
  const focusEmpty = (live ?? hover)?.kind === 'empty' ? (live ?? hover) as { kind: 'empty'; h: number } : null
  const at = (r: number, hr: number) => pointAt(c.x, c.y, r, hr)

  const ticks = []
  for (let hr = 0; hr < 24; hr++) {
    const major = hr % 6 === 0
    const [ax, ay] = at(R - (major ? 7 : 3), hr)
    const [bx, by] = at(R + 3, hr)
    ticks.push(<line key={`t${hr}`} className={major ? 'dial-tick major' : 'dial-tick'} x1={ax} y1={ay} x2={bx} y2={by} />)
    if (major) {
      const [lx, ly] = at(R + 17, hr)
      ticks.push(<text key={`l${hr}`} className="dial-label" x={lx} y={ly + 3.5} textAnchor="middle">{String(hr).padStart(2, '0')}</text>)
    }
  }
  const evs = items.filter((i): i is Extract<DialItem, { kind: 'event' }> => i.kind === 'event')
  const dots = items.filter((i): i is Extract<DialItem, { kind: 'routine' }> => i.kind === 'routine')
  const [nx, ny] = at(R, nowH)
  const [ix, iy] = at(R - 14, nowH)
  const [tx, ty] = at(R + 22, nowH)

  // Popover placement: beside the item, on the side away from her, inside the stage.
  let popPos: { left: number; top: number } | null = null
  if (live) {
    const [px, py] = at(R + 22, itemHour(live))
    popPos = {
      left: Math.max(12, Math.min(w - POP_W - 12, px >= c.x ? px + 10 : px - POP_W - 10)),
      top: Math.max(70, Math.min(h - 230, py - 50)),
    }
  }
  const [hx, hy] = at(R + 30, 3)
  const guidePos = { left: Math.max(12, Math.min(w - GUIDE_W - 12, hx + 11 + 10)), top: Math.max(70, hy - 11 - 140) }
  const shown = !away && !hidden && w > 0

  return (
    <>
      <svg
        ref={svgRef}
        className="homedial"
        data-away={away || hidden}
        aria-hidden="true"
        width={w}
        height={h}
      >
        {shown && (
          <>
            {ticks}
            <path className="dial-past" d={arcPath(c.x, c.y, R, 0.001, Math.max(0.002, nowH))} />
            {evs.map((e) => (
              <path
                key={dialKey(e)}
                className={focusKey === dialKey(e) ? 'dial-ev hot' : 'dial-ev'}
                d={arcPath(c.x, c.y, R + 8, e.from, Math.min(e.to, 23.99))}
              />
            ))}
            {dots.map((d) => {
              const [px, py] = at(R, d.h)
              return <circle key={dialKey(d)} className="dial-dot" data-state={d.state} cx={px} cy={py} r={focusKey === dialKey(d) ? 6 : 4} />
            })}
            {focusEmpty && (() => {
              const [gx, gy] = at(R, focusEmpty.h)
              const [lx, ly] = at(R - 22, focusEmpty.h)
              return (
                <>
                  <circle className="dial-ghost" cx={gx} cy={gy} r={6} />
                  <text className="dial-ghost-t" x={lx} y={ly + 3.5} textAnchor="middle">{fmtHour(focusEmpty.h)}</text>
                </>
              )
            })()}
            <line className="dial-hand" x1={ix} y1={iy} x2={nx} y2={ny} />
            <circle className="dial-now" cx={nx} cy={ny} r={5} />
            <text className="dial-now-t" x={tx} y={ty + 4}>now</text>
            {/* Only this band takes the pointer; the rest of the stage stays hers. */}
            <circle
              className="dial-band"
              cx={c.x}
              cy={c.y}
              r={R + 4}
              onPointerMove={onMove}
              onPointerLeave={() => setHover(null)}
              onClick={onClick}
            />
          </>
        )}
      </svg>

      <button
        type="button"
        className="ringhelp"
        data-away={!shown}
        style={{ left: hx, top: hy }}
        aria-label="How the day dial works"
        aria-expanded={guideOpen}
        tabIndex={shown ? 0 : -1}
        onClick={() => { const o = !guideOpen; close(); setGuideOpen(o) }}
      >
        ?
      </button>

      {shown && guideOpen && (
        <section className="hpop dialguide" role="dialog" aria-label="Day dial guide" style={guidePos}>
          <div className="ghead">
            <b>The day dial</b><span>· 24 hours</span>
            <button type="button" className="x" onClick={() => setGuideOpen(false)} aria-label="Close">✕</button>
          </div>
          <ul className="gl">
            <li>
              <svg viewBox="0 0 22 14"><line className="g-acc-line" x1="11" y1="1" x2="11" y2="13" /><circle className="g-acc" cx="11" cy="7" r="4" /></svg>
              <span><b>Now.</b> The faint orange arc is the day so far. Hover for what&apos;s next.</span>
            </li>
            <li>
              <svg viewBox="0 0 22 14"><circle className="g-good" cx="5" cy="7" r="3.5" /><circle className="g-hollow" cx="17" cy="7" r="3.5" /></svg>
              <span><b>Routines.</b> Green ready, grey &ldquo;all normal&rdquo;, hollow is still to come. Hover to read the result, run it now or pause it.</span>
            </li>
            <li>
              <svg viewBox="0 0 22 14"><path className="g-plan" d="M2 10 Q11 2 20 10" /></svg>
              <span><b>Calendar.</b> Hover for details; &ldquo;Brief me before&rdquo; sets a one-off routine 10 minutes ahead.</span>
            </li>
            <li>
              <svg viewBox="0 0 22 14"><circle className="g-ghost" cx="11" cy="7" r="4.5" /></svg>
              <span><b>Any empty hour.</b> Click to schedule something then, typed or said (&ldquo;at 4:30, check the build&rdquo;).</span>
            </li>
            <li>
              <svg viewBox="0 0 22 14"><rect className="g-key" x="1" y="2" width="20" height="10" rx="3" /></svg>
              <span><b>Keyboard.</b> With a popover open, ← → step through items; Esc closes.</span>
            </li>
          </ul>
        </section>
      )}

      {shown && live && popPos && (
        <HomePopover
          target={live}
          model={dialPopover(live, { items, now })}
          left={popPos.left}
          top={popPos.top}
          error={error}
          sent={!!pending && !pending.create && !answer}
          busy={!!pending && pending.create && !answer}
          onAction={act}
          onClose={close}
        />
      )}
    </>
  )
}
