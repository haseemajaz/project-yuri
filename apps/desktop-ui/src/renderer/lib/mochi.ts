/**
 * Mochi, Yuri's companion avatar: the pure half. The component
 * (components/shell/Mochi.tsx) owns the SVG, the frame loop and the pointer;
 * every decision about WHAT she shows — her mood, where her eyes go, when she
 * blinks — is made here so it can be unit-tested.
 *
 * Mochi is an alternative body for the same Yuri, not a second presence: she
 * takes the orb's place (Settings → Appearance), sits exactly where the orb
 * would (lib/orb.ts `target`), and her moods are a richer reading of the same
 * signals `orbState` reads.
 */

export type MochiMood =
  /** Voice is off. Eyes shut, slow deep breaths, a drift of z's. */
  | 'sleeping'
  /** The Live session is starting. A wobble and a spinner over her head. */
  | 'waking'
  /** Connected and quiet. Breathing, blinking, glancing about. */
  | 'idle'
  /** The user is talking. She leans in; sound rings on either side. */
  | 'listening'
  /** A tool or the thinker is running. A thinking cloud; head-tilt squish. */
  | 'thinking'
  /** Her own voice. The mouth follows the loudness of what she says. */
  | 'speaking'
  /** Something failed. Head tilt, a floating "?" and "!". */
  | 'confused'
  /** She was just poked. A hop, closed happy eyes, a blush. */
  | 'happy'

export const MOCHI_MOODS: readonly MochiMood[] = [
  'sleeping', 'waking', 'idle', 'listening', 'thinking', 'speaking', 'confused', 'happy',
]

export interface MochiInputs {
  display: 'disconnected' | 'connecting' | 'listening' | 'speaking' | 'watching'
  busy: number
  hasError: boolean
  /** The user's voice is reaching her right now (see `hearing`). */
  hearing: boolean
  /** A poke is still playing out. */
  poked: boolean
}

/** Her mood, in priority order.
 *
 *  A poke outranks everything because it is the user asking "are you there?"
 *  and the answer has to be immediate — it lasts ~1.4s, so it cannot hide an
 *  error for long. Then, as with the orb, an error beats her own speech beats
 *  work in flight. Mute is deliberately not a mood: like the orb she keeps
 *  doing what she was doing and is drained of colour instead. */
export function mochiMood(i: MochiInputs): MochiMood {
  if (i.poked) return 'happy'
  if (i.hasError) return 'confused'
  if (i.display === 'disconnected') return 'sleeping'
  if (i.display === 'connecting') return 'waking'
  if (i.display === 'speaking') return 'speaking'
  if (i.busy > 0) return 'thinking'
  return i.hearing ? 'listening' : 'idle'
}

/** Loudness above which the user counts as talking, and below which they have
 *  stopped. Two thresholds, not one: a single cut-off flickers listening/idle
 *  on every syllable, and a mood that flickers reads as a glitch. */
export const HEAR_ON = 0.14
export const HEAR_OFF = 0.05

export function hearing(was: boolean, amp: number): boolean {
  if (!Number.isFinite(amp)) return false
  return was ? amp > HEAR_OFF : amp > HEAR_ON
}

/** How long a poke's happy face lasts, in ms. */
export const POKE_MS = 1400

/** An avatar's drawing frame: the viewBox edge, her body's half-width in it,
 *  and where her body's centre sits as a fraction of the box. Each art set is
 *  drawn at its own scale and position; this is what lets both sit at the
 *  orb's size, centred on the orb's spot. */
export interface MochiFrame { viewBox: number; bodyHalf: number; cx: number; cy: number }
/** Classic Mochi: a 512 viewBox, the silhouette spanning x 32..480, y 70..440. */
export const CLASSIC_FRAME: MochiFrame = { viewBox: 512, bodyHalf: 224, cx: 0.5, cy: 0.5 }
/** Mochi Peach: a 300 viewBox, the body spanning roughly x 52..250, y 102..232. */
export const PEACH_FRAME: MochiFrame = { viewBox: 300, bodyHalf: 100, cx: 151 / 300, cy: 167 / 300 }
/** How much of the orb's radius her body fills. Under 1, because a solid body
 *  reads much heavier than a translucent particle cloud of the same size. */
export const MOCHI_FILL = 0.86

/** The SVG's edge length in px for an orb radius of `r`. The viewBox is centred
 *  on her body, so centring the box on the orb's target centres her. */
export function mochiSize(r: number, frame: MochiFrame = CLASSIC_FRAME): number {
  return Math.max(1, (frame.viewBox / frame.bodyHalf) * r * MOCHI_FILL)
}

/** How far her face may travel from rest, in viewBox units. Enough to read as
 *  looking, not so much that the face slides off the body. */
export const LOOK_MAX = { x: 22, y: 14 }

/** Where her face points for a pointer at (px, py), given her centre and
 *  radius in the same px space. Saturates smoothly with distance, so a pointer
 *  across the window looks at it fully and one on her body only a little. */
export function lookAt(
  cx: number, cy: number, r: number, px: number, py: number,
): { x: number; y: number } {
  const dx = px - cx, dy = py - cy
  const d = Math.hypot(dx, dy)
  if (!Number.isFinite(d) || d < 1e-6 || r <= 0) return { x: 0, y: 0 }
  const reach = Math.tanh(d / (r * 1.6))
  return { x: (dx / d) * reach * LOOK_MAX.x, y: (dy / d) * reach * LOOK_MAX.y }
}

/** Where her face points with nobody to look at: a slow glance about, on two
 *  incommensurable frequencies so it never visibly repeats (the same trick as
 *  the orb's `drift`). `t` is in 60Hz frame units. */
export function wander(t: number): { x: number; y: number } {
  const gx = Math.sin(t * 0.0061) * 0.7 + Math.sin(t * 0.0017) * 0.3
  const gy = Math.sin(t * 0.0049 + 1.3) * 0.6
  return { x: gx * LOOK_MAX.x * 0.55, y: gy * LOOK_MAX.y * 0.4 }
}

/** The gap before the next blink, in ms. People blink every 2-6s and not on a
 *  beat; a metronomic blink is the fastest way to look mechanical. `roll` is
 *  0..1 so tests can pin it. */
export function nextBlinkMs(roll: number): number {
  const r = Number.isFinite(roll) ? Math.max(0, Math.min(1, roll)) : 0.5
  return 2200 + r * 3800
}

/** Whether this blink is a double — about one in five. */
export function doubleBlink(roll: number): boolean {
  return roll < 0.2
}

/** Moods with eyes that can blink. Closed and happy eyes are already shut. */
export function canBlink(mood: MochiMood): boolean {
  return mood !== 'sleeping' && mood !== 'happy'
}

/** Moods where she follows the pointer. Asleep she cannot see it; thinking she
 *  is looking inward (up and away), and tracking the cursor would undo that. */
export function tracksPointer(mood: MochiMood): boolean {
  return mood !== 'sleeping' && mood !== 'thinking'
}

/** Mochi Peach's scenes — the art set from the mascot showcase, one per thing
 *  she can be doing. Several carry more meaning than her mood alone, so they
 *  also read what the app is actually doing (see `peachScene`). */
export type PeachScene =
  | 'focus'     // voice off: eyes closed, zen float, slow aura
  | 'waking'    // connecting: the hourglass turning
  | 'idle'      // connected and quiet
  | 'chat'      // the user is talking: a speech bubble, dots arriving
  | 'thinking'  // her own thinking: dots, then a cloud
  | 'search'    // a tool is running: the magnifier scans, her eyes follow
  | 'talking'   // she is speaking: an equaliser bubble
  | 'waiting'   // something needs the user: an approval, or an error
  | 'complete'  // a task just finished: a check badge pops
  | 'reminder'  // a routine's result is on screen: calendar and clock
  | 'joy'       // she was poked

export interface PeachSignals {
  /** Tool calls in flight. */
  tools: number
  /** Approvals waiting on the user. */
  approvals: number
  /** Routine result cards on screen. */
  reminders: number
  /** A tool run finished within the last `DONE_MS`. */
  justDone: boolean
}

/** How long the Complete scene holds after the last tool finishes, in ms. */
export const DONE_MS = 2500

/** Her scene, in priority order. A poke still answers first. Then anything
 *  that needs the user — an approval or an error — because those are the only
 *  states that cost them time by going unnoticed. Then her own speech, then
 *  work in flight (a running tool reads as searching, plain thought as the
 *  cloud), then the user talking. Complete and Reminder only show at rest, so
 *  they never cover something live. */
export function peachScene(mood: MochiMood, s: PeachSignals): PeachScene {
  if (mood === 'happy') return 'joy'
  if (s.approvals > 0 || mood === 'confused') return 'waiting'
  if (mood === 'sleeping') return 'focus'
  if (mood === 'waking') return 'waking'
  if (mood === 'speaking') return 'talking'
  if (mood === 'thinking') return s.tools > 0 ? 'search' : 'thinking'
  if (mood === 'listening') return 'chat'
  if (s.justDone) return 'complete'
  if (s.reminders > 0) return 'reminder'
  return 'idle'
}

