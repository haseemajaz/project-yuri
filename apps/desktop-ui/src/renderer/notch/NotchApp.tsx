import { useEffect, useLayoutEffect, useReducer, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent } from 'react'
import { BANNER_MS, bannerFor, foldedWidth, isDoubleClick, isDrag, notchPlacement, stateCounts, type NotchSession } from '@yuri/agent-watch'
import { useDaemonSocket } from '../hooks/useDaemonSocket'
import { useSharedSession } from '../hooks/useSharedSession'
import { useWakeWord } from '../hooks/useWakeWord'
import { useWakeWordSync } from '../hooks/useWakeWordSync'
import { useAudioStore } from '../stores/audio'
import { useConnectionStore } from '../stores/connection'
import { subscribeMicMuted } from '../lib/mute'
import { playWakeUpChime } from '../lib/chime'
import {
  bannerReducer, causeAfter, EMPTY_BANNER, focusEffect, FOLD_DELAY_MS, INITIAL_NOTCH_UI, notchUiReducer,
  type NotchUiEvent,
} from './notch-ui-state'
import { useYuriNotchHost } from './useYuriNotchHost'
import { useCompanionConvo } from './useCompanionConvo'
import { companionView, HOLD_MS, holdFires, lingerRemaining, suppressClickAfter } from './companion-state'
import { CompanionStage } from './CompanionStage'
import { Banner, EyesLip, Folded, foldedSize, MORPH_MS, NotchEyes, NotchShape, shapeSize, type NotchLayoutUI } from './NotchViews'
import { compactSize, eyesState, gazeOffset, notchPresence, type NotchPresence, type PresenceInput } from './presence'
import { OpenPanel } from './NotchPanel'
import { NotchSettingsView } from './NotchSettingsView'
import { FirstRunCard } from './FirstRunCard'

interface NotchBridge {
  getDaemonPort?: () => number
  getNotchSettings?: () => Promise<{ enabled?: boolean; setupDone?: boolean } | null>
  getNotchLayout?: () => Promise<NotchLayoutUI | null>
  onNotchLayout?: (cb: (l: NotchLayoutUI) => void) => () => void
  onNotchCommand?: (cb: (c: 'toggle' | 'open' | 'fold') => void) => () => void
  setNotchInteractive?: (b: boolean) => void
  focusNotch?: () => void
  blurNotch?: () => void
  setNotchPosition?: (fraction: number) => void
  resetNotchPosition?: () => void
}
const bridge = (): NotchBridge => (window as unknown as { yuri?: NotchBridge }).yuri ?? {}

/**
 * The notch window. When the notch is on it replaces the tray window, so it also takes
 * over that window's standing jobs: its own daemon link, the shared voice session and
 * the always-on "Hey Yuri" listener.
 */
export default function NotchApp() {
  const port = bridge().getDaemonPort?.() ?? 9600
  const daemon = useDaemonSocket(port)
  const { sharedConnect, sharedDisconnect } = useSharedSession(daemon.connect, daemon.disconnect)
  const host = useYuriNotchHost({ sendRawJSON: daemon.sendRawJSON, connect: sharedConnect, disconnect: sharedDisconnect })

  useWakeWordSync('host')
  useEffect(subscribeMicMuted, [])
  const status = useConnectionStore((s) => s.status)
  const wakeWordEnabled = useAudioStore((s) => s.wakeWordEnabled)
  const sharedConnectRef = useRef(sharedConnect)
  sharedConnectRef.current = sharedConnect

  const hostRef = useRef(host)
  hostRef.current = host

  const [ui, dispatchUi] = useReducer(notchUiReducer, INITIAL_NOTCH_UI)
  const [layout, setLayout] = useState<NotchLayoutUI | null>(null)
  /** The folded shape's offset while dragged, and until main's layout confirms the drop. */
  const [dragOffset, setDragOffset] = useState<number | null>(null)

  // Why the view last changed decides focus: only a keyboard command takes it, and
  // folding always gives it back (focusEffect).
  const cause = useRef<'command' | 'pointer' | 'other'>('other')
  const dispatch = (e: NotchUiEvent, why: 'command' | 'pointer' | 'other') => {
    cause.current = causeAfter(cause.current, e, why)
    dispatchUi(e)
  }
  // The companion: a breathing cue on the folded notch while voice is on, and a bubble while
  // she talks — both only while Yuri's own window is not in front (companionView).
  const voiceOn = host.yuri?.state === 'listening' || host.yuri?.state === 'speaking' || host.yuri?.state === 'watching'
  const convoState = useCompanionConvo(!!voiceOn)
  const [clock, setClock] = useState(() => Date.now())
  useEffect(() => {
    const t0 = Date.now()
    setClock(t0)
    const ms = lingerRemaining(convoState.quietSince, t0)
    if (ms <= 0) return
    const t = setTimeout(() => setClock(Date.now()), ms + 20)
    return () => clearTimeout(t)
  }, [convoState])
  const companion = companionView({
    voiceOn: !!voiceOn, mainFocused: host.mainFocused, convo: convoState.convo, quietSince: convoState.quietSince,
    now: clock, notchOpen: ui.view === 'open',
  })
  // The talking bubble (her orb + a line of what is said) is retired: the eyes in the compact
  // notch show her listening and speaking instead, without covering the screen. companionView
  // still drives the folded strip's breathing cue.

  const lastView = useRef(ui.view)
  useEffect(() => {
    const effect = focusEffect(lastView.current, ui.view, cause.current)
    lastView.current = ui.view
    if (effect === 'focus') bridge().focusNotch?.()
    else if (effect === 'blur') bridge().blurNotch?.()
  }, [ui.view])

  useWakeWord(wakeWordEnabled && status === 'disconnected', port, () => {
    playWakeUpChime()
    dispatch({ type: 'command', command: 'open' }, 'other')
    sharedConnectRef.current()
  })

  // The page itself is see-through; only what we draw is visible.
  useEffect(() => {
    document.documentElement.classList.add('notch-root')
    return () => document.documentElement.classList.remove('notch-root')
  }, [])

  useEffect(() => {
    const b = bridge()
    // A new layout from main is the truth: it ends any local drag offset.
    const apply = (l: NotchLayoutUI) => { setDragOffset(null); setLayout(l) }
    void b.getNotchLayout?.().then((l) => { if (l) apply(l) })
    const offLayout = b.onNotchLayout?.(apply)
    const offCommand = b.onNotchCommand?.((command) => dispatch({ type: 'command', command }, 'command'))
    // First launch with the notch on: open once so the first-run card is seen.
    void b.getNotchSettings?.().then((s) => { if (s?.enabled && !s.setupDone) dispatch({ type: 'command', command: 'open' }, 'other') })
    return () => { offLayout?.(); offCommand?.() }
  }, [])

  // How much of the folded notch shows, from the pointer (presence.ts). The handler below
  // reads its inputs from this ref, so it is set every render and the handler never goes stale.
  const [presence, setPresence] = useState<NotchPresence>('eyes')
  const presenceRef = useRef<NotchPresence>('eyes')
  const presenceInput = useRef<Omit<PresenceInput, 'cursor' | 'prev'> & { eyesY: number } | null>(null)
  const cursorRef = useRef<{ x: number; y: number } | null>(null)
  const gazeRef = useRef<HTMLSpanElement>(null)
  const recomputePresence = () => {
    const i = presenceInput.current
    if (!i) return
    const next = notchPresence({ ...i, cursor: cursorRef.current, prev: presenceRef.current })
    if (next !== presenceRef.current) { presenceRef.current = next; setPresence(next) }
    const c = cursorRef.current
    const g = gazeRef.current
    if (g) {
      const o = c ? gazeOffset(c.x - i.centreX, c.y - i.eyesY) : { x: 0, y: 0 }
      g.style.setProperty('--gx', `${o.x.toFixed(2)}px`)
      g.style.setProperty('--gy', `${o.y.toFixed(2)}px`)
    }
  }
  const recomputeRef = useRef(recomputePresence)
  recomputeRef.current = recomputePresence

  // Click-through everywhere except what is drawn; hover only over the notch itself
  // (resting on a banner must not pop the panel open).
  useEffect(() => {
    let interactive = false
    let hovering = false
    const update = (target: EventTarget | null) => {
      const el = target instanceof Element ? target : null
      const hit = !!el?.closest('[data-notch-hit]')
      const hover = !!el?.closest('[data-notch-hover]')
      if (hit !== interactive) { interactive = hit; bridge().setNotchInteractive?.(hit) }
      if (hover !== hovering) { hovering = hover; dispatch({ type: 'pointer', inside: hover }, 'pointer') }
    }
    const onMove = (e: MouseEvent) => {
      update(e.target)
      cursorRef.current = { x: e.clientX, y: e.clientY }
      recomputeRef.current()
    }
    const onLeave = () => {
      update(null)
      cursorRef.current = null
      recomputeRef.current()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dispatch({ type: 'escape' }, 'command') }
    document.addEventListener('mousemove', onMove)
    document.documentElement.addEventListener('mouseleave', onLeave)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.documentElement.removeEventListener('mouseleave', onLeave)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  useEffect(() => {
    if (!ui.pending) return
    const t = setTimeout(() => dispatch({ type: 'timer' }, 'pointer'), FOLD_DELAY_MS)
    return () => clearTimeout(t)
  }, [ui.pending])

  // Banners: what changed since the last snapshot, newest shown, gone once answered anywhere.
  const prevSessions = useRef<NotchSession[] | null>(null)
  const [bannerState, bannerDispatch] = useReducer(bannerReducer, EMPTY_BANNER)
  const banner = bannerState.item
  const alerts = host.settings.alerts
  useEffect(() => {
    const prev = prevSessions.current
    prevSessions.current = host.sessions
    if (prev === null || alerts === 'off') return
    const items = bannerFor(prev, host.sessions)
    if (items.length) bannerDispatch({ type: 'show', item: items[items.length - 1] })
  }, [host.sessions, alerts])
  useEffect(() => {
    if (banner?.kind === 'asks' && !host.sessions.some((s) => s.pending.some((r) => r.id === banner.key))) bannerDispatch({ type: 'clear' })
  }, [host.sessions, banner])
  useEffect(() => {
    if (!banner || alerts !== 'banner' || bannerState.hover) return
    const t = setTimeout(() => bannerDispatch({ type: 'clear' }), BANNER_MS)
    return () => clearTimeout(t)
  }, [banner, bannerState.hover, alerts])
  useEffect(() => { if (alerts === 'off') bannerDispatch({ type: 'clear' }) }, [alerts])

  // The panel stays mounted while the shape folds around it, then leaves; and the shape
  // grows to the panel's real height, which is measured as its content changes.
  const open = ui.view === 'open'
  const [panelMounted, setPanelMounted] = useState(open)
  useEffect(() => {
    if (open) { setPanelMounted(true); return }
    const t = setTimeout(() => setPanelMounted(false), MORPH_MS)
    return () => clearTimeout(t)
  }, [open])
  const isBubble = ui.view === 'companion'
  const panelRef = useRef<HTMLDivElement>(null)
  const [panelHeight, setPanelHeight] = useState(0)
  useLayoutEffect(() => {
    const el = panelRef.current
    if (!el) { setPanelHeight(0); return }
    const measure = () => setPanelHeight(el.scrollHeight)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [panelMounted])

  // Dragging the folded notch along the top edge. Renderer-only: the window spans the
  // display and never moves (moving it under a held button at the top edge opens Mission
  // Control), so the drag is just an offset of the drawn shape, with no IPC until the
  // drop. A press that never moves 4 px is a click, as before.
  const press = useRef<{ x: number; y: number; moved: boolean; base: number; fraction: number; dxy: number; held: boolean; timer: number } | null>(null)
  const suppressClick = useRef(false)
  useEffect(() => () => { if (press.current) clearTimeout(press.current.timer) }, [])
  const lastOpenClick = useRef<{ t: number; x: number; y: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  // The window is the display, so its width is the display's; the same clamp main applies.
  const placeAt = (centre: number) => {
    const w = window.innerWidth
    const l = layout
    const stub = { id: 0, internal: true, bounds: { x: 0, y: 0, width: w, height: 0 }, workArea: { x: 0, y: 0, width: w, height: 0 } }
    return notchPlacement(stub, centre / w, { foldedWidth: l ? foldedWidth(l.hasNotch, l.notchWidth) : 0 })
  }
  const onShapeDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || ui.view !== 'folded') return
    const p = { x: e.screenX, y: e.screenY, moved: false, base: window.innerWidth / 2 + (layout?.shapeOffsetX ?? 0), fraction: -1, dxy: 0, held: false, timer: 0 }
    // Press and hold (still) = talk: toggles voice. A drag (4 px) cancels it, a tap never reaches it.
    if (hostRef.current.yuri) {
      p.timer = window.setTimeout(() => {
        if (press.current !== p || !holdFires(p.dxy, p.held, p.moved)) return
        p.held = true
        hostRef.current.yuri?.toggleVoice()
      }, HOLD_MS)
    }
    press.current = p
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onShapeMove = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current
    if (!p) return
    const dx = e.screenX - p.x
    p.dxy = Math.hypot(dx, e.screenY - p.y)
    if (p.held) return
    if (!p.moved) {
      if (!isDrag(dx, e.screenY - p.y)) return
      p.moved = true
      setDragging(true)
    }
    const placed = placeAt(p.base + dx)
    p.fraction = placed.fraction
    setDragOffset(placed.shapeOffsetX)
  }
  const onShapeUp = (e: PointerEvent<HTMLDivElement>) => {
    const p = press.current
    press.current = null
    if (!p) return
    clearTimeout(p.timer)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (p.held) {
      setDragging(false)
      // A completed hold already did its one thing; the click that follows must not open the panel.
      if (suppressClickAfter('hold')) { suppressClick.current = true; setTimeout(() => { suppressClick.current = false }, 0) }
      return
    }
    if (!p.moved) return
    setDragging(false)
    if (p.fraction >= 0) bridge().setNotchPosition?.(p.fraction)
    if (suppressClickAfter('drag')) suppressClick.current = true // the click that follows a drag must not open it
    setTimeout(() => { suppressClick.current = false }, 0)
  }
  // Opens on the first click as before; a second quick click on the same spot is a
  // double-click: fold back and return to the centre.
  const onShapeActivate = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (suppressClick.current) return
    const now = { t: Date.now(), x: e.screenX, y: e.screenY }
    if (open) {
      if (isDoubleClick(lastOpenClick.current, now)) {
        lastOpenClick.current = null
        bridge().resetNotchPosition?.()
        dispatch({ type: 'command', command: 'fold' }, 'pointer')
      }
      return
    }
    lastOpenClick.current = now
    dispatch({ type: 'command', command: 'open' }, 'pointer')
  }

  const forced = open || isBubble || dragging || !!banner || host.sessions.some((s) => s.pending.length > 0)
  // Something must be seen (or the pointer is mid-press): re-decide without waiting for a mouse move.
  useEffect(() => { recomputeRef.current() }, [forced, layout, dragOffset])

  if (!layout) {
    presenceInput.current = null
    return null
  }
  const size = foldedSize(layout)
  const bubble = ui.view === 'companion'
  const foldedX = dragOffset ?? layout.shapeOffsetX ?? 0
  const compact = presence === 'full' ? null : compactSize(layout, presence)
  presenceInput.current = {
    centreX: window.innerWidth / 2 + foldedX,
    layout,
    fullWidth: size.width,
    forced,
    eyesY: layout.hasNotch ? layout.notchHeight + 8 : 10,
  }
  const counts = stateCounts(host.sessions)
  const eyes = (
    <NotchEyes
      state={eyesState({ voice: host.yuri?.state, muted: !!host.yuri?.muted, asks: counts.asks > 0, working: counts.working > 0 })}
      body={host.yuri?.body ?? 'none'}
      gazeRef={gazeRef}
    />
  )
  const lipHeight = layout.hasNotch && compact ? compact.lip : 0
  const shapeX = open ? layout.openPanelOffsetX ?? 0 : foldedX
  // Keep the banner inside the window (it is 400 px wide, the window as wide as the display).
  const bannerMax = Math.max(0, (window.innerWidth - 400) / 2 - 8)
  const bannerX = Math.max(-bannerMax, Math.min(bannerMax, foldedX))
  const stageStyle = { '--notch-h': `${layout.notchHeight}px`, '--banner-x': `${bannerX}px` } as CSSProperties
  const asks = counts.asks > 0

  return (
    <div className="notch-stage" style={stageStyle}>
      <NotchShape
        size={compact ?? shapeSize(open, size, panelHeight, bubble)}
        presence={presence}
        lip={layout.hasNotch ? <EyesLip height={lipHeight}>{eyes}</EyesLip> : undefined}
        open={open}
        asks={asks}
        bubble={bubble}
        dragging={dragging}
        offsetX={shapeX}
        onActivate={onShapeActivate}
        onClickOpen={onShapeActivate}
        onPointerDown={onShapeDown}
        onPointerMove={onShapeMove}
        onPointerUp={onShapeUp}
      >
        <Folded sessions={host.sessions} yuri={host.yuri} cue={companion !== 'none'} />
        {!layout.hasNotch && <div className="notch-eyes-tab">{eyes}</div>}
        {panelMounted && (
          <div className="notch-panel-wrap" ref={panelRef}>
            <OpenPanel
              host={host}
              tab={ui.tab}
              onTab={(tab) => dispatch({ type: 'tab', tab }, 'pointer')}
              top={!host.settings.setupDone ? <FirstRunCard host={host} /> : undefined}
              settingsView={<NotchSettingsView host={host} />}
              stage={host.yuri ? <CompanionStage host={host} convo={convoState.convo} /> : undefined}
            />
          </div>
        )}
      </NotchShape>
      {banner && ui.view === 'folded' && (
        <Banner
          item={banner}
          top={size.top + (compact ? compact.height + lipHeight : size.height) + 8}
          onHover={(inside) => bannerDispatch({ type: 'hover', inside })}
          onOpen={() => { bannerDispatch({ type: 'clear' }); dispatch({ type: 'command', command: 'open' }, 'pointer') }}
          onDismiss={() => bannerDispatch({ type: 'clear' })}
        />
      )}
    </div>
  )
}
