import { describe, expect, it } from 'vitest'
import {
  CARD_TITLE,
  GROUP_TITLES,
  missingBadgeCount,
  PERMISSION_ROWS,
  STATUS_LABEL,
  type MacPermissionStatuses,
} from './mac-permissions'

describe('mac-permissions lib', () => {
  it('PERMISSION_ROWS has exactly the five kinds in order', () => {
    expect(PERMISSION_ROWS.map((r) => r.kind)).toEqual([
      'microphone',
      'screen',
      'accessibility',
      'automation',
      'full_disk',
    ])
    expect(PERMISSION_ROWS.map((r) => r.group)).toEqual([
      'needed',
      'needed',
      'control',
      'control',
      'optional',
    ])
  })

  it('GROUP_TITLES matches expected copy', () => {
    expect(GROUP_TITLES.needed).toBe('Needed')
    expect(GROUP_TITLES.control).toBe('For controlling your Mac')
    expect(GROUP_TITLES.optional).toBe('Optional')
  })

  it('STATUS_LABEL matches expected copy', () => {
    expect(STATUS_LABEL.granted).toBe('Granted')
    expect(STATUS_LABEL.missing).toBe('Missing')
    expect(STATUS_LABEL.unknown).toBe('Checked on first use')
    expect(STATUS_LABEL.not_needed).toBe('Not needed on this system')
  })

  it('CARD_TITLE matches expected copy', () => {
    expect(CARD_TITLE.microphone).toBe('Microphone is off')
    expect(CARD_TITLE.screen).toBe('Screen Recording is off')
    expect(CARD_TITLE.accessibility).toBe('Accessibility is off')
    expect(CARD_TITLE.automation).toBe('Automation is off')
    expect(CARD_TITLE.full_disk).toBe('Full Disk Access is off')
  })

  describe('missingBadgeCount', () => {
    it('returns 0 for null', () => {
      expect(missingBadgeCount(null)).toBe(0)
    })

    it('returns 0 when full_disk is missing alone', () => {
      const s: MacPermissionStatuses = {
        microphone: 'granted',
        screen: 'granted',
        accessibility: 'granted',
        automation: 'granted',
        full_disk: 'missing',
      }
      expect(missingBadgeCount(s)).toBe(0)
    })

    it('counts missing in needed and control groups', () => {
      const s: MacPermissionStatuses = {
        microphone: 'granted',
        screen: 'missing',
        accessibility: 'missing',
        automation: 'unknown',
        full_disk: 'missing',
      }
      expect(missingBadgeCount(s)).toBe(2)
    })

    it('does not count unknown or not_needed statuses', () => {
      const s: MacPermissionStatuses = {
        microphone: 'unknown',
        screen: 'not_needed',
        accessibility: 'unknown',
        automation: 'unknown',
        full_disk: 'unknown',
      }
      expect(missingBadgeCount(s)).toBe(0)
    })
  })
})
