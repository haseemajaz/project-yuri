import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../ui'
import { logoKind } from '../../lib/logo-kind'
import type { ConnectorStatusUI } from '../../stores/integrations'

/*
 * Pieces the Integrations view and its panels share: the logo tile and how a
 * status reads. The daemon fetches each logo and sends it inline as a data URI,
 * so the renderer never loads an outside URL. An SVG glyph (simple-icons, no
 * fill) is drawn as a mask in the current text colour so a brand's own colours
 * never land on Yuri's palette; a raster logo (a site icon) keeps its colours.
 * No logo yet — or none found — shows the initial tile.
 */
export function ConnectorLogo({ name, logo, size = 40 }: { name: string; logo?: string; size?: number }) {
  const kind = logoKind(logo)
  const box = { width: size, height: size }
  if (!logo || !kind) {
    return (
      <span className="intg-logo initial" style={box} aria-hidden="true">
        {name.trim().charAt(0).toUpperCase() || '?'}
      </span>
    )
  }
  if (kind === 'raster') {
    return (
      <span className="intg-logo raster" style={box} aria-hidden="true">
        <img className="intg-logo-img" src={logo} alt="" draggable={false} />
      </span>
    )
  }
  return (
    <span className="intg-logo" style={box} aria-hidden="true">
      <span className="intg-logo-mark" style={{ ['--logo' as string]: `url("${logo}")` }} />
    </span>
  )
}

export type Tone = 'good' | 'warn' | 'bad' | 'acc' | ''

/** How a status reads on a card and in the panel. `disconnected` has no label: it is the absence of one. */
export const STATUS: Record<ConnectorStatusUI, { label: string; tone: Tone }> = {
  disconnected: { label: '', tone: '' },
  connecting: { label: 'Connecting', tone: 'acc' },
  connected: { label: 'Connected', tone: 'good' },
  needs_auth: { label: 'Needs sign-in', tone: 'warn' },
  error: { label: 'Error', tone: 'bad' },
  not_installed: { label: 'Not installed', tone: 'warn' },
}

/**
 * The overlay a connector's panel and the add form open in — overlays.css's
 * scrim + modal, portalled to <body> so the view's own transform and scroll
 * never clip or move it. The user opened it, so it closes on Escape, ✕, or a
 * click on the scrim itself (not a drag that ends there).
 */
export function Overlay({ title, head, onClose, children }: {
  title: string; head: ReactNode; onClose: () => void; children: ReactNode
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div className="scrim" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal intg-modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div className="intg-modal-title">{head}</div>
          <button type="button" className="iconbtn" onClick={onClose} aria-label="Close">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="modal-body scrollarea">{children}</div>
      </div>
    </div>,
    document.body,
  )
}
