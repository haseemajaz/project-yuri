import { isDrag, type NotchSession } from '@yuri/agent-watch'
import type { MochiMood } from '../lib/mochi'
import type { VoiceState } from './host'

// The companion's decisions, pure: whether the folded notch shows a cue or a bubble, which
// existing avatar mood she wears, and what a press on the folded notch means. The component
// layer (Task 2) only draws what these say.

/** How long the bubble stays after the conversation goes quiet. */
export const BUBBLE_LINGER_MS = 4000
/** Nothing from voice, agents or the user for this long and she dozes. */
export const DOZE_MS = 3 * 60 * 1000
/** A press this long, without moving, is "hold to talk". */
export const HOLD_MS = 450

export type Convo = 'idle' | 'user' | 'thinking' | 'speaking'
export type CompanionViewKind = 'none' | 'cue' | 'bubble'

export interface CompanionViewInputs {
  voiceOn: boolean
  mainFocused: boolean
  convo: Convo
  /** When the conversation last went quiet (ms epoch), or null while it is going / never started. */
  quietSince: number | null
  now: number
  notchOpen: boolean
}

/** Time left on the linger (0 when over or not lingering): the caller re-checks after it. */
export function lingerRemaining(quietSince: number | null, now: number): number {
  return quietSince === null ? 0 : Math.max(0, quietSince + BUBBLE_LINGER_MS - now)
}

/**
 * What the folded notch shows. Never anything while the main window is focused (she is
 * already in front of the user), the panel is open, or voice is off.
 */
export function companionView(i: CompanionViewInputs): CompanionViewKind {
  if (!i.voiceOn || i.mainFocused || i.notchOpen) return 'none'
  if (i.convo !== 'idle' || lingerRemaining(i.quietSince, i.now) > 0) return 'bubble'
  return 'cue'
}

// ── conversation tracker ──────────────────────────────────

export interface ConvoState { convo: Convo; quietSince: number | null }
export const INITIAL_CONVO: ConvoState = { convo: 'idle', quietSince: null }

export type ConvoEvent =
  /** The user's speech (a transcription delta or an utterance) reached us. */
  | { type: 'user'; now: number }
  /** The daemon's turn state, as the connection store holds it. */
  | { type: 'daemon'; state: 'idle' | 'listening' | 'thinking' | 'speaking'; now: number }
  | { type: 'voice'; on: boolean; now: number }

/**
 * Speech marks the conversation as going (and stops the linger clock, so speak / quiet /
 * speak never lets the bubble drop in between). A listening/idle daemon state is "quiet":
 * the linger clock starts once, on the transition, not on every repeat. Turning voice on or off
 * always starts clean (companionView also hides everything while voice is off).
 */
export function convoReducer(s: ConvoState, e: ConvoEvent): ConvoState {
  switch (e.type) {
    case 'voice':
      return INITIAL_CONVO
    case 'user':
      return { convo: 'user', quietSince: null }
    case 'daemon':
      if (e.state === 'thinking') return { convo: 'thinking', quietSince: null }
      if (e.state === 'speaking') return { convo: 'speaking', quietSince: null }
      return s.convo === 'idle' ? s : { convo: 'idle', quietSince: e.now }
  }
}

// ── gestures ──────────────────────────────────────────────

/**
 * What a press on the folded notch is. Movement of 4 px or more is a drag and always wins
 * (however long it lasted); otherwise HOLD_MS or more is hold-to-talk, else a tap.
 * `dxy` is the straight-line distance moved since the press.
 */
export function classifyPress(dxy: number, ms: number): 'drag' | 'hold' | 'tap' {
  if (!Number.isFinite(dxy) || isDrag(dxy, 0)) return 'drag'
  return ms >= HOLD_MS ? 'hold' : 'tap'
}

// ── mood ──────────────────────────────────────────────────

export type AgentSignal = 'none' | 'working' | 'attention' | 'done'

export interface CompanionMoodInputs {
  voice: VoiceState
  convo: Convo
  /** What the user's agents are doing, strongest signal: done (just finished) > attention (a request waits) > working. */
  agent: AgentSignal
  /** ms since anything happened (voice, agents, the user). */
  idleMs: number
  /** A poke is still playing out. */
  poke: boolean
}

/**
 * Her mood, on the avatar's existing set (lib/mochi.ts MochiMood; the orb reads the same
 * names through the same Avatar). Priority: poke, a finished agent (happy), her own voice,
 * thinking, the user talking, an agent waiting on the user (she perks up: 'listening'),
 * agents working (focus pose: 'thinking'), connecting, doze, idle.
 */
export function companionMood(i: CompanionMoodInputs): MochiMood {
  if (i.poke || i.agent === 'done') return 'happy'
  if (i.convo === 'speaking') return 'speaking'
  if (i.convo === 'thinking') return 'thinking'
  if (i.convo === 'user') return 'listening'
  if (i.agent === 'attention') return 'listening'
  if (i.agent === 'working') return 'thinking'
  if (i.voice === 'connecting') return 'waking'
  return i.idleMs >= DOZE_MS ? 'sleeping' : 'idle'
}

// ── focus, addressed speech, gestures, agents, bubble line ─

/** Whether the main window counts as focused: unknown (not yet heard from main) suppresses, so nothing flashes at launch or after a reload. */
export function mainFocusedFor(known: boolean | null): boolean {
  return known ?? true
}

/**
 * Whether the user's transcript just became (or grew as) speech addressed to Yuri. Overheard
 * speech (engagement 'passive') never opens the bubble; thinking/speaking from the daemon
 * still does, since those only happen for an addressed turn.
 */
export function addressedSpeech(
  prev: { userTranscript: string; engagement: 'engaged' | 'passive' },
  next: { userTranscript: string; engagement: 'engaged' | 'passive' },
): boolean {
  if (next.engagement !== 'engaged' || !next.userTranscript) return false
  return next.userTranscript !== prev.userTranscript || prev.engagement !== 'engaged'
}

/** Whether the hold timer should fire talk now: a press that never moved as a drag and has not already fired. */
export function holdFires(dxy: number, alreadyHeld: boolean, moved = false): boolean {
  return !alreadyHeld && !moved && classifyPress(dxy, HOLD_MS) === 'hold'
}

/** The click the browser sends after pointerup must not open the panel after a hold or a drag. */
export function suppressClickAfter(kind: 'drag' | 'hold' | 'tap'): boolean {
  return kind !== 'tap'
}

/** What the user's agents are doing, strongest first: a request waiting on them, then work in flight. */
export function agentSignal(sessions: NotchSession[]): Exclude<AgentSignal, 'done'> {
  if (sessions.some((s) => s.pending.length > 0)) return 'attention'
  return sessions.some((s) => s.state === 'working') ? 'working' : 'none'
}

/** Ids of sessions that moved to 'done' since `prev` (a brand-new row is not a finish). */
export function finishedIds(prev: NotchSession[], next: NotchSession[]): string[] {
  const was = new Map(prev.map((s) => [s.id, s.state]))
  return next.filter((s) => s.state === 'done' && was.has(s.id) && was.get(s.id) !== 'done').map((s) => s.id)
}

/**
 * The one line under the avatar: what she is saying while she speaks, otherwise what the
 * user said (and, while lingering after, her last words). Long text keeps its tail.
 */
export function bubbleLine(convo: Convo, user: string, yuri: string, max = 80): string {
  const u = user.trim()
  const y = yuri.trim()
  const text = convo === 'user' || convo === 'thinking' ? (u || y) : (y || u)
  if (text.length <= max) return text
  const tail = text.slice(text.length - max)
  const cut = tail.indexOf(' ')
  return `…${cut >= 0 && cut < tail.length - 1 ? tail.slice(cut + 1) : tail}`
}

