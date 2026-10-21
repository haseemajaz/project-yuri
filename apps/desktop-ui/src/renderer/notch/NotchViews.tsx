import type { ReactNode } from 'react'
import type { BannerItem, CountKey, NotchSession } from '@yuri/agent-watch'
import { stateCounts } from '@yuri/agent-watch'
import type { NotchHostYuri } from './host'

/** Where the notch sits, from main (notch-geometry.ts). */
export interface NotchLayoutUI { hasNotch: boolean; notchWidth: number; notchHeight: number }

const EAR = 70
/** The notch Yuri draws where the screen has none: about a real one's width. */
export const VIRTUAL_NOTCH_WIDTH = 200

/**
 * Always a notch, hanging from the top edge: over a real one it spans the camera with an
 * ear each side; on a screen without one Yuri draws a notch of her own, so it reads as
 * part of the screen rather than a badge floating on it.
 */
export function foldedSize(l: NotchLayoutUI): { width: number; height: number; top: number } {
  return { width: l.hasNotch ? l.notchWidth + 2 * EAR : VIRTUAL_NOTCH_WIDTH, height: l.notchHeight, top: 0 }
}

/**
 * Her body in the folded ear: plain CSS, never the animated canvas, so the folded notch
 * costs nothing while nothing changes. It pulses (CSS only) while she listens or talks.
 */
export function EarAvatar({ yuri }: { yuri?: NotchHostYuri }) {
  if (!yuri) return <span className="notch-ear-dot" />
  const live = yuri.state === 'listening' || yuri.state === 'speaking'
  return (
    <span
      className={`notch-ear-avatar notch-body-${yuri.body}`}
      data-live={live || undefined}
      data-off={yuri.state === 'disconnected' || undefined}
      aria-label={`Yuri: ${yuri.state}`}
    />
  )
}

const DOT_ORDER: CountKey[] = ['working', 'idle', 'done', 'error']

export const OPEN_WIDTH = 880
export const OPEN_MAX_HEIGHT = 640
/** How long the shape takes to grow or fold (--notch-morph in notch.css); leaving content waits this long. */
export const MORPH_MS = 240

/** The one shape's size: the folded notch, or the panel as tall as its content. */
export function shapeSize(open: boolean, folded: { width: number; height: number }, panelHeight: number): { width: number; height: number } {
  if (!open) return { width: folded.width, height: folded.height }
  return { width: OPEN_WIDTH, height: Math.min(OPEN_MAX_HEIGHT, Math.max(folded.height, panelHeight)) }
}

/**
 * The black body of the notch. Folded and open are the same element, so opening is the
 * notch growing into the panel (width, height and corners animate) rather than one thing
 * swapped for another. The flared top corners hang outside it; the clip keeps content
 * inside its rounded edge while it grows.
 */
export function NotchShape({ size, open, asks, onActivate, children }: {
  size: { width: number; height: number }; open: boolean; asks: boolean; onActivate(): void; children: ReactNode
}) {
  return (
    <div
      className="notch-shape"
      data-open={open || undefined}
      data-asks={asks || undefined}
      data-notch-hit
      data-notch-hover
      style={{ width: size.width, height: size.height }}
      onClick={open ? undefined : onActivate}
    >
      <div className="notch-shape-clip">{children}</div>
    </div>
  )
}

/** What the folded notch shows: her face in the left ear, the sessions' state in the right. */
export function Folded({ sessions, yuri }: { sessions: NotchSession[]; yuri?: NotchHostYuri }) {
  const counts = stateCounts(sessions)
  const shown = DOT_ORDER.filter((k) => counts[k] > 0)
  return (
    <div className="notch-folded">
      <div className="notch-ear left"><EarAvatar yuri={yuri} /></div>
      <div className="notch-ear right">
        {counts.asks > 0
          ? <span className="notch-asks">{counts.asks} asks</span>
          : shown.map((k) => (
            <span key={k} className="notch-count"><i className={`notch-dot notch-dot-${k}`} />{counts[k]}</span>
          ))}
      </div>
    </div>
  )
}

export function Banner({ item, top, onOpen, onDismiss, onHover }: {
  item: BannerItem; top: number; onOpen(): void; onDismiss(): void; onHover(inside: boolean): void
}) {
  const verb = item.kind === 'asks' ? 'needs you' : item.kind === 'done' ? 'finished' : 'failed'
  return (
    <div
      className="notch-banner"
      data-kind={item.kind}
      data-notch-hit
      style={{ top }}
      role="status"
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      onClick={onOpen}
    >
      <div className="notch-banner-text">
        <div className="notch-banner-title">{item.title} <span>{verb}</span></div>
        {item.line && <div className="notch-banner-line">{item.line}</div>}
      </div>
      <button
        type="button"
        className="notch-banner-x"
        aria-label="Dismiss"
        onClick={(e) => { e.stopPropagation(); onDismiss() }}
      >
        ×
      </button>
    </div>
  )
}
