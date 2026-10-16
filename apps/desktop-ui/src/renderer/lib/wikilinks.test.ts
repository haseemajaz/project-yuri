import { describe, expect, it } from 'vitest'
import { decodeWikiHref, isSafeExternalHref, normalizeWikiTarget, wikilinksToMarkdown } from './wikilinks'

describe('wikilinksToMarkdown', () => {
  it('turns wikilinks into yuri-node links, keeping aliases and skipping code', () => {
    expect(wikilinksToMarkdown('see [[Decisions]] and [[Auth Flow#Tokens|auth]]'))
      .toBe('see [Decisions](yuri-node:decisions) and [auth](yuri-node:auth%20flow)')
    expect(wikilinksToMarkdown('`[[x]]` and\n```\n[[y]]\n```\n[[z]]')).toBe('`[[x]]` and\n```\n[[y]]\n```\n[z](yuri-node:z)')
    expect(wikilinksToMarkdown('![[image.png]]')).toBe('[image.png](yuri-node:image.png)')
  })
  it('normalizes like the daemon', () => {
    expect(normalizeWikiTarget(' Projects/A.md#h|alias ')).toBe('projects/a')
  })
})

describe('decodeWikiHref', () => {
  it('decodes a valid target', () => {
    expect(decodeWikiHref('yuri-node:auth%20flow')).toBe('auth flow')
  })
  it('returns the raw slice for a malformed escape instead of throwing', () => {
    expect(decodeWikiHref('yuri-node:%E0%A4%A')).toBe('%E0%A4%A')
  })
})

describe('isSafeExternalHref', () => {
  it('lets only web and mail links become real links', () => {
    expect(isSafeExternalHref('https://example.com')).toBe(true)
    expect(isSafeExternalHref('HTTP://example.com')).toBe(true)
    expect(isSafeExternalHref('mailto:a@b.c')).toBe(true)
    expect(isSafeExternalHref(undefined)).toBe(false)
    expect(isSafeExternalHref('')).toBe(false)
    expect(isSafeExternalHref('/Applications/Calculator.app')).toBe(false)
    expect(isSafeExternalHref('../secret.md')).toBe(false)
    expect(isSafeExternalHref('file:///etc/hosts')).toBe(false)
    expect(isSafeExternalHref('#heading')).toBe(false)
    expect(isSafeExternalHref('javascript:alert(1)')).toBe(false)
    expect(isSafeExternalHref('obsidian://open?vault=x')).toBe(false)
  })
})
