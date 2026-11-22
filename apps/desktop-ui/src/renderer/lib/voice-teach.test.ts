import { describe, expect, it } from 'vitest'
import { arrayBufferToBase64, base64ToInt16 } from './audio'
import { joinChunks, teachSummary, TEACH_MIN_SAMPLES, TEACH_PROMPTS } from './voice-teach'

describe('joinChunks', () => {
  it('concatenates PCM16 chunks in order', () => {
    const a = arrayBufferToBase64(new Int16Array([1, 2]).buffer)
    const b = arrayBufferToBase64(new Int16Array([3]).buffer)
    expect(Array.from(base64ToInt16(joinChunks([a, b])))).toEqual([1, 2, 3])
    expect(base64ToInt16(joinChunks([])).length).toBe(0)
  })
})

describe('teachSummary', () => {
  it('says what was saved and how the voiceprints agree', () => {
    expect(teachSummary({ name: 'Ankur', saved: 6, before: 0.55, after: 0.74 }))
      .toBe('Saved 6 recordings for Ankur. Their voiceprints now agree 74% (was 55%).')
    expect(teachSummary({ name: 'Ritu', saved: 4, before: null, after: 0.8 }))
      .toBe('Saved 4 recordings for Ritu. Their voiceprints agree 80%.')
    expect(teachSummary({ name: null, saved: 4, before: null, after: null })).toBe('Saved 4 recordings for this voice.')
  })
})

it('offers more prompts than the minimum, so one bad take can be skipped', () => {
  expect(TEACH_PROMPTS.length).toBeGreaterThan(TEACH_MIN_SAMPLES)
})
