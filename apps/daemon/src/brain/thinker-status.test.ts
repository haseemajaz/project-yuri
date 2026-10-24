import { describe, expect, it } from 'vitest'
import { brainCanRun, thinkerStatusMessage } from './thinker-status'

describe('thinkerStatusMessage', () => {
  it('carries the status and no attach command', () => {
    const status = { state: 'ready', binary: '/home/u/.yuri/opencode/2.1.2/opencode' } as const
    const m = thinkerStatusMessage(status)
    expect(m).toEqual({ type: 'thinker_status', status })
    expect('attach' in m).toBe(false)
  })
  it('passes the new states through', () => {
    expect(thinkerStatusMessage({ state: 'downloading' }).status).toEqual({ state: 'downloading' })
    expect(thinkerStatusMessage({ state: 'version_mismatch', found: '20270101000000_x', schema: true }).status)
      .toEqual({ state: 'version_mismatch', found: '20270101000000_x', schema: true })
  })
})

describe('brainCanRun (project studies gate on the brain, not the PATH)', () => {
  it('is true only when the brain is up or not started yet', () => {
    expect(brainCanRun({ state: 'ready', binary: '/b' })).toBe(true)
    expect(brainCanRun({ state: 'idle', binary: null })).toBe(true)
    expect(brainCanRun({ state: 'downloading' })).toBe(false)
    expect(brainCanRun({ state: 'version_mismatch', found: 'x', schema: true })).toBe(false)
    expect(brainCanRun({ state: 'failed', binary: null, detail: 'x' })).toBe(false)
  })
})
