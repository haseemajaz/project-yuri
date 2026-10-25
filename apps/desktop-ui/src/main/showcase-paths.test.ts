import { describe, expect, it } from 'vitest'
import { resolveShowcasePath, toYuriFileUrl } from './showcase-paths'

describe('showcase-paths', () => {
  const fakeHome = '/Users/testuser'

  it('expands tilde paths relative to home directory', () => {
    expect(resolveShowcasePath('~/Downloads/report.pdf', fakeHome)).toBe('/Users/testuser/Downloads/report.pdf')
    expect(resolveShowcasePath('~/', fakeHome)).toBe('/Users/testuser')
  })

  it('keeps absolute paths as is', () => {
    expect(resolveShowcasePath('/var/log/app.log', fakeHome)).toBe('/var/log/app.log')
  })

  it('generates yuri-file:// URLs properly encoded', () => {
    expect(toYuriFileUrl('~/Documents/Sales Report 2026.pdf', fakeHome))
      .toBe('yuri-file:///Users/testuser/Documents/Sales%20Report%202026.pdf')
  })
})
