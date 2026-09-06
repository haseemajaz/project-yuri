import type { DisplayState } from '../stores/connection'

/**
 * The presentational helpers that turn Yuri's live state into copy. Kept pure
 * and out of the components so the wording is decided in one place — and so the
 * two windows (dashboard and tray) can never describe the same session
 * differently.
 */

/**
 * A calm, coarse caption for the voice pill. The orb's own volume animation
 * carries the moment-to-moment activity, so listening/hearing/speaking are
 * deliberately collapsed into one steady label instead of churning the words
 * several times a second.
 */
export function orbCaption(display: DisplayState, muted: boolean): string {
  if (display === 'disconnected') return 'Offline'
  if (display === 'connecting') return 'Connecting…'
  // Muted outranks everything below it: while it is on, "Listening" would be a
  // lie, and it is the one state the user must be able to spot instantly.
  if (muted) return 'Muted'
  if (display === 'watching') return 'Watching'
  return 'Listening'
}

/** The pill's data-voice, which is what colours its dot. */
export function pillTone(display: DisplayState, muted: boolean):
  'idle' | 'connecting' | 'muted' | 'speaking' | 'watching' | 'live' {
  if (display === 'disconnected') return 'idle'
  if (display === 'connecting') return 'connecting'
  if (muted) return 'muted'
  if (display === 'speaking') return 'speaking'
  if (display === 'watching') return 'watching'
  return 'live'
}

function plural(n: number, one: string, many = one + 's'): string {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * The one line under Yuri's name at home. It reads as a sentence about now, not
 * as a dashboard — home is where she tells you what is true, and anything
 * needing a decision arrives in the dock.
 *
 * Priority matches orbState(): a problem that costs the user time, then mute
 * (because nothing else is true while she cannot hear), then her own speech,
 * then work in flight, then quiet.
 */
export function presenceLine(opts: {
  display: DisplayState
  muted: boolean
  busyTools: number
  error: string | null
  screenSharing: boolean
  memories: number
  wakeWordArmed: boolean
}): string {
  const { display, muted, busyTools, error, screenSharing, memories, wakeWordArmed } = opts

  if (error) return 'something went wrong — check the activity log'
  if (display === 'disconnected') {
    return wakeWordArmed
      ? 'asleep — say "hey yuri" and I\'ll wake up'
      : 'asleep — tap connect and I\'m with you'
  }
  if (display === 'connecting') return 'waking up…'
  if (muted) return 'muted — I can\'t hear you until you unmute'
  if (display === 'speaking') return 'telling you what just happened'
  if (busyTools > 0) {
    return busyTools === 1 ? 'working on something for you' : `${plural(busyTools, 'thing')} in flight`
  }

  const eyes = screenSharing ? 'watching your screen' : null
  const known = memories > 0 ? `${plural(memories, 'thing')} remembered` : null
  const parts = [eyes, known].filter(Boolean)
  if (parts.length > 0) return `${parts.join(' · ')} · nothing needs you`
  return 'listening — say the word and I\'ll start something'
}

/**
 * The tray's one-line state, with its colour.
 *
 * The tray has room for exactly one label, so it has to carry the same priority
 * the orb does rather than only reporting the connection: a Yuri who is
 * thinking, muted, or broken looks identical to an idle one otherwise. Kept
 * here beside orbCaption so the two windows can never describe the same session
 * differently.
 */
export function trayLabel(opts: {
  display: DisplayState
  muted: boolean
  busyTools: number
  error: string | null
}): { text: string; tone: 'bad' | 'acc' | undefined } {
  const { display, muted, busyTools, error } = opts
  if (error) return { text: 'Problem', tone: 'bad' }
  if (display === 'disconnected') return { text: 'Asleep', tone: undefined }
  if (display === 'connecting') return { text: 'Waking', tone: 'acc' }
  if (muted) return { text: 'Muted', tone: 'bad' }
  if (display === 'speaking') return { text: 'Speaking', tone: 'acc' }
  if (busyTools > 0) return { text: 'Working', tone: 'acc' }
  return { text: 'Listening', tone: undefined }
}
