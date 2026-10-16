import { describe, it, expect } from 'vitest';
import * as path from 'path';
import { isInside, obsidianUri, resolveVaultRoots, sanitizeSubfolder, toIndexPath, toWriteRel } from './vault-roots';

describe('resolveVaultRoots', () => {
  it('defaults to the app vault, where read and write roots are the same', () => {
    const r = resolveVaultRoots(undefined, '/home/u');
    expect(r).toEqual({ mode: 'app', readRoot: '/home/u/.yuri/vault', writeRoot: '/home/u/.yuri/vault', yuriPrefix: '' });
  });

  it('writes in the subfolder of an Obsidian vault and reads the whole vault', () => {
    const r = resolveVaultRoots({ kind: 'obsidian', vaultPath: '/v/Brain', subfolder: 'Yuri' }, '/home/u');
    expect(r.readRoot).toBe('/v/Brain');
    expect(r.writeRoot).toBe('/v/Brain/Yuri');
    expect(r.yuriPrefix).toBe('Yuri/');
    expect(r.vaultPath).toBe('/v/Brain');
  });

  it('falls back to the app vault when the obsidian path is empty', () => {
    expect(resolveVaultRoots({ kind: 'obsidian', vaultPath: ' ', subfolder: 'Yuri' }, '/h').mode).toBe('app');
  });

  it('falls back to the app vault when a hand-edited config has no usable vaultPath', () => {
    expect(resolveVaultRoots({ kind: 'obsidian' } as any, '/h').mode).toBe('app');
    expect(resolveVaultRoots({ kind: 'obsidian', vaultPath: 42 } as any, '/h').mode).toBe('app');
  });
});

describe('sanitizeSubfolder', () => {
  it('keeps one safe segment and defaults to Yuri', () => {
    expect(sanitizeSubfolder(undefined)).toBe('Yuri');
    expect(sanitizeSubfolder('  ')).toBe('Yuri');
    expect(sanitizeSubfolder('AI Memory')).toBe('AI Memory');
    expect(sanitizeSubfolder('../etc')).toBe('etc');
    expect(sanitizeSubfolder('a/b')).toBe('a-b');
    expect(sanitizeSubfolder('.hidden')).toBe('hidden');
  });
});

describe('isInside', () => {
  it('accepts the root and its descendants only', () => {
    expect(isInside('/v', '/v')).toBe(true);
    expect(isInside('/v', '/v/a/b.md')).toBe(true);
    expect(isInside('/v', '/vault/x')).toBe(false);
    expect(isInside('/v', '/v/../etc')).toBe(false);
  });
});

describe('index ⇄ write paths', () => {
  const ob = resolveVaultRoots({ kind: 'obsidian', vaultPath: '/v', subfolder: 'Yuri' }, '/h');
  const app = resolveVaultRoots(undefined, '/h');
  it('prefixes in obsidian mode and is identity in app mode', () => {
    expect(toIndexPath(ob, 'projects/a/a.md')).toBe('Yuri/projects/a/a.md');
    expect(toWriteRel(ob, 'Yuri/projects/a/a.md')).toBe('projects/a/a.md');
    expect(toWriteRel(ob, 'Daily/2026-10-15.md')).toBeUndefined();
    expect(toIndexPath(app, 'projects/a/a.md')).toBe('projects/a/a.md');
    expect(toWriteRel(app, 'projects/a/a.md')).toBe('projects/a/a.md');
  });
});

describe('obsidianUri', () => {
  it('opens an absolute path in obsidian mode only', () => {
    const ob = resolveVaultRoots({ kind: 'obsidian', vaultPath: '/v/My Brain', subfolder: 'Yuri' }, '/h');
    expect(obsidianUri(ob, 'Yuri/a b.md')).toBe(`obsidian://open?path=${encodeURIComponent(path.join('/v/My Brain', 'Yuri/a b.md'))}`);
    expect(obsidianUri(resolveVaultRoots(undefined, '/h'), 'x.md')).toBeUndefined();
  });
});
