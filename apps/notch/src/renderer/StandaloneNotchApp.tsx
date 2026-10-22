import { useEffect, useLayoutEffect, useReducer, useRef, useState, type CSSProperties } from 'react'
import { BANNER_MS, bannerFor, type NotchSession } from '@yuri/agent-watch'
import {
  bannerReducer, EMPTY_BANNER, focusEffect, FOLD_DELAY_MS, INITIAL_NOTCH_UI, notchUiReducer, type NotchUiEvent,
} from '@yuri-ui/notch/notch-ui-state'
import { Banner, Folded, foldedSize, MORPH_MS, NotchShape, shapeSize, type NotchLayoutUI } from '@yuri-ui/notch/NotchViews'
import { OpenPanel } from '@yuri-ui/notch/NotchPanel'
import { NotchSettingsView } from '@yuri-ui/notch/NotchSettingsView'
import { FirstRunCard } from '@yuri-ui/notch/FirstRunCard'
import { useStandaloneNotchHost } from './useStandaloneNotchHost'

/**
 * The standalone notch's shell: the same stage, folding, banners and focus rules as
 * desktop-ui's NotchApp, minus everything that needs Yuri (her socket, voice, the wake word).
 * It renders the reused notch components against useStandaloneNotchHost.
 *
 * KNOWN DUPLICATION: this body mirrors NotchApp's. NotchApp mixes the shell with Yuri's wiring,
 * so it cannot be imported; the follow-up is to extract a host-neutral `NotchShell({ host })`
 * in desktop-ui and have both apps render it (see README).
 */
export default function StandaloneNotchApp() {
  const api = window.agentNotch
  const host = useStandaloneNotchHost()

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
    if (effect === 'focus') api.focus()
    else if (effect === 'blur') api.blur()
  }, [api, ui.view])

  // The page itself is see-through; only what we draw is visible.
  useEffect(() => {
    document.documentElement.classList.add('notch-root')
    return () => document.documentElement.classList.remove('notch-root')
  }, [])

  useEffect(() => {
    void api.getLayout().then((l) => { if (l) setLayout(l as NotchLayoutUI) })
    const offLayout = api.onLayout((l) => setLayout(l as NotchLayoutUI))
    const offCommand = api.onCommand((command) => dispatch({ type: 'command', command }, 'command'))
    // First launch: open once so the first-run card is seen.
    void api.getSettings().then((s) => { if (!s.setupDone) dispatch({ type: 'command', command: 'open' }, 'other') })
    return () => { offLayout(); offCommand() }
  }, [api])

  // Click-through everywhere except what is drawn; hover only over the notch itself.
  useEffect(() => {
    let interactive = false
    let hovering = false
    const update = (target: EventTarget | null) => {
      const el = target instanceof Element ? target : null
      const hit = !!el?.closest('[data-notch-hit]')
      const hover = !!el?.closest('[data-notch-hover]')
      if (hit !== interactive) { interactive = hit; api.setInteractive(hit) }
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
  }, [api])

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
        offsetX={(open ? layout.openPanelOffsetX : layout.shapeOffsetX) ?? 0}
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
