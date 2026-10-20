import { describe, expect, it } from 'vitest'
import {
  HEAR_OFF, HEAR_ON, LOOK_MAX, MOCHI_FILL, PEACH_FRAME, peachScene, type PeachSignals, canBlink, doubleBlink, hearing, lookAt, mochiMood,
  mochiSize, nextBlinkMs, tracksPointer, wander, type MochiInputs,
} from './mochi'

const base: MochiInputs = { display: 'listening', busy: 0, hasError: false, hearing: false, poked: false }

describe('mochiMood', () => {
  it('sleeps while voice is off and wakes while it connects', () => {
    expect(mochiMood({ ...base, display: 'disconnected' })).toBe('sleeping')
    expect(mochiMood({ ...base, display: 'connecting' })).toBe('waking')
  })

  it('is idle when connected and quiet, listening when the user talks', () => {
    expect(mochiMood(base)).toBe('idle')
    expect(mochiMood({ ...base, hearing: true })).toBe('listening')
    expect(mochiMood({ ...base, display: 'watching', hearing: true })).toBe('listening')
  })

  it('ranks her own speech over work in flight, and work over listening', () => {
    expect(mochiMood({ ...base, display: 'speaking', busy: 2 })).toBe('speaking')
    expect(mochiMood({ ...base, busy: 1, hearing: true })).toBe('thinking')
  })

  it('lets an error outrank everything but a poke', () => {
    expect(mochiMood({ ...base, display: 'speaking', hasError: true })).toBe('confused')
    expect(mochiMood({ ...base, display: 'disconnected', hasError: true })).toBe('confused')
    expect(mochiMood({ ...base, hasError: true, poked: true })).toBe('happy')
  })

  it('answers a poke even asleep', () => {
    expect(mochiMood({ ...base, display: 'disconnected', poked: true })).toBe('happy')
  })
})

describe('hearing', () => {
  it('needs the higher threshold to start and the lower one to stop', () => {
    expect(hearing(false, (HEAR_ON + HEAR_OFF) / 2)).toBe(false)
    expect(hearing(true, (HEAR_ON + HEAR_OFF) / 2)).toBe(true)
    expect(hearing(false, HEAR_ON + 0.01)).toBe(true)
    expect(hearing(true, HEAR_OFF - 0.01)).toBe(false)
  })

  it('treats a non-finite level as silence', () => {
    expect(hearing(true, Number.NaN)).toBe(false)
  })
})

describe('mochiSize', () => {
  it('scales linearly with the orb radius', () => {
    expect(mochiSize(200)).toBeCloseTo(2 * mochiSize(100))
    // Her body (448 of 512 viewBox units wide) spans MOCHI_FILL of the orb's diameter.
    expect(mochiSize(100) * (448 / 512)).toBeCloseTo(200 * MOCHI_FILL)
  })

  it('never collapses to zero', () => {
    expect(mochiSize(0)).toBeGreaterThan(0)
  })
})

describe('lookAt', () => {
  it('looks toward the pointer, within the face limits', () => {
    const right = lookAt(100, 100, 50, 10_000, 100)
    expect(right.x).toBeGreaterThan(LOOK_MAX.x * 0.99)
    expect(right.y).toBeCloseTo(0)
    const up = lookAt(100, 100, 50, 100, -10_000)
    expect(up.y).toBeLessThan(-LOOK_MAX.y * 0.99)
  })

  it('looks only a little at a pointer on her body', () => {
    const near = lookAt(100, 100, 50, 110, 100)
    expect(near.x).toBeGreaterThan(0)
    expect(near.x).toBeLessThan(LOOK_MAX.x * 0.2)
  })

  it('rests when the pointer is dead centre or the inputs are degenerate', () => {
    expect(lookAt(100, 100, 50, 100, 100)).toEqual({ x: 0, y: 0 })
    expect(lookAt(100, 100, 0, 300, 100)).toEqual({ x: 0, y: 0 })
    expect(lookAt(100, 100, 50, Number.NaN, 100)).toEqual({ x: 0, y: 0 })
  })
})

describe('wander', () => {
  it('stays inside the face limits', () => {
    for (let t = 0; t < 20_000; t += 37) {
      const w = wander(t)
      expect(Math.abs(w.x)).toBeLessThanOrEqual(LOOK_MAX.x)
      expect(Math.abs(w.y)).toBeLessThanOrEqual(LOOK_MAX.y)
    }
  })
})

describe('blinking', () => {
  it('waits 2.2-6s, clamping the roll', () => {
    expect(nextBlinkMs(0)).toBe(2200)
    expect(nextBlinkMs(1)).toBe(6000)
    expect(nextBlinkMs(5)).toBe(6000)
    expect(nextBlinkMs(Number.NaN)).toBe(4100)
  })

  it('doubles about one blink in five', () => {
    expect(doubleBlink(0.1)).toBe(true)
    expect(doubleBlink(0.5)).toBe(false)
  })

  it('does not blink eyes that are already shut', () => {
    expect(canBlink('sleeping')).toBe(false)
    expect(canBlink('happy')).toBe(false)
    expect(canBlink('idle')).toBe(true)
  })
})

describe('tracksPointer', () => {
  it('ignores the pointer asleep or deep in thought', () => {
    expect(tracksPointer('sleeping')).toBe(false)
    expect(tracksPointer('thinking')).toBe(false)
    expect(tracksPointer('listening')).toBe(true)
  })
})

describe('mochiSize per frame', () => {
  it('gives each art set the same body width for the same radius', () => {
    // Body width on screen = edge * (2 * bodyHalf / viewBox), whichever art.
    const classic = mochiSize(100) * (448 / 512)
    const peach = mochiSize(100, PEACH_FRAME) * ((2 * PEACH_FRAME.bodyHalf) / PEACH_FRAME.viewBox)
    expect(peach).toBeCloseTo(classic)
  })
})

describe('peachScene', () => {
  const calm: PeachSignals = { tools: 0, approvals: 0, reminders: 0, justDone: false }

  it('maps each mood to its scene', () => {
    expect(peachScene('sleeping', calm)).toBe('focus')
    expect(peachScene('waking', calm)).toBe('waking')
    expect(peachScene('idle', calm)).toBe('idle')
    expect(peachScene('listening', calm)).toBe('chat')
    expect(peachScene('thinking', calm)).toBe('thinking')
    expect(peachScene('speaking', calm)).toBe('talking')
    expect(peachScene('confused', calm)).toBe('waiting')
    expect(peachScene('happy', calm)).toBe('joy')
  })

  it('shows a running tool as searching, plain thought as the cloud', () => {
    expect(peachScene('thinking', { ...calm, tools: 1 })).toBe('search')
  })

  it('puts an approval above everything but a poke', () => {
    const asking = { ...calm, approvals: 1 }
    expect(peachScene('speaking', asking)).toBe('waiting')
    expect(peachScene('sleeping', asking)).toBe('waiting')
    expect(peachScene('happy', asking)).toBe('joy')
  })

  it('shows Complete and Reminder only at rest, Complete first', () => {
    expect(peachScene('idle', { ...calm, justDone: true, reminders: 1 })).toBe('complete')
    expect(peachScene('idle', { ...calm, reminders: 2 })).toBe('reminder')
    expect(peachScene('speaking', { ...calm, justDone: true })).toBe('talking')
    expect(peachScene('listening', { ...calm, reminders: 1 })).toBe('chat')
  })
})

