import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { detectObsidianVaults, moveYuriNotes, obsidianConfigPath } from './obsidian';

describe('obsidianConfigPath', () => {
  it('knows each platform', () => {
    expect(obsidianConfigPath('darwin', '/Users/a', {})).toBe('/Users/a/Library/Application Support/obsidian/obsidian.json');
    expect(obsidianConfigPath('linux', '/home/a', {})).toBe('/home/a/.config/obsidian/obsidian.json');
    expect(obsidianConfigPath('win32', 'C:/U', { APPDATA: 'C:/U/AppData/Roaming' })).toBe(path.join('C:/U/AppData/Roaming', 'obsidian', 'obsidian.json'));
  });
});

describe('detectObsidianVaults', () => {
  it('lists existing vaults and tolerates a missing or broken file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-'));
    const vault = path.join(dir, 'Brain');
    fs.mkdirSync(vault);
    const cfg = path.join(dir, 'obsidian.json');
    fs.writeFileSync(cfg, JSON.stringify({ vaults: { a: { path: vault, open: true }, b: { path: path.join(dir, 'gone') } } }));
    expect(detectObsidianVaults(cfg)).toEqual([{ path: vault, name: 'Brain', open: true }]);
    fs.writeFileSync(cfg, '{not json');
    expect(detectObsidianVaults(cfg)).toEqual([]);
    expect(detectObsidianVaults(path.join(dir, 'none.json'))).toEqual([]);
  });
});

describe('moveYuriNotes', () => {
  it('copies without overwriting, verifies, then removes the old folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-'));
    const from = path.join(dir, 'from');
    const to = path.join(dir, 'to');
    fs.mkdirSync(path.join(from, 'projects', 'a'), { recursive: true });
    fs.writeFileSync(path.join(from, 'projects', 'a', 'a.md'), 'old');
    fs.writeFileSync(path.join(from, 'Yuri.md'), 'hub');
    fs.mkdirSync(to, { recursive: true });
    fs.writeFileSync(path.join(to, 'Yuri.md'), 'theirs');
    expect(moveYuriNotes(from, to)).toEqual({ moved: 1, skipped: 1 });
    expect(fs.readFileSync(path.join(to, 'Yuri.md'), 'utf8')).toBe('theirs');
    expect(fs.readFileSync(path.join(to, 'projects', 'a', 'a.md'), 'utf8')).toBe('old');
    // Skipped files stay put: the destination's copy wins, hers is not destroyed.
    expect(fs.readFileSync(path.join(from, 'Yuri.md'), 'utf8')).toBe('hub');
    expect(fs.existsSync(path.join(from, 'projects'))).toBe(false);
    expect(fs.existsSync(from)).toBe(true);
    expect(moveYuriNotes(path.join(dir, 'nope'), to)).toEqual({ moved: 0, skipped: 0 });
  });

  it('removes the old folder entirely when nothing was skipped', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-'));
    const from = path.join(dir, 'from');
    fs.mkdirSync(path.join(from, 'projects', 'a'), { recursive: true });
    fs.writeFileSync(path.join(from, 'projects', 'a', 'a.md'), 'old');
    expect(moveYuriNotes(from, path.join(dir, 'to'))).toEqual({ moved: 1, skipped: 0 });
    expect(fs.existsSync(from)).toBe(false);
  });
});
