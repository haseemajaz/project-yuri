import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { openDb, VaultIndex } from '@yuri/memory-engine';
import { resolveVaultRoots, type VaultRoots } from './vault-roots';
import { VaultService, VaultWriteError } from './vault-service';

let dir: string;
let roots: VaultRoots;
let svc: VaultService;
let changes: number;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
  roots = resolveVaultRoots({ kind: 'obsidian', vaultPath: dir, subfolder: 'Yuri' });
  changes = 0;
  svc = new VaultService({ index: new VaultIndex(openDb(':memory:')), roots: () => roots, onChange: () => { changes++; } });
});

describe('VaultService', () => {
  it('writes inside her folder, indexes it with owner and project, and reads it back', () => {
    svc.write('projects/app-1/conventions.md', '---\ntitle: Conventions\n---\n- use pnpm\n');
    expect(svc.read('projects/app-1/conventions.md')).toContain('use pnpm');
    const hits = svc.search('pnpm');
    expect(hits[0]).toMatchObject({ path: 'Yuri/projects/app-1/conventions.md', owner: 'yuri', projectSlug: 'app-1', title: 'Conventions' });
    expect(changes).toBe(1);
  });

  it('refuses paths that escape her folder, including via a symlink', () => {
    expect(() => svc.write('../outside.md', 'x')).toThrow(VaultWriteError);
    expect(() => svc.write('/etc/passwd', 'x')).toThrow(VaultWriteError);
    fs.mkdirSync(path.join(dir, 'Yuri'), { recursive: true });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'out-'));
    fs.symlinkSync(outside, path.join(dir, 'Yuri', 'link'));
    expect(() => svc.write('link/x.md', 'x')).toThrow(VaultWriteError);
    expect(svc.remove('../x.md')).toBe(false);
    expect(svc.readIndexed('../../etc/hosts')).toBeUndefined();
  });

  it('rescans: indexes user notes, skips dot-folders, re-indexes only changed files, drops deleted ones', () => {
    fs.mkdirSync(path.join(dir, 'Daily'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.obsidian'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Daily', 'a.md'), '# Standup\nworked on [[Yuri]]');
    fs.writeFileSync(path.join(dir, '.obsidian', 'x.md'), 'ignored');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not markdown');
    expect(svc.rescan()).toEqual({ changed: 1, removed: 0 });
    expect(svc.search('standup')[0]).toMatchObject({ owner: 'user', projectSlug: null, title: 'Standup' });
    expect(svc.rescan()).toEqual({ changed: 0, removed: 0 });
    fs.rmSync(path.join(dir, 'Daily', 'a.md'));
    expect(svc.rescan()).toEqual({ changed: 0, removed: 1 });
  });

  it('rescan skips files whose mtime and size are unchanged without reading them, and re-indexes a touched one', () => {
    const f = path.join(dir, 'a.md');
    fs.writeFileSync(f, '# One\nalpha');
    const old = new Date('2026-01-01T00:00:00Z');
    fs.utimesSync(f, old, old);
    expect(svc.rescan()).toEqual({ changed: 1, removed: 0 });
    // Same size, same mtime, different bytes: only a read would notice, and it must not happen.
    fs.writeFileSync(f, '# One\nbravo');
    fs.utimesSync(f, old, old);
    expect(svc.rescan()).toEqual({ changed: 0, removed: 0 });
    expect(svc.search('alpha')).toHaveLength(1);
    expect(svc.search('bravo')).toHaveLength(0);
    const later = new Date('2026-02-01T00:00:00Z');
    fs.utimesSync(f, later, later);
    expect(svc.rescan()).toEqual({ changed: 1, removed: 0 });
    expect(svc.search('bravo')).toHaveLength(1);
  });

  it('readIndexed only returns indexed, visible .md regular files', () => {
    fs.mkdirSync(path.join(dir, '.obsidian', 'plugins', 'p'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.obsidian', 'plugins', 'p', 'data.json'), '{"token":"secret"}');
    fs.writeFileSync(path.join(dir, '.obsidian', 'x.md'), 'hidden');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not markdown');
    fs.mkdirSync(path.join(dir, 'Folder.md'));
    fs.writeFileSync(path.join(dir, 'indexed.md'), '# Indexed');
    svc.rescan();
    fs.writeFileSync(path.join(dir, 'late.md'), '# Not yet indexed');
    expect(svc.readIndexed('.obsidian/plugins/p/data.json')).toBeUndefined();
    expect(svc.readIndexed('.obsidian/x.md')).toBeUndefined();
    expect(svc.readIndexed('notes.txt')).toBeUndefined();
    expect(svc.readIndexed('Folder.md')).toBeUndefined();
    expect(svc.readIndexed('late.md')).toBeUndefined();
    expect(svc.readIndexed('indexed.md')).toBe('# Indexed');
  });

  it('a missing vault folder makes writes unavailable instead of creating it', () => {
    roots = resolveVaultRoots({ kind: 'obsidian', vaultPath: path.join(dir, 'gone'), subfolder: 'Yuri' });
    expect(svc.writeAvailable()).toBe(false);
    expect(() => svc.write('a.md', 'x')).toThrow(VaultWriteError);
    expect(svc.rescan()).toEqual({ changed: 0, removed: 0 });
  });

  it('embeds pending notes through the injected embedder', async () => {
    const embedded: string[] = [];
    svc = new VaultService({
      index: new VaultIndex(openDb(':memory:')), roots: () => roots,
      embed: async (t) => { embedded.push(t); return new Float32Array([1, 2]); },
    });
    svc.write('a.md', '# A\nbody');
    expect(await svc.embedPending(10)).toBe(1);
    expect(await svc.embedPending(10)).toBe(0);
    expect(embedded[0]).toContain('body');
  });
});

describe('rankForTask', () => {
  it('ranks by embedding when available and falls back to FTS', async () => {
    const vecs: Record<string, number[]> = { auth: [1, 0], db: [0, 1] };
    const embed = async (t: string) => { const k = Object.keys(vecs).find((x) => t.toLowerCase().includes(x)); return k ? new Float32Array(vecs[k]) : null; };
    svc = new VaultService({ index: new VaultIndex(openDb(':memory:')), roots: () => roots, embed });
    svc.write('projects/p/topics/auth.md', '# Auth\nlogin tokens');
    svc.write('projects/p/topics/db.md', '# DB\nsqlite schema');
    await svc.embedPending(10);
    expect((await svc.rankForTask('fix the auth bug', { projectSlug: 'p', k: 1 }))[0].title).toBe('Auth');
    expect((await svc.rankForTask('sqlite schema change', { projectSlug: 'p', k: 1 }))[0].title).toBe('DB');
  });
});
