// apps/daemon/src/vault/obsidian.ts
//
// Obsidian integration is file-based: a vault is a folder, and Obsidian lists the
// ones it knows in its own obsidian.json. Nothing here needs Obsidian running.

import * as fs from 'fs';
import * as path from 'path';

export function obsidianConfigPath(platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>): string {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'obsidian', 'obsidian.json');
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'obsidian', 'obsidian.json');
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'obsidian', 'obsidian.json');
}

export function detectObsidianVaults(configPath: string): Array<{ path: string; name: string; open: boolean }> {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return Object.values<any>(raw?.vaults ?? {})
      .filter((v) => typeof v?.path === 'string' && fs.existsSync(v.path))
      .map((v) => ({ path: v.path, name: path.basename(v.path), open: v.open === true }));
  } catch {
    return [];
  }
}

/** Move her notes to a new root: copy (never overwriting the user's files), verify, then delete each copied source. Skipped files stay in fromRoot. */
export function moveYuriNotes(fromRoot: string, toRoot: string): { moved: number; skipped: number } {
  if (!fs.existsSync(fromRoot)) return { moved: 0, skipped: 0 };
  let moved = 0;
  let skipped = 0;
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(fromRoot, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) { walk(r); continue; }
      if (!e.isFile()) continue;
      const dest = path.join(toRoot, r);
      if (fs.existsSync(dest)) { skipped++; continue; }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(fromRoot, r), dest);
      if (fs.statSync(dest).size !== fs.statSync(path.join(fromRoot, r)).size) throw new Error(`Copy of ${r} did not verify`);
      fs.rmSync(path.join(fromRoot, r));
      moved++;
    }
  };
  walk('');
  // Bottom-up, so a directory is only removed once everything in it has moved.
  const prune = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) prune(path.join(dir, e.name));
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  };
  prune(fromRoot);
  return { moved, skipped };
}
