// apps/daemon/src/vault/vault-roots.ts
//
// Where Yuri's markdown memory lives. Everything that touches the vault asks
// here; nothing else builds vault paths. Index paths are relative to readRoot
// (the whole Obsidian vault, or the app vault); write paths are relative to
// writeRoot (her own folder). In app mode the two coincide.

import * as os from 'os';
import * as path from 'path';
import type { MemoryVault } from '@yuri/shared-types';

export interface VaultRoots {
  mode: 'app' | 'obsidian';
  readRoot: string;
  writeRoot: string;
  /** writeRoot relative to readRoot, with a trailing slash ('' in app mode). */
  yuriPrefix: string;
  vaultPath?: string;
}

export function sanitizeSubfolder(s: string | undefined): string {
  const one = (s ?? '').trim().replace(/[\\/]+/g, '-').replace(/^[.\-\s]+/, '').replace(/\.\./g, '').trim();
  return one || 'Yuri';
}

export function resolveVaultRoots(v: MemoryVault | undefined, home = os.homedir()): VaultRoots {
  if (v?.kind === 'obsidian' && typeof v.vaultPath === 'string' && v.vaultPath.trim()) {
    const vaultPath = path.resolve(v.vaultPath.trim());
    const sub = sanitizeSubfolder(v.subfolder);
    return { mode: 'obsidian', readRoot: vaultPath, writeRoot: path.join(vaultPath, sub), yuriPrefix: `${sub}/`, vaultPath };
  }
  const app = path.join(home, '.yuri', 'vault');
  return { mode: 'app', readRoot: app, writeRoot: app, yuriPrefix: '' };
}

/** Lexical containment — callers that touch the disk also check realpath (VaultService). */
export function isInside(root: string, target: string): boolean {
  const r = path.resolve(root);
  const t = path.resolve(target);
  return t === r || t.startsWith(r + path.sep);
}

export function toIndexPath(roots: VaultRoots, writeRel: string): string {
  return `${roots.yuriPrefix}${writeRel.split(path.sep).join('/')}`;
}

/** The write-relative path of an index path, or undefined when it is not one of hers. */
export function toWriteRel(roots: VaultRoots, indexPath: string): string | undefined {
  if (!roots.yuriPrefix) return indexPath;
  return indexPath.startsWith(roots.yuriPrefix) ? indexPath.slice(roots.yuriPrefix.length) : undefined;
}

export function obsidianUri(roots: VaultRoots, indexPath: string): string | undefined {
  if (roots.mode !== 'obsidian') return undefined;
  return `obsidian://open?path=${encodeURIComponent(path.join(roots.readRoot, indexPath))}`;
}
