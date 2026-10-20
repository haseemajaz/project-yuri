import { describe, it, expect } from 'vitest'
import { DEFAULT_NOTCH_SETTINGS, mergeNotchSettings, parseNotchSettings } from './settings.js'

describe('parseNotchSettings', () => {
  it('falls back to the defaults for anything that is not an object', () => {
    for (const raw of [undefined, null, 'x', [], 42]) {
      expect(parseNotchSettings(raw)).toEqual(DEFAULT_NOTCH_SETTINGS)
    }
  })

  it('keeps the default for a field of the wrong type or an unknown value', () => {
    const s = parseNotchSettings({ enabled: 'yes', alerts: 'loud', shortcut: 5 })
    expect(s.enabled).toBe(false)
    expect(s.alerts).toBe('banner')
    expect(s.shortcut).toBe('Alt+Space')
  })

  it('rounds and clamps holdSeconds to 10..300', () => {
    expect(parseNotchSettings({ holdSeconds: 9999 }).holdSeconds).toBe(300)
    expect(parseNotchSettings({ holdSeconds: 2 }).holdSeconds).toBe(10)
    expect(parseNotchSettings({ holdSeconds: 45.6 }).holdSeconds).toBe(46)
    expect(parseNotchSettings({ holdSeconds: Number.NaN }).holdSeconds).toBe(30)
  })

  it('merges watch flags key by key', () => {
    expect(parseNotchSettings({ watch: { claude: true } }).watch)
      .toEqual({ claude: true, opencode: false, gemini: false })
  })

  it('ignores an empty shortcut', () => {
    expect(parseNotchSettings({ shortcut: '   ' }).shortcut).toBe('Alt+Space')
  })
})

describe('mergeNotchSettings', () => {
  it('applies a patch and re-validates it', () => {
    const s = mergeNotchSettings(DEFAULT_NOTCH_SETTINGS, { enabled: true, holdSeconds: 0 })
    expect(s.enabled).toBe(true)
    expect(s.holdSeconds).toBe(10)
  })
})

describe('DEFAULT_NOTCH_SETTINGS', () => {
  it('matches the spec defaults', () => {
    expect(DEFAULT_NOTCH_SETTINGS).toEqual({
      version: 1,
      enabled: false,
      showYuriJobs: true,
      voiceApprovals: true,
      watch: { claude: false, opencode: false, gemini: false },
      typeIntoITerm: false,
      holdSeconds: 30,
      alerts: 'banner',
      shortcut: 'Alt+Space',
      pillWithoutNotch: true,
      showOverFullScreen: true,
      setupDone: false,
    })
  })
})
