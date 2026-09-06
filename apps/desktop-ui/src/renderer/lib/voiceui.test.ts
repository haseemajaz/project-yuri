import { describe, expect, it } from 'vitest'
import { orbCaption, pillTone, presenceLine, trayLabel } from './voiceui'

const base = {
  display: 'listening' as const,
  muted: false,
  busyTools: 0,
  error: null as string | null,
  screenSharing: false,
  memories: 0,
  wakeWordArmed: false,
}

describe('orbCaption', () => {
  it('says muted over anything below it — the state the user must spot', () => {
    expect(orbCaption('listening', true)).toBe('Muted')
    expect(orbCaption('watching', true)).toBe('Muted')
  })

  it('does not claim muted while offline, where there is no mic to mute', () => {
    expect(orbCaption('disconnected', true)).toBe('Offline')
  })

  it('reports connecting before muted — nothing is captured yet', () => {
    expect(orbCaption('connecting', true)).toBe('Connecting…')
  })

  it('collapses speaking into one steady label rather than churning words', () => {
    expect(orbCaption('speaking', false)).toBe('Listening')
    expect(orbCaption('listening', false)).toBe('Listening')
  })
})

describe('pillTone', () => {
  it('colours mute as its own state, not as live', () => {
    expect(pillTone('listening', true)).toBe('muted')
    expect(pillTone('listening', false)).toBe('live')
  })

  it('mutes rather than speaks when both are somehow true', () => {
    // Her audio can still be playing out when the user hits mute; the mic is
    // the thing the pill is reporting on.
    expect(pillTone('speaking', true)).toBe('muted')
  })

  it('is idle while disconnected regardless of the mute flag', () => {
    expect(pillTone('disconnected', true)).toBe('idle')
  })
})

describe('presenceLine', () => {
  it('leads with a problem above everything else', () => {
    const line = presenceLine({ ...base, error: 'quota exhausted', busyTools: 2, muted: true })
    expect(line).toMatch(/went wrong/)
  })

  it('says she cannot hear you while muted', () => {
    expect(presenceLine({ ...base, muted: true })).toMatch(/can't hear you/)
  })

  it('tells the user how to wake her when the wake word is armed', () => {
    expect(presenceLine({ ...base, display: 'disconnected', wakeWordArmed: true }))
      .toMatch(/hey yuri/i)
    expect(presenceLine({ ...base, display: 'disconnected', wakeWordArmed: false }))
      .toMatch(/connect/i)
  })

  it('counts work in flight, with correct pluralisation', () => {
    expect(presenceLine({ ...base, busyTools: 1 })).toBe('working on something for you')
    expect(presenceLine({ ...base, busyTools: 3 })).toBe('3 things in flight')
  })

  it('mentions her eyes and her memory when both are true', () => {
    const line = presenceLine({ ...base, screenSharing: true, memories: 1 })
    expect(line).toContain('watching your screen')
    expect(line).toContain('1 thing remembered')
  })

  it('falls back to something a person would actually say', () => {
    expect(presenceLine(base)).toMatch(/listening/)
  })

  it('never returns an empty line for any reachable combination', () => {
    for (const display of ['disconnected', 'connecting', 'listening', 'speaking', 'watching'] as const) {
      for (const muted of [true, false]) {
        for (const busyTools of [0, 1, 4]) {
          const line = presenceLine({ ...base, display, muted, busyTools })
          expect(line.length).toBeGreaterThan(0)
        }
      }
    }
  })
})

describe('trayLabel', () => {
  const t = { display: 'listening' as const, muted: false, busyTools: 0, error: null as string | null }

  it('shows a problem above everything else', () => {
    expect(trayLabel({ ...t, error: 'quota', muted: true, busyTools: 2 }).text).toBe('Problem')
  })

  it('shows muted above her own speech and above work', () => {
    expect(trayLabel({ ...t, muted: true, busyTools: 3 }).text).toBe('Muted')
    expect(trayLabel({ ...t, display: 'speaking', muted: true }).text).toBe('Muted')
  })

  it('surfaces work in flight, which idle would otherwise look identical to', () => {
    expect(trayLabel({ ...t, busyTools: 1 }).text).toBe('Working')
  })

  it('does not claim muted or busy while asleep', () => {
    expect(trayLabel({ ...t, display: 'disconnected', muted: true, busyTools: 4 }).text).toBe('Asleep')
  })

  it('colours anything the user should look at', () => {
    expect(trayLabel({ ...t, error: 'x' }).tone).toBe('bad')
    expect(trayLabel({ ...t, muted: true }).tone).toBe('bad')
    expect(trayLabel({ ...t, display: 'speaking' }).tone).toBe('acc')
    expect(trayLabel(t).tone).toBeUndefined()
  })
})
