import { target, type Target } from './orb'
import { useConnectionStore, type DisplayState } from '../stores/connection'
import { useAudioStore } from '../stores/audio'
import { useToolsStore } from '../stores/tools'
import { usePermissionsStore } from '../stores/permissions'
import { useRoutinesStore } from '../stores/routines'

/**
 * What Yuri's on-screen body — the orb or Mochi (Settings → Appearance) — reads
 * each frame, and the one thing it writes back. Shared so the two bodies can
 * never disagree about what she is doing or where she is.
 *
 * Read with getState(), never subscribed: `analyserData` updates ~60 times a
 * second, and subscribing to it would re-render the whole stage at that rate.
 */
export interface PresenceFrame {
  display: DisplayState
  /** Tools in flight, plus one while the daemon itself is thinking. */
  busy: number
  /** Tools in flight alone. */
  tools: number
  /** Approvals waiting on the user (opencode's and Yuri's own). */
  approvals: number
  /** Routine result cards on screen. */
  reminders: number
  hasError: boolean
  muted: boolean
  /** Instantaneous loudness 0..1 of whatever she should react to. */
  level: number
}

export function readPresence(): PresenceFrame {
  const conn = useConnectionStore.getState()
  const audio = useAudioStore.getState()
  // The daemon's own "thinking" counts as work in flight, so she shows it
  // exactly as she does a running tool.
  const tools = useToolsStore.getState().logs.filter((l) => l.status === 'pending').length
  const busy = tools + (conn.daemonState === 'thinking' ? 1 : 0)

  let display: DisplayState
  if (conn.status === 'disconnected') display = 'disconnected'
  else if (conn.status === 'connecting') display = 'connecting'
  else if (conn.daemonState === 'speaking') display = 'speaking'
  else display = 'listening'

  // Live loudness off the analyser the socket already feeds. Muted means the
  // mic is not reaching Yuri, so she must not react to it — but her OWN voice
  // still should, which is what the speaking check preserves.
  const raw = audio.analyserData
  let level = 0
  if (raw.length > 0 && (!audio.micMuted || display === 'speaking')) {
    let peak = 0
    for (let i = 0; i < raw.length; i++) if (raw[i] > peak) peak = raw[i]
    level = Math.min(1, peak / 190)
  }

  return {
    display, busy, tools, level,
    hasError: !!conn.error,
    muted: audio.micMuted,
    approvals: Object.keys(usePermissionsStore.getState().requests).length,
    reminders: useRoutinesStore.getState().cards?.length ?? 0,
  }
}

/** Publish her position as CSS variables on the stage, so the naming block and
 *  the mute ring can be placed from it. Both used to hard-code the same
 *  proportion and drifted apart the moment target() started clamping for the
 *  dock; this is the one link that cannot go stale.
 *
 *  `pos` is her LIVE position (the mute ring has to sit on her while she is
 *  still gliding). The HOME position is only refreshed while she is home —
 *  those blocks fade out when she is engaged, and following her to the corner
 *  would drag them along as they went. */
export function publishPresence(
  st: CSSStyleDeclaration | undefined, pos: Target, w: number, h: number, engaged: boolean,
): void {
  if (!st) return
  st.setProperty('--orb-live-x', `${Math.round(pos.x)}px`)
  st.setProperty('--orb-live-y', `${Math.round(pos.y)}px`)
  st.setProperty('--orb-live-r', `${Math.round(pos.r)}px`)
  if (!engaged) {
    const hm = target(w, h, false, true)
    st.setProperty('--orb-x', `${Math.round(hm.x)}px`)
    st.setProperty('--orb-y', `${Math.round(hm.y)}px`)
    st.setProperty('--orb-r', `${Math.round(hm.r)}px`)
    st.setProperty('--orb-bottom', `${Math.round(hm.y + hm.r)}px`)
  }
}

/** Read her live position and radius published by publishPresence on the stage element. */
export function readOrbLive(el: HTMLElement | null): { x: number; y: number; r: number } | null {
  if (!el) return null
  const style = window.getComputedStyle(el)
  const xStr = style.getPropertyValue('--orb-live-x').trim()
  const yStr = style.getPropertyValue('--orb-live-y').trim()
  const rStr = style.getPropertyValue('--orb-live-r').trim()
  if (!xStr || !yStr || !rStr) return null
  const x = parseFloat(xStr)
  const y = parseFloat(yStr)
  const r = parseFloat(rStr)
  if (Number.isNaN(x) || Number.isNaN(y) || Number.isNaN(r)) return null
  return { x, y, r }
}
