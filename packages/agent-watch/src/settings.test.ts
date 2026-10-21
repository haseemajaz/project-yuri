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
      .toEqual({ claude: true, opencode: false, antigravity: false, hermes: false })
  })

  it('reads a legacy watch.gemini as watch.antigravity unless antigravity is set', () => {
    expect(parseNotchSettings({ watch: { gemini: true } }).watch.antigravity).toBe(true)
    expect(parseNotchSettings({ watch: { gemini: true, antigravity: false } }).watch.antigravity).toBe(false)
  })

  it('parses watch.hermes (default false, wrong type ignored, merge keeps it)', () => {
    expect(DEFAULT_NOTCH_SETTINGS.watch.hermes).toBe(false)
    expect(parseNotchSettings({ watch: { hermes: true } }).watch.hermes).toBe(true)
    expect(parseNotchSettings({ watch: { hermes: 'yes' } }).watch.hermes).toBe(false)
    expect(parseNotchSettings({ watch: { claude: true } }).watch.hermes).toBe(false)
    const on = mergeNotchSettings(DEFAULT_NOTCH_SETTINGS, { watch: { hermes: true } as never })
    expect(on.watch).toEqual({ claude: false, opencode: false, antigravity: false, hermes: true })
    expect(mergeNotchSettings(on, { enabled: true }).watch.hermes).toBe(true)
  })

  it('ignores an empty shortcut', () => {
    expect(parseNotchSettings({ shortcut: '   ' }).shortcut).toBe('Alt+Space')
  })
})

describe('position', () => {
  it('is absent by default', () => {
    expect(parseNotchSettings({}).position).toBeUndefined()
  })
  it('keeps valid fractions per display and drops invalid ones', () => {
    const s = parseNotchSettings({ position: { '1': 0.25, '2': 1.5, '3': -0.1, '4': 'x', '5': NaN, '6': 0, '7': 1 } })
    expect(s.position).toEqual({ '1': 0.25, '6': 0, '7': 1 })
  })
  it('is absent when nothing valid remains, or when not an object', () => {
    expect(parseNotchSettings({ position: { a: 'b' } }).position).toBeUndefined()
    expect(parseNotchSettings({ position: [0.5] }).position).toBeUndefined()
    expect(parseNotchSettings({ position: 0.5 }).position).toBeUndefined()
  })
  it('merges a replacement record and clears with an empty one', () => {
    const a = mergeNotchSettings(DEFAULT_NOTCH_SETTINGS, { position: { '1': 0.3 } })
    expect(a.position).toEqual({ '1': 0.3 })
    expect(mergeNotchSettings(a, { position: {} }).position).toBeUndefined()
    expect(mergeNotchSettings(a, { enabled: true }).position).toEqual({ '1': 0.3 })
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
      watch: { claude: false, opencode: false, antigravity: false, hermes: false },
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
