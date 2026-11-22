/**
 * Settings → Teach Yuri a voice: what to read, and the small pure bits of the flow.
 * The daemon checks and embeds each recording (apps/daemon/src/voice-teach.ts).
 *
 * The prompts vary where and how you speak on purpose: recognition failed on 2026-11-22
 * because the stored voiceprints came from one kind of moment, and the owner's voice
 * from a little further away scored like a stranger's.
 */
import { arrayBufferToBase64, base64ToInt16 } from './audio'

export interface TeachPrompt {
  text: string
  /** Where or how to say it. */
  how: string
}

export const TEACH_PROMPTS: TeachPrompt[] = [
  { text: 'Hey Yuri, what is on my calendar today?', how: 'Sitting where you usually talk to her.' },
  { text: 'Can you remind me to call home after lunch?', how: 'Same spot, your normal voice.' },
  { text: 'Hey Yuri, what did we talk about yesterday?', how: 'Lean back, a little further from the Mac.' },
  { text: "I'm going to grab a coffee, I'll be right back.", how: 'Softer, like at the end of a long day.' },
  { text: 'Yuri, tell me something interesting about space.', how: 'Turned a little away from the screen.' },
  { text: 'Hey Yuri. Let me tell you how my day went so far.', how: 'However you like, in any language.' },
]

/** Seconds each prompt records for: the daemon needs 3 s of it to be speech. */
export const TEACH_RECORD_SECONDS = 5
/** Must match TEACH_MIN_SAMPLES in the daemon. */
export const TEACH_MIN_SAMPLES = 4

/** The capture worklet's base64 PCM16 chunks as one base64 clip. */
export function joinChunks(chunks: string[]): string {
  const parts = chunks.map(base64ToInt16)
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return arrayBufferToBase64(out.buffer)
}

export type VoiceTone = 'good' | 'fair' | 'weak' | 'none'

/** What Settings → Known voices says about one person's voice. Pure. */
export function voiceProfileStatus(p: {
  taught: number
  learned: number
  otherModels: number
  taughtAt: number | null
  agreement: number | null
}, formatDate: (ms: number) => string = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })): {
  source: string
  quality: string | null
  tone: VoiceTone
  /** Worth training (again)? */
  suggestTrain: boolean
} {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  let source: string
  if (p.taught > 0) {
    source = `Trained${p.taughtAt ? ` ${formatDate(p.taughtAt)}` : ''} · ${plural(p.taught, 'recording')}`
    if (p.learned > 0) source += ` + ${p.learned} from conversation`
  } else if (p.learned > 0) {
    source = `Not trained · ${plural(p.learned, 'voiceprint')} picked up from conversation`
  } else if (p.otherModels > 0) {
    source = "Only voiceprints from an old voice model, so she can't recognise them yet"
  } else {
    source = 'No voice yet: known by name only'
  }
  if (p.taught + p.learned === 0) return { source, quality: null, tone: 'none', suggestTrain: true }
  const a = p.agreement
  if (a == null) return { source, quality: null, tone: 'fair', suggestTrain: p.taught === 0 }
  const pct = `${Math.round(a * 100)}%`
  // ResNet34: the same person averages ~0.79 between clean clips; below ~0.55 a real clip of them can miss.
  if (a >= 0.7) return { source, quality: `Strong match · voiceprints agree ${pct}`, tone: 'good', suggestTrain: false }
  if (a >= 0.55) return { source, quality: `Fair match · voiceprints agree ${pct}`, tone: 'fair', suggestTrain: p.taught === 0 }
  return { source, quality: `Weak match · voiceprints agree ${pct}`, tone: 'weak', suggestTrain: true }
}

/** The line shown after saving. `before`/`after`: how the person's voiceprints agree (0–1). */
export function teachSummary(r: { name: string | null; saved: number; before: number | null; after: number | null }): string {
  const who = r.name ?? 'this voice'
  const head = `Saved ${r.saved} recordings for ${who}.`
  if (r.after == null) return head
  const pct = (x: number) => `${Math.round(x * 100)}%`
  return r.before == null
    ? `${head} Their voiceprints agree ${pct(r.after)}.`
    : `${head} Their voiceprints now agree ${pct(r.after)} (was ${pct(r.before)}).`
}
