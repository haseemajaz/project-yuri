import { describe, expect, it, beforeEach, vi } from 'vitest'
import {
  isOptionalSeen,
  markOptionalSeen,
  shouldShowSetupGate,
  SETUP_OPTIONAL_SEEN_KEY,
} from './setup-step'

describe('setup-step', () => {
  describe('localStorage helpers', () => {
    // The renderer tests run in Node, which has no localStorage: give each test a fresh in-memory one.
    beforeEach(() => {
      const store = new Map<string, string>()
      vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)) },
        removeItem: (k: string) => { store.delete(k) },
        clear: () => store.clear(),
      })
    })

    it('reads as not seen when storage throws', () => {
      vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } })
      expect(isOptionalSeen()).toBe(false)
      expect(() => markOptionalSeen()).not.toThrow()
    })

    it('returns false when key is not set', () => {
      expect(isOptionalSeen()).toBe(false)
    })

    it('returns true when marked seen', () => {
      markOptionalSeen()
      expect(isOptionalSeen()).toBe(true)
      expect(localStorage.getItem(SETUP_OPTIONAL_SEEN_KEY)).toBe('1')
    })
  })

  describe('shouldShowSetupGate', () => {
    it('not shown at launch when ready (never shown this launch)', () => {
      expect(
        shouldShowSetupGate({
          hasKey: true,
          micPermission: 'granted',
          wasEverShownThisLaunch: false,
          optionalSeen: false,
        }),
      ).toBe(false)
    })

    it('shown when not ready (e.g. no key)', () => {
      expect(
        shouldShowSetupGate({
          hasKey: false,
          micPermission: 'granted',
          wasEverShownThisLaunch: false,
          optionalSeen: false,
        }),
      ).toBe(true)
    })

    it('shown when not ready (e.g. mic not-determined)', () => {
      expect(
        shouldShowSetupGate({
          hasKey: true,
          micPermission: 'not-determined',
          wasEverShownThisLaunch: false,
          optionalSeen: false,
        }),
      ).toBe(true)
    })

    it('stays after readiness until dismissed when it was shown this launch', () => {
      // Setup was shown this launch (e.g. user just saved key or granted mic)
      expect(
        shouldShowSetupGate({
          hasKey: true,
          micPermission: 'granted',
          wasEverShownThisLaunch: true,
          optionalSeen: false,
        }),
      ).toBe(true)
    })

    it('never again once the flag is set (optionalSeen: true)', () => {
      // Even if it was shown this launch, once optionalSeen is true, it closes
      expect(
        shouldShowSetupGate({
          hasKey: true,
          micPermission: 'granted',
          wasEverShownThisLaunch: true,
          optionalSeen: true,
        }),
      ).toBe(false)

      // And on subsequent launches when ready, flag set
      expect(
        shouldShowSetupGate({
          hasKey: true,
          micPermission: 'granted',
          wasEverShownThisLaunch: false,
          optionalSeen: true,
        }),
      ).toBe(false)
    })
  })
})
