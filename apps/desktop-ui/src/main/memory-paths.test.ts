import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { allowedMemoryRoots, canOpenMemoryPath, isAllowedMemoryPath, isSafeExternalUrl } from './memory-paths'

describe('memory path allow-list', () => {
  it('allows the app vault, and the obsidian vault when configured', () => {
    expect(allowedMemoryRoots('/h', null)).toEqual(['/h/.yuri/vault'])
    expect(allowedMemoryRoots('/h', JSON.stringify({ memoryVault: { kind: 'obsidian', vaultPath: '/v/Brain', subfolder: 'Yuri' } }))).toEqual(['/h/.yuri/vault', '/v/Brain'])
    expect(allowedMemoryRoots('/h', '{broken')).toEqual(['/h/.yuri/vault'])
  })
  it('accepts only paths inside a root', () => {
    const roots = ['/h/.yuri/vault', '/v/Brain']
    expect(isAllowedMemoryPath('/v/Brain/Yuri/a.md', roots)).toBe(true)
    expect(isAllowedMemoryPath('/v/Brain/../secret.md', roots)).toBe(false)
    expect(isAllowedMemoryPath('/v/BrainX/a.md', roots)).toBe(false)
    expect(isAllowedMemoryPath('/etc/hosts', roots)).toBe(false)
  })

  it('opens only existing .md files whose realpath stays inside a realpath\'d root', () => {
    const base = mkdtempSync(join(tmpdir(), 'mp-'))
    const root = join(base, 'vault')
    const outside = join(base, 'outside')
    mkdirSync(root)
    mkdirSync(outside)
    writeFileSync(join(root, 'a.md'), '# a')
    writeFileSync(join(root, 'run.command'), 'echo hi')
    mkdirSync(join(root, 'dir.md'))
    writeFileSync(join(outside, 'x.md'), '# x')
    symlinkSync(outside, join(root, 'link'))
    expect(canOpenMemoryPath(join(root, 'a.md'), [root])).toBe(true)
    expect(canOpenMemoryPath(join(root, 'run.command'), [root])).toBe(false)
    expect(canOpenMemoryPath(join(root, 'dir.md'), [root])).toBe(false)
    expect(canOpenMemoryPath(join(root, 'missing.md'), [root])).toBe(false)
    expect(canOpenMemoryPath(join(root, 'link', 'x.md'), [root])).toBe(false)
    expect(canOpenMemoryPath(join(outside, 'x.md'), [root])).toBe(false)
  })
})

describe('isSafeExternalUrl', () => {
  it('allows only http(s) and mailto', () => {
    expect(isSafeExternalUrl('https://example.com/a')).toBe(true)
    expect(isSafeExternalUrl('http://example.com')).toBe(true)
    expect(isSafeExternalUrl('mailto:a@b.c')).toBe(true)
    expect(isSafeExternalUrl('file:///Applications/Calculator.app')).toBe(false)
    expect(isSafeExternalUrl('/etc/hosts')).toBe(false)
    expect(isSafeExternalUrl('smb://host/share')).toBe(false)
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeExternalUrl('not a url')).toBe(false)
  })
})
