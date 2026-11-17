import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clipSlug, clipPath, staleClipDays, saveClip } from './voice-clips';

describe('voice clips', () => {
  it('slugs names so they cannot leave the folder', () => {
    expect(clipSlug('Ritu')).toBe('ritu');
    expect(clipSlug('../../etc/passwd')).toBe('etc-passwd');
    expect(clipSlug(null)).toBe('unknown');
    expect(clipSlug('…')).toBe('unknown');
  });

  it('names a clip by local day, time, decision and guess', () => {
    const { dir, file } = clipPath('/r', new Date(2026, 10, 17, 9, 5, 7), 'match', 'Ritu');
    expect(dir).toBe(path.join('/r', '2026-11-17'));
    expect(file).toBe(path.join('/r', '2026-11-17', '090507-match-ritu.wav'));
  });

  it('finds only day folders past the keep window', () => {
    const now = new Date(2026, 10, 17, 12);
    expect(staleClipDays(['2026-11-02', '2026-11-03', '2026-11-17', 'sorted', '.DS_Store'], now, 14)).toEqual(['2026-11-02']);
  });

  it('writes 0600 files, never overwrites, and prunes old days', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clips-'));
    fs.mkdirSync(path.join(root, '2026-01-01'));
    const at = new Date(2026, 10, 17, 9, 0, 0);
    const a = saveClip(root, Buffer.from('a'), at, 'match', 'Ritu')!;
    const b = saveClip(root, Buffer.from('b'), at, 'match', 'Ritu')!;
    expect(a).not.toBe(b);
    expect(fs.statSync(a).mode & 0o777).toBe(0o600);
    expect(fs.existsSync(path.join(root, '2026-01-01'))).toBe(false);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
