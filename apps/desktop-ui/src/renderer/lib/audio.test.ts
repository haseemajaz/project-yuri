import { describe, it, expect } from 'vitest'
import { PlaybackQueue, UtteranceSegmenter, isHeadphoneLabel, arrayBufferToBase64, CAPTURE_CHUNK_SAMPLES } from './audio'

/** One capture chunk at a constant amplitude, base64 PCM16 as the worklet path emits it. */
function frame(amplitude: number): string {
  const pcm = new Int16Array(CAPTURE_CHUNK_SAMPLES).fill(Math.round(amplitude * 32767))
  return arrayBufferToBase64(pcm.buffer)
}

const LOUD = 0.2
const QUIET = 0

describe('isHeadphoneLabel', () => {
  it('recognises worn devices', () => {
    expect(isHeadphoneLabel("Ankur's AirPods Pro")).toBe(true)
    expect(isHeadphoneLabel('External Headphones')).toBe(true)
    expect(isHeadphoneLabel('Galaxy Buds2')).toBe(true)
  })

  it('treats speakers and unknowns as not headphones', () => {
    expect(isHeadphoneLabel('MacBook Pro Speakers')).toBe(false)
    expect(isHeadphoneLabel('Headphone-jack Speaker')).toBe(false)
    expect(isHeadphoneLabel('')).toBe(false)
  })
})

describe('UtteranceSegmenter', () => {
  it('emits one utterance after speech and the silence hangover', () => {
    const out: string[] = []
    const seg = new UtteranceSegmenter((u) => out.push(u))
    for (let i = 0; i < 20; i++) seg.push(frame(LOUD)) // ~640 ms of speech
    expect(out).toHaveLength(0)
    for (let i = 0; i < 25; i++) seg.push(frame(QUIET)) // > 600 ms hangover
    expect(out).toHaveLength(1)
  })

  it('signals barge-in once, only after sustained speech', () => {
    let starts = 0
    const seg = new UtteranceSegmenter(() => {})
    seg.onSpeechStart = () => starts++
    seg.push(frame(LOUD)) // a single loud frame — a click, not speech
    expect(starts).toBe(0)
    for (let i = 0; i < 10; i++) seg.push(frame(LOUD))
    expect(starts).toBe(1)
    for (let i = 0; i < 10; i++) seg.push(frame(LOUD))
    expect(starts).toBe(1)
  })

  it('ignores a blip too short to be an utterance', () => {
    const out: string[] = []
    const seg = new UtteranceSegmenter((u) => out.push(u))
    for (let i = 0; i < 3; i++) seg.push(frame(LOUD)) // ~96 ms
    for (let i = 0; i < 25; i++) seg.push(frame(QUIET))
    expect(out).toHaveLength(0)
  })

  // A live mic has been quiet before a click, so the pre-roll is full. The clip is
  // then ~0.5 s of pre-roll + one loud frame — mostly silence — and Gemini's ASR
  // turns such clips into a stock hallucination ("I'm going to go to the store.").
  it('ignores a click or keystroke after silence (full pre-roll)', () => {
    const out: string[] = []
    const seg = new UtteranceSegmenter((u) => out.push(u))
    for (let i = 0; i < 40; i++) seg.push(frame(QUIET)) // room tone fills the pre-roll
    seg.push(frame(LOUD)) // one keystroke
    for (let i = 0; i < 25; i++) seg.push(frame(QUIET))
    expect(out).toHaveLength(0)
  })

  it('still emits a short real utterance after silence', () => {
    const out: string[] = []
    const seg = new UtteranceSegmenter((u) => out.push(u))
    for (let i = 0; i < 40; i++) seg.push(frame(QUIET))
    for (let i = 0; i < 12; i++) seg.push(frame(LOUD)) // ~380 ms — "No." / "Yes."
    for (let i = 0; i < 25; i++) seg.push(frame(QUIET))
    expect(out).toHaveLength(1)
  })

  // 2026-11-21: her announcements through speakers were identified as two new people.
  describe('herVoice', () => {
    const run = (hers: (i: number) => boolean) => {
      const out: boolean[] = []
      const seg = new UtteranceSegmenter((_u, meta) => out.push(meta.herVoice))
      let i = 0
      for (let k = 0; k < 40; k++) seg.push(frame(QUIET), hers(i++))
      for (let k = 0; k < 20; k++) seg.push(frame(LOUD), hers(i++))
      for (let k = 0; k < 25; k++) seg.push(frame(QUIET), hers(i++))
      return out
    }

    it('is false for a clip captured while she was silent', () => {
      expect(run(() => false)).toEqual([false])
    })

    it('is true when any frame of the clip was captured while she spoke', () => {
      expect(run((i) => i === 50)).toEqual([true])
    })

    it('counts the pre-roll: her last words just before the clip started', () => {
      expect(run((i) => i === 39)).toEqual([true])
    })

    it('does not carry over from playback that ended before the pre-roll', () => {
      expect(run((i) => i < 10)).toEqual([false])
    })

    it('starts clean after reset', () => {
      const out: boolean[] = []
      const seg = new UtteranceSegmenter((_u, meta) => out.push(meta.herVoice))
      for (let k = 0; k < 5; k++) seg.push(frame(LOUD), true)
      seg.reset()
      for (let k = 0; k < 20; k++) seg.push(frame(LOUD))
      for (let k = 0; k < 25; k++) seg.push(frame(QUIET))
      expect(out).toEqual([false])
    })
  })
})

describe('PlaybackQueue.close', () => {
  /** Just enough of an AudioContext to init a queue and see what close() does. */
  function fakeCtx() {
    const node = () => ({ connect: () => {}, disconnect: () => {}, fftSize: 0, gain: { value: 0 } })
    return {
      currentTime: 0,
      state: 'running' as string,
      closed: 0,
      createAnalyser: node,
      createGain: node,
      destination: {},
      close() { this.closed++; this.state = 'closed'; return Promise.resolve() },
    }
  }

  it('closes its AudioContext, so each Connect/Disconnect does not leak one', () => {
    const ctx = fakeCtx()
    const q = new PlaybackQueue()
    q.init(ctx as unknown as AudioContext)
    q.close()
    expect(ctx.closed).toBe(1)
    expect(q.isPlaying).toBe(false)
    expect(q.analyser).toBeNull()
  })

  it('is safe to call twice, or before init', () => {
    const ctx = fakeCtx()
    const q = new PlaybackQueue()
    q.close()
    q.init(ctx as unknown as AudioContext)
    q.close()
    q.close()
    expect(ctx.closed).toBe(1)
  })
})
