import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { POKE_MS } from '../lib/mochi'
import type { NotchHost } from './host'
import { agentSignal, companionMood, finishedIds, holdFires, HOLD_MS, type Convo } from './companion-state'
import { headerLine } from './yuri-sessions'

/** How long the happy bounce for a finished agent plays. */
const DONE_MS = 2500
/** How often the doze check runs while the panel is open. */
const IDLE_TICK_MS = 5000

/**
 * The open panel's header: Yuri as a companion. She wears the avatar the user picked, her
 * mood follows her own state, the user's agents and the user (eyes follow the cursor — the
 * avatar does that itself — a poke on tap, a doze after a few quiet minutes). Press and hold
 * to talk: it toggles voice, the same as the old click. Nothing here takes keyboard focus
 * beyond the one button.
 */
export function CompanionStage({ host, convo }: { host: NotchHost; convo: Convo }) {
  const yuri = host.yuri
  const [poke, setPoke] = useState(false)
  const [done, setDone] = useState(false)
  const [holding, setHolding] = useState(false)
  const [idleMs, setIdleMs] = useState(0)
  const lastActive = useRef(Date.now())
  const doneTimer = useRef(0)
  const timers = useRef<number[]>([])
  const later = (fn: () => void, ms: number) => { timers.current.push(window.setTimeout(fn, ms)) }
  useEffect(() => () => { timers.current.forEach(clearTimeout); clearTimeout(doneTimer.current) }, [])

  const voice = yuri?.state ?? 'disconnected'
  const signal = agentSignal(host.sessions)

  // Anything happening counts as activity (opening the panel included: she is mounted then).
  useEffect(() => { lastActive.current = Date.now(); setIdleMs(0) }, [convo, voice, signal, host.sessions])
  useEffect(() => {
    const bump = () => { lastActive.current = Date.now() }
    window.addEventListener('pointermove', bump, { passive: true })
    const t = setInterval(() => setIdleMs(Date.now() - lastActive.current), IDLE_TICK_MS)
    return () => { window.removeEventListener('pointermove', bump); clearInterval(t) }
  }, [])

  // A session that just finished: a short happy bounce.
  const prevSessions = useRef(host.sessions)
  useEffect(() => {
    const finished = finishedIds(prevSessions.current, host.sessions)
    prevSessions.current = host.sessions
    if (finished.length) {
      setDone(true)
      clearTimeout(doneTimer.current) // a second finish extends the bounce rather than being cut short
      doneTimer.current = window.setTimeout(() => setDone(false), DONE_MS)
    }
  }, [host.sessions])

  const mood = companionMood({ voice, convo, agent: done ? 'done' : signal, idleMs, poke })

  // Tap = poke; hold >= 450 ms without moving = talk (toggle voice); a hold never also pokes.
  const press = useRef<{ x: number; y: number; dxy: number; held: boolean; timer: number } | null>(null)
  const clearPress = () => { if (press.current) clearTimeout(press.current.timer); press.current = null; setHolding(false) }
  useEffect(() => clearPress, [])
  const onDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !yuri) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = { x: e.screenX, y: e.screenY, dxy: 0, held: false, timer: 0 }
    p.timer = window.setTimeout(() => {
      if (press.current !== p || !holdFires(p.dxy, p.held)) return
      p.held = true
      yuri.toggleVoice()
    }, HOLD_MS)
    press.current = p
    setHolding(true)
  }
  const onMove = (e: PointerEvent<HTMLButtonElement>) => {
    const p = press.current
    if (p) p.dxy = Math.hypot(e.screenX - p.x, e.screenY - p.y)
  }
  const onUp = (e: PointerEvent<HTMLButtonElement>) => {
    const p = press.current
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    clearPress()
    if (!p || p.held || p.dxy >= 4) return
    setPoke(true)
    later(() => setPoke(false), POKE_MS)
  }
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.repeat) return
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); yuri?.toggleVoice() }
  }

  const line = idleMs >= 180_000 && mood === 'sleeping' ? 'Dozing'
    : voice === 'disconnected' && host.link === 'up' ? 'Voice off · hold her to talk'
      : headerLine(host.link, yuri?.state)

  return (
    <div className="notch-who notch-cstage" data-holding={holding || undefined}>
      {yuri && (
        <button
          type="button"
          className="notch-yuri notch-cstage-body"
          title="Tap to poke · hold to talk"
          aria-label={voice === 'disconnected' ? 'Yuri: hold to talk' : 'Yuri: hold to stop voice'}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={clearPress}
          onKeyDown={onKey}
        >
          <yuri.Avatar size="stage" mood={mood} />
        </button>
      )}
      <div>
        <div className="notch-who-name">Yuri</div>
        <div className="notch-who-line">{line}</div>
      </div>
    </div>
  )
}
