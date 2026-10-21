import type { MouseEvent, PointerEvent, ReactNode } from 'react'
import type { BannerItem, CountKey, NotchSession } from '@yuri/agent-watch'
import { foldedWidth, OPEN_PANEL_WIDTH, stateCounts, VIRTUAL_NOTCH_WIDTH as VIRTUAL_WIDTH } from '@yuri/agent-watch'
import type { MochiMood } from '../lib/mochi'
import type { NotchHostYuri } from './host'

/** Where the notch sits, from main (notch-geometry.ts). */
export interface NotchLayoutUI {
  hasNotch: boolean; notchWidth: number; notchHeight: number
  /** Folded shape / open panel centre relative to the window's centre (the user can drag the notch). */
  shapeOffsetX?: number; openPanelOffsetX?: number
}

/** The notch Yuri draws where the screen has none: about a real one's width. */
export const VIRTUAL_NOTCH_WIDTH = VIRTUAL_WIDTH

/**
 * Always a notch, hanging from the top edge: over a real one it spans the camera with an
 * ear each side; on a screen without one Yuri draws a notch of her own, so it reads as
 * part of the screen rather than a badge floating on it.
 */
export function foldedSize(l: NotchLayoutUI): { width: number; height: number; top: number } {
  return { width: foldedWidth(l.hasNotch, l.notchWidth), height: l.notchHeight, top: 0 }
}

/**
 * Her body in the folded ear: plain CSS, never the animated canvas, so the folded notch
 * costs nothing while nothing changes. It pulses (CSS only) while she listens or talks.
 */
export function EarAvatar({ yuri, cue = true }: { yuri?: NotchHostYuri; /** The listening cue: breathes only while companionView says so (never over her own window). */ cue?: boolean }) {
  if (!yuri) return <span className="notch-ear-dot" />
  const live = cue && (yuri.state === 'listening' || yuri.state === 'speaking')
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

export const OPEN_WIDTH = OPEN_PANEL_WIDTH
export const OPEN_MAX_HEIGHT = 640
/** The companion bubble hangs this far below the folded notch, and is at least this wide. */
export const BUBBLE_HEIGHT = 164
export const BUBBLE_WIDTH = 320
/** How long the shape takes to grow or fold (--notch-morph in notch.css); leaving content waits this long. */
export const MORPH_MS = 240

/** The one shape's size: the folded notch, or the panel as tall as its content. */
export function shapeSize(open: boolean, folded: { width: number; height: number }, panelHeight: number, bubble = false): { width: number; height: number } {
  if (!open && bubble) return { width: Math.max(folded.width, BUBBLE_WIDTH), height: folded.height + BUBBLE_HEIGHT }
  if (!open) return { width: folded.width, height: folded.height }
  return { width: OPEN_WIDTH, height: Math.min(OPEN_MAX_HEIGHT, Math.max(folded.height, panelHeight)) }
}

/**
 * The black body of the notch. Folded and open are the same element, so opening is the
 * notch growing into the panel (width, height and corners animate) rather than one thing
 * swapped for another. The flared top corners hang outside it; the clip keeps content
 * inside its rounded edge while it grows.
 */
export function NotchShape({ size, open, asks, bubble, dragging, offsetX = 0, onActivate, onClickOpen, onPointerDown, onPointerMove, onPointerUp, children }: {
  size: { width: number; height: number }; open: boolean; asks: boolean; bubble?: boolean; dragging?: boolean; offsetX?: number
  onActivate(e: MouseEvent<HTMLDivElement>): void
  /** A click while open (the double-click that returns a dragged notch to centre needs it). */
  onClickOpen?(e: MouseEvent<HTMLDivElement>): void
  onPointerDown?(e: PointerEvent<HTMLDivElement>): void
  onPointerMove?(e: PointerEvent<HTMLDivElement>): void
  onPointerUp?(e: PointerEvent<HTMLDivElement>): void
  children: ReactNode
}) {
  return (
    <div
      className="notch-shape"
      data-open={open || undefined}
      data-asks={asks || undefined}
      data-companion={bubble || undefined}
      data-notch-hit
      data-notch-hover
      data-dragging={dragging || undefined}
      style={{ width: size.width, height: size.height, marginLeft: offsetX }}
      onClick={open ? onClickOpen : onActivate}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div className="notch-shape-clip">{children}</div>
    </div>
  )
}

/** What the folded notch shows: her face in the left ear, the sessions' state in the right. */
export function Folded({ sessions, yuri, cue }: { sessions: NotchSession[]; yuri?: NotchHostYuri; cue?: boolean }) {
  const counts = stateCounts(sessions)
  const shown = DOT_ORDER.filter((k) => counts[k] > 0)
  return (
    <div className="notch-folded">
      <div className="notch-ear left"><EarAvatar yuri={yuri} cue={cue} /></div>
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

/**
 * The mini companion under the folded notch while she talks (main window not focused):
 * the avatar reacting, and one faded line of what is being said. It is part of the shape,
 * so it is interactive (a tap opens the panel) and never takes keyboard focus.
 */
export function CompanionBubble({ yuri, mood, line, top }: { yuri: NotchHostYuri; mood: MochiMood; line: string; top: number }) {
  return (
    <div className="notch-bubble" style={{ top }} aria-live="off">
      <yuri.Avatar size="stage" mood={mood} />
      <div className="notch-bubble-line" title={line}><span>{line}</span></div>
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
