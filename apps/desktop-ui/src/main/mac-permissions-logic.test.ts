import { describe, expect, it } from 'vitest'
import {
  automationFromOsa,
  automationFromTargets,
  fdaFromProbe,
  mediaToStatus,
  PANES,
} from './mac-permissions-logic'

describe('mac-permissions-logic', () => {
  describe('mediaToStatus', () => {
    it('maps granted', () => {
      expect(mediaToStatus('granted')).toBe('granted')
    })

    it('maps denied, restricted, not-determined to missing', () => {
      expect(mediaToStatus('denied')).toBe('missing')
      expect(mediaToStatus('restricted')).toBe('missing')
      expect(mediaToStatus('not-determined')).toBe('missing')
    })

    it('maps anything else to unknown', () => {
      expect(mediaToStatus('unknown')).toBe('unknown')
      expect(mediaToStatus('foo')).toBe('unknown')
    })
  })

  describe('fdaFromProbe', () => {
    it('maps null error to granted', () => {
      expect(fdaFromProbe(null)).toBe('granted')
    })

    it('maps EPERM and EACCES to missing', () => {
      expect(fdaFromProbe({ code: 'EPERM' })).toBe('missing')
      expect(fdaFromProbe({ code: 'EACCES' })).toBe('missing')
    })

    it('maps ENOENT to unknown', () => {
      expect(fdaFromProbe({ code: 'ENOENT' })).toBe('unknown')
    })

    it('maps other errors to unknown', () => {
      expect(fdaFromProbe({ code: 'EBUSY' })).toBe('unknown')
      expect(fdaFromProbe({})).toBe('unknown')
    })
  })

  describe('automationFromTargets', () => {
    it('returns missing if any target is missing', () => {
      expect(automationFromTargets({ systemEvents: 'missing', iterm: 'granted' })).toBe('missing')
      expect(automationFromTargets({ systemEvents: 'granted', iterm: 'missing' })).toBe('missing')
      expect(automationFromTargets({ systemEvents: 'missing', iterm: 'not_needed' })).toBe('missing')
    })

    it('returns granted if all non-not_needed targets are granted', () => {
      expect(automationFromTargets({ systemEvents: 'granted', iterm: 'granted' })).toBe('granted')
      expect(automationFromTargets({ systemEvents: 'granted', iterm: 'not_needed' })).toBe('granted')
    })

    it('returns not_needed if all targets are not_needed', () => {
      expect(automationFromTargets({ systemEvents: 'not_needed', iterm: 'not_needed' })).toBe('not_needed')
    })

    it('returns unknown if targets are unknown or mixed without missing', () => {
      expect(automationFromTargets({ systemEvents: 'unknown', iterm: 'granted' })).toBe('unknown')
      expect(automationFromTargets({ systemEvents: 'unknown', iterm: 'unknown' })).toBe('unknown')
      expect(automationFromTargets({ systemEvents: 'unknown', iterm: 'not_needed' })).toBe('unknown')
    })
  })

  describe('automationFromOsa', () => {
    it('maps exit code 0 to granted', () => {
      expect(automationFromOsa(0, '')).toBe('granted')
      expect(automationFromOsa(0, 'some non-error output')).toBe('granted')
    })

    it('maps -1743 or not authorized to missing', () => {
      expect(
        automationFromOsa(1, 'execution error: Not authorized to send Apple events to System Events. (-1743)'),
      ).toBe('missing')
      expect(
        automationFromOsa(1, 'Not authorised to send Apple events'),
      ).toBe('missing')
    })

    it('maps timeout or unknown errors to unknown', () => {
      expect(automationFromOsa(1, 'timeout')).toBe('unknown')
      expect(automationFromOsa(null, 'terminated')).toBe('unknown')
      expect(automationFromOsa(1, 'syntax error')).toBe('unknown')
    })
  })

  describe('PANES', () => {
    it('has all 5 panes configured', () => {
      expect(PANES.microphone).toBe('Privacy_Microphone')
      expect(PANES.screen).toBe('Privacy_ScreenCapture')
      expect(PANES.accessibility).toBe('Privacy_Accessibility')
      expect(PANES.automation).toBe('Privacy_Automation')
      expect(PANES.full_disk).toBe('Privacy_AllFiles')
    })
  })
})
