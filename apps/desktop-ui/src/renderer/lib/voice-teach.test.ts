import { describe, expect, it } from 'vitest'
import { arrayBufferToBase64, base64ToInt16 } from './audio'
import { joinChunks, teachSummary, voiceProfileStatus, TEACH_MIN_SAMPLES, TEACH_PROMPTS } from './voice-teach'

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

describe('voiceProfileStatus', () => {
  const base = { taught: 0, learned: 0, otherModels: 0, taughtAt: null, agreement: null }
  const date = () => '22 Nov'

  it('a trained voice says when and how many, plus what conversation added', () => {
    const s = voiceProfileStatus({ ...base, taught: 6, learned: 3, taughtAt: 1, agreement: 0.74 }, date)
    expect(s).toEqual({ source: 'Trained 22 Nov · 6 recordings + 3 from conversation', quality: 'Strong match · voiceprints agree 74%', tone: 'good', suggestTrain: false })
  })

  it('an untrained, loosely agreeing voice is weak and worth training', () => {
    expect(voiceProfileStatus({ ...base, learned: 9, agreement: 0.5 }, date))
      .toMatchObject({ source: 'Not trained · 9 voiceprints picked up from conversation', tone: 'weak', suggestTrain: true })
    expect(voiceProfileStatus({ ...base, learned: 9, agreement: 0.6 }, date)).toMatchObject({ tone: 'fair', suggestTrain: true })
    expect(voiceProfileStatus({ ...base, taught: 6, agreement: 0.6, taughtAt: 1 }, date)).toMatchObject({ tone: 'fair', suggestTrain: false })
  })

  it('old-model-only and name-only people cannot be recognised', () => {
    expect(voiceProfileStatus({ ...base, otherModels: 12 }, date)).toMatchObject({ tone: 'none', quality: null, suggestTrain: true, source: expect.stringMatching(/old voice model/) })
    expect(voiceProfileStatus(base, date)).toMatchObject({ tone: 'none', source: expect.stringMatching(/name only/) })
  })
})

it('offers more prompts than the minimum, so one bad take can be skipped', () => {
  expect(TEACH_PROMPTS.length).toBeGreaterThan(TEACH_MIN_SAMPLES)
})
