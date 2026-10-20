import { useEffect, useLayoutEffect, useReducer, useRef, useState, type CSSProperties } from 'react'
import { BANNER_MS, bannerFor, type NotchSession } from '@yuri/agent-watch'
import { useDaemonSocket } from '../hooks/useDaemonSocket'
import { useSharedSession } from '../hooks/useSharedSession'
import { useWakeWord } from '../hooks/useWakeWord'
import { useWakeWordSync } from '../hooks/useWakeWordSync'
import { useAudioStore } from '../stores/audio'
import { useConnectionStore } from '../stores/connection'
import { subscribeMicMuted } from '../lib/mute'
import { playWakeUpChime } from '../lib/chime'
import {
  bannerReducer, EMPTY_BANNER, focusEffect, FOLD_DELAY_MS, INITIAL_NOTCH_UI, notchUiReducer,
  type NotchUiEvent,
} from './notch-ui-state'
import { useYuriNotchHost } from './useYuriNotchHost'
import { Banner, Folded, foldedSize, MORPH_MS, NotchShape, shapeSize, type NotchLayoutUI } from './NotchViews'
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

  const [ui, dispatchUi] = useReducer(notchUiReducer, INITIAL_NOTCH_UI)
  const [layout, setLayout] = useState<NotchLayoutUI | null>(null)

  // Why the view last changed decides focus: only a keyboard command takes it, and
  // folding always gives it back (focusEffect).
  const cause = useRef<'command' | 'pointer' | 'other'>('other')
  const dispatch = (e: NotchUiEvent, why: 'command' | 'pointer' | 'other') => {
    cause.current = why
    dispatchUi(e)
  }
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
    void b.getNotchLayout?.().then((l) => { if (l) setLayout(l) })
    const offLayout = b.onNotchLayout?.(setLayout)
    const offCommand = b.onNotchCommand?.((command) => dispatch({ type: 'command', command }, 'command'))
    // First launch with the notch on: open once so the first-run card is seen.
    void b.getNotchSettings?.().then((s) => { if (s?.enabled && !s.setupDone) dispatch({ type: 'command', command: 'open' }, 'other') })
    return () => { offLayout?.(); offCommand?.() }
  }, [])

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
    const onMove = (e: MouseEvent) => update(e.target)
    const onLeave = () => update(null)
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

  if (!layout) return null
  const size = foldedSize(layout)
  const stageStyle = { '--notch-h': `${layout.notchHeight}px` } as CSSProperties
  const asks = host.sessions.some((s) => s.pending.length > 0)

  return (
    <div className="notch-stage" style={stageStyle}>
      <NotchShape
        size={shapeSize(open, size, panelHeight)}
        open={open}
        asks={asks}
        onActivate={() => dispatch({ type: 'command', command: 'open' }, 'pointer')}
      >
        <Folded sessions={host.sessions} yuri={host.yuri} />
        {panelMounted && (
          <div className="notch-panel-wrap" ref={panelRef}>
            <OpenPanel
              host={host}
              tab={ui.tab}
              onTab={(tab) => dispatch({ type: 'tab', tab }, 'pointer')}
              top={!host.settings.setupDone ? <FirstRunCard host={host} /> : undefined}
              settingsView={<NotchSettingsView host={host} />}
            />
          </div>
        )}
      </NotchShape>
      {banner && ui.view === 'folded' && (
        <Banner
          item={banner}
          top={size.top + size.height + 8}
          onHover={(inside) => bannerDispatch({ type: 'hover', inside })}
          onOpen={() => { bannerDispatch({ type: 'clear' }); dispatch({ type: 'command', command: 'open' }, 'pointer') }}
          onDismiss={() => bannerDispatch({ type: 'clear' })}
        />
      )}
    </div>
  )
}
