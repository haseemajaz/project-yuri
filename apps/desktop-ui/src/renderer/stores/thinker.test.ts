import { beforeEach, describe, expect, it } from 'vitest'
import { thinkerStatusCopy, useThinkerStore } from './thinker'

describe('thinker store', () => {
  beforeEach(() => useThinkerStore.setState({ status: { state: 'idle', binary: null }, terminal: null }))

  it('takes the downloading and version_mismatch states', () => {
    useThinkerStore.getState().setStatus({ state: 'downloading' })
    expect(useThinkerStore.getState().status.state).toBe('downloading')
    useThinkerStore.getState().setStatus({ state: 'version_mismatch', found: '2.9.0', schema: true })
    expect(useThinkerStore.getState().status).toEqual({ state: 'version_mismatch', found: '2.9.0', schema: true })
  })

  it('remembers which session asked for a terminal and clears the old answer', () => {
    useThinkerStore.getState().setTerminal({ ok: false, error: 'old' })
    useThinkerStore.getState().askTerminal('ses_2')
    expect(useThinkerStore.getState().terminal).toBeNull()
    expect(useThinkerStore.getState().terminalFor).toBe('ses_2')
  })

  it('keeps the terminal answer until cleared', () => {
    useThinkerStore.getState().setTerminal({ ok: false, error: 'nope' })
    expect(useThinkerStore.getState().terminal).toEqual({ ok: false, error: 'nope' })
    useThinkerStore.getState().setTerminal(null)
    expect(useThinkerStore.getState().terminal).toBeNull()
  })
})

describe('thinkerStatusCopy', () => {
  it('uses the verbatim copy', () => {
    expect(thinkerStatusCopy({ state: 'downloading' })).toBe("Getting Yuri's opencode ready…")
    expect(thinkerStatusCopy({ state: 'version_mismatch', found: '3.0.0', schema: true })).toBe("Your opencode is newer than Yuri's. Yuri needs an update.")
    expect(thinkerStatusCopy({ state: 'version_mismatch', found: '2.0.1', schema: false })).toBe("Yuri's opencode didn't start (version 2.0.1).")
  })
  it('has no copy for ready, idle or failed', () => {
    expect(thinkerStatusCopy({ state: 'ready', binary: null })).toBeNull()
    expect(thinkerStatusCopy({ state: 'failed', binary: null })).toBeNull()
  })
})
