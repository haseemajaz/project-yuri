import { describe, expect, it } from 'vitest'
import {
  BUBBLE_LINGER_MS, classifyPress, companionMood, companionView, convoReducer, DOZE_MS, HOLD_MS, INITIAL_CONVO,
  addressedSpeech, agentSignal, bubbleLine, finishedIds, holdFires, lingerRemaining, mainFocusedFor, suppressClickAfter,
  type ConvoEvent, type ConvoState,
} from './companion-state'
import type { NotchSession } from '@yuri/agent-watch'

const base = { voiceOn: true, mainFocused: false, convo: 'idle' as const, quietSince: null as number | null, now: 10_000, notchOpen: false }
const run = (s: ConvoState, ...es: ConvoEvent[]) => es.reduce(convoReducer, s)

describe('companionView', () => {
  it('shows only the cue while voice is on and quiet', () => {
    expect(companionView(base)).toBe('cue')
  })
  it('shows nothing when voice is off (Review Focus 3: voice off mid-bubble folds it, cue gone)', () => {
    expect(companionView({ ...base, voiceOn: false })).toBe('none')
    expect(companionView({ ...base, voiceOn: false, convo: 'speaking' })).toBe('none')
    expect(companionView({ ...base, voiceOn: false, quietSince: 9_000 })).toBe('none')
  })
  it('shows the bubble while a conversation is going, whichever side', () => {
    for (const convo of ['user', 'thinking', 'speaking'] as const) expect(companionView({ ...base, convo })).toBe('bubble')
  })
  it('never shows a cue or bubble while the main window is focused, even mid-conversation (Review Focus 1)', () => {
    expect(companionView({ ...base, mainFocused: true })).toBe('none')
    expect(companionView({ ...base, mainFocused: true, convo: 'speaking' })).toBe('none')
    expect(companionView({ ...base, mainFocused: true, quietSince: 9_500 })).toBe('none')
  })
  it('folds a bubble when focus returns mid-bubble (same inputs, focus flipped)', () => {
    const during = { ...base, convo: 'speaking' as const }
    expect(companionView(during)).toBe('bubble')
    expect(companionView({ ...during, mainFocused: true })).toBe('none')
  })
  it('lingers 4 s after quiet, then drops back to the cue', () => {
    expect(BUBBLE_LINGER_MS).toBe(4000)
    expect(companionView({ ...base, quietSince: 10_000 - 3_999 })).toBe('bubble')
    expect(companionView({ ...base, quietSince: 10_000 - 4_000 })).toBe('cue')
  })
  it('is never shown while the open panel is up', () => {
    expect(companionView({ ...base, notchOpen: true, convo: 'speaking' })).toBe('none')
    expect(companionView({ ...base, notchOpen: true })).toBe('none')
  })
  it('reports the linger time left, for the caller to time a re-check', () => {
    expect(lingerRemaining(null, 10_000)).toBe(0)
    expect(lingerRemaining(9_000, 10_000)).toBe(3_000)
    expect(lingerRemaining(1_000, 10_000)).toBe(0)
  })
})

describe('convoReducer', () => {
  it('starts idle with no quiet time', () => {
    expect(INITIAL_CONVO).toEqual({ convo: 'idle', quietSince: null })
  })
  it('tracks user speech, thinking and speaking', () => {
    expect(run(INITIAL_CONVO, { type: 'user', now: 1 })).toEqual({ convo: 'user', quietSince: null })
    expect(run(INITIAL_CONVO, { type: 'daemon', state: 'thinking', now: 1 }).convo).toBe('thinking')
    expect(run(INITIAL_CONVO, { type: 'daemon', state: 'speaking', now: 1 }).convo).toBe('speaking')
  })
  it('starts the linger clock when she goes quiet', () => {
    const s = run(INITIAL_CONVO, { type: 'daemon', state: 'speaking', now: 1 }, { type: 'daemon', state: 'listening', now: 5 })
    expect(s).toEqual({ convo: 'idle', quietSince: 5 })
    expect(run(INITIAL_CONVO, { type: 'user', now: 1 }, { type: 'daemon', state: 'idle', now: 9 })).toEqual({ convo: 'idle', quietSince: 9 })
  })
  it('does not restart the linger clock on repeated quiet signals', () => {
    const s = run(INITIAL_CONVO, { type: 'user', now: 1 }, { type: 'daemon', state: 'listening', now: 5 }, { type: 'daemon', state: 'listening', now: 8 })
    expect(s.quietSince).toBe(5)
  })
  it('speak / quiet / speak keeps the bubble open with no gap (Review Focus 4)', () => {
    let s = run(INITIAL_CONVO, { type: 'user', now: 0 })
    const views: string[] = []
    const step = (e: ConvoEvent, now: number) => {
      s = convoReducer(s, e)
      views.push(companionView({ ...base, convo: s.convo, quietSince: s.quietSince, now }))
    }
    step({ type: 'daemon', state: 'listening', now: 1_000 }, 1_000) // quiet
    step({ type: 'user', now: 3_000 }, 3_000) // speaks again inside the linger
    expect(s.quietSince).toBeNull() // the clock reset
    step({ type: 'daemon', state: 'listening', now: 5_000 }, 5_000) // quiet again
    expect(companionView({ ...base, convo: s.convo, quietSince: s.quietSince, now: 8_999 })).toBe('bubble')
    expect(companionView({ ...base, convo: s.convo, quietSince: s.quietSince, now: 9_000 })).toBe('cue')
    expect(views.every((v) => v === 'bubble')).toBe(true)
  })
  it('voice off clears everything (bubble folds, no lingering)', () => {
    const s = run(INITIAL_CONVO, { type: 'daemon', state: 'speaking', now: 1 }, { type: 'voice', on: false, now: 2 })
    expect(s).toEqual({ convo: 'idle', quietSince: null })
    expect(companionView({ ...base, voiceOn: false, convo: s.convo, quietSince: s.quietSince })).toBe('none')
  })
  it('voice coming on starts clean', () => {
    const s = run(INITIAL_CONVO, { type: 'daemon', state: 'speaking', now: 1 }, { type: 'voice', on: true, now: 3 })
    expect(s).toEqual({ convo: 'idle', quietSince: null })
  })
})

describe('classifyPress (Review Focus 5)', () => {
  it('is a tap for a short, still press', () => {
    expect(classifyPress(0, 100)).toBe('tap')
    expect(classifyPress(3.9, 449)).toBe('tap')
  })
  it('is a hold from 450 ms with under 4 px of movement', () => {
    expect(HOLD_MS).toBe(450)
    expect(classifyPress(0, 450)).toBe('hold')
    expect(classifyPress(3, 2000)).toBe('hold')
  })
  it('is a drag at 4 px or more, however long, and beats hold', () => {
    expect(classifyPress(4, 10)).toBe('drag')
    expect(classifyPress(4, 450)).toBe('drag')
    expect(classifyPress(50, 5000)).toBe('drag')
  })
  it('treats a non-finite movement as a drag rather than firing a talk', () => {
    expect(classifyPress(Number.NaN, 1000)).toBe('drag')
  })
})

describe('companionMood', () => {
  const m = { voice: 'listening' as const, convo: 'idle' as const, agent: 'none' as const, idleMs: 0, poke: false }
  it('maps onto the existing avatar moods', () => {
    expect(companionMood(m)).toBe('idle')
    expect(companionMood({ ...m, convo: 'user' })).toBe('listening')
    expect(companionMood({ ...m, convo: 'thinking' })).toBe('thinking')
    expect(companionMood({ ...m, convo: 'speaking' })).toBe('speaking')
    expect(companionMood({ ...m, voice: 'connecting' })).toBe('waking')
  })
  it('reacts to agents', () => {
    expect(companionMood({ ...m, agent: 'done' })).toBe('happy')
    expect(companionMood({ ...m, agent: 'attention' })).toBe('listening')
    expect(companionMood({ ...m, agent: 'working' })).toBe('thinking')
  })
  it('lets her own voice and a poke outrank agent reactions', () => {
    expect(companionMood({ ...m, convo: 'speaking', agent: 'working' })).toBe('speaking')
    expect(companionMood({ ...m, convo: 'speaking', poke: true })).toBe('happy')
  })
  it('dozes after 3 minutes of nothing, but not while anything is happening', () => {
    expect(DOZE_MS).toBe(180_000)
    expect(companionMood({ ...m, idleMs: DOZE_MS })).toBe('sleeping')
    expect(companionMood({ ...m, voice: 'disconnected', idleMs: DOZE_MS })).toBe('sleeping')
    expect(companionMood({ ...m, idleMs: DOZE_MS - 1 })).toBe('idle')
    expect(companionMood({ ...m, idleMs: DOZE_MS, agent: 'working' })).toBe('thinking')
    expect(companionMood({ ...m, idleMs: DOZE_MS, poke: true })).toBe('happy')
  })
  it('is awake and idle with voice off before the doze', () => {
    expect(companionMood({ ...m, voice: 'disconnected' })).toBe('idle')
  })
})

describe('mainFocusedFor (unknown suppresses)', () => {
  it('treats an unknown focus as focused so nothing flashes at launch or after a reload', () => {
    expect(mainFocusedFor(null)).toBe(true)
    expect(mainFocusedFor(true)).toBe(true)
    expect(mainFocusedFor(false)).toBe(false)
    expect(companionView({ ...base, mainFocused: mainFocusedFor(null) })).toBe('none')
  })
})

describe('addressedSpeech (overheard speech never opens the bubble)', () => {
  const p = { userTranscript: '', engagement: 'passive' as const }
  it('ignores growth while passive', () => {
    expect(addressedSpeech(p, { userTranscript: 'hello there', engagement: 'passive' })).toBe(false)
  })
  it('counts growth while engaged', () => {
    expect(addressedSpeech({ ...p, engagement: 'engaged' }, { userTranscript: 'hi', engagement: 'engaged' })).toBe(true)
  })
  it('counts the moment a live transcript becomes addressed (engagement can arrive after the words)', () => {
    expect(addressedSpeech({ userTranscript: 'hey yuri', engagement: 'passive' }, { userTranscript: 'hey yuri', engagement: 'engaged' })).toBe(true)
  })
  it('does not count an unchanged transcript or a cleared one', () => {
    const e = { engagement: 'engaged' as const }
    expect(addressedSpeech({ userTranscript: 'a', ...e }, { userTranscript: 'a', ...e })).toBe(false)
    expect(addressedSpeech({ userTranscript: 'a', ...e }, { userTranscript: '', ...e })).toBe(false)
  })
})

describe('hold / tap / drag wiring', () => {
  it('fires hold-to-talk once, only for a still press', () => {
    expect(holdFires(0, false)).toBe(true)
    expect(holdFires(3.9, false)).toBe(true)
    expect(holdFires(4, false)).toBe(false)
    expect(holdFires(0, true)).toBe(false)
  })
  it('a press that ever moved as a drag never becomes a hold, even if it came back within 4 px', () => {
    expect(holdFires(0, false, true)).toBe(false)
    expect(holdFires(2, false, true)).toBe(false)
  })
  it('a completed hold or drag must not also click (a tap does)', () => {
    expect(suppressClickAfter('hold')).toBe(true)
    expect(suppressClickAfter('drag')).toBe(true)
    expect(suppressClickAfter('tap')).toBe(false)
  })
})

describe('agent signals', () => {
  const sess = (o: Partial<NotchSession>): NotchSession => ({
    id: 'a', agent: 'claude', source: 'user', name: 'x', state: 'idle', pending: [], startedAt: 0, updatedAt: 0, ...o,
  })
  const req = { id: 'r', kind: 'approval', title: 't', choices: [] } as never
  it('attention beats working beats none', () => {
    expect(agentSignal([])).toBe('none')
    expect(agentSignal([sess({ state: 'working' })])).toBe('working')
    expect(agentSignal([sess({ state: 'working' }), sess({ id: 'b', pending: [req] })])).toBe('attention')
  })
  it('finds sessions that just finished', () => {
    expect(finishedIds([sess({ state: 'working' })], [sess({ state: 'done' })])).toEqual(['a'])
    expect(finishedIds([sess({ state: 'done' })], [sess({ state: 'done' })])).toEqual([])
    expect(finishedIds([], [sess({ state: 'done' })])).toEqual([])
  })
})

describe('bubbleLine', () => {
  it('shows what she is saying while she speaks, else what the user said', () => {
    expect(bubbleLine('speaking', 'play music', 'Sure, playing it')).toBe('Sure, playing it')
    expect(bubbleLine('user', 'play music', '')).toBe('play music')
    expect(bubbleLine('idle', 'old', 'last words')).toBe('last words')
  })
  it('keeps the tail of a long line, on a word boundary, with an ellipsis', () => {
    const long = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen'
    const out = bubbleLine('speaking', '', long, 40)
    expect(out.startsWith('…')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(41)
    expect(out.endsWith('sixteen')).toBe(true)
  })
  it('is empty when nothing was said', () => {
    expect(bubbleLine('thinking', '', '')).toBe('')
  })
})

