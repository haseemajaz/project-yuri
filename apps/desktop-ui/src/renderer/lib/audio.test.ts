import { describe, it, expect } from 'vitest'
import { UtteranceSegmenter, isHeadphoneLabel, arrayBufferToBase64, CAPTURE_CHUNK_SAMPLES } from './audio'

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
})
