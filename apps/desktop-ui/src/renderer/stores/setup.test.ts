import { describe, expect, it } from 'vitest'
import { isReady, type Permission } from './setup'

const at = (hasKey: boolean | null, micPermission: Permission) => isReady({ hasKey, micPermission })

describe('isReady', () => {
  it('is ready with a key and a granted mic', () => {
    expect(at(true, 'granted')).toBe(true)
  })

  it('blocks with no key', () => {
    expect(at(false, 'granted')).toBe(false)
  })

  it('blocks until the OS has actually been asked', () => {
    // The whole point of the mic step: get the prompt shown now, rather than
    // letting it ambush the user the first time they try to speak.
    expect(at(true, 'not-determined')).toBe(false)
  })

  it('blocks on denial and restriction', () => {
    expect(at(true, 'denied')).toBe(false)
    expect(at(true, 'restricted')).toBe(false)
  })

  it('does not gate before the daemon has reported', () => {
    // hasKey stays null until `setup_status` arrives. Treating that as "not
    // ready" would flash the gate over a perfectly good install every connect.
    expect(at(null, 'granted')).toBe(true)
  })

  it('does not wedge shut when permissions cannot be read at all', () => {
    // 'unknown' means there is no Electron bridge to ask through (browser dev
    // server). Blocking on an unanswerable question would lock the app.
    expect(at(true, 'unknown')).toBe(true)
    expect(at(null, 'unknown')).toBe(true)
  })
})
