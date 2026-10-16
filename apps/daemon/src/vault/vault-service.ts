// apps/daemon/src/vault/vault-service.ts
//
// The only thing that touches the vault on disk. Writes and deletes are confined
// to Yuri's own folder (writeRoot), checked against realpath so neither `..` nor
// a symlink can carry them out of it; reads may range over the whole readRoot.
// The SQLite index is derived: rescan() reconciles it with the files by hash.

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { cosineSim, type VaultIndex, type VaultSearchHit } from '@yuri/memory-engine';
import { noteSummary, parseNote } from './note-format';
import { isInside, toIndexPath, toWriteRel, type VaultRoots } from './vault-roots';

export class VaultWriteError extends Error {}

const MAX_NOTE_BYTES = 2_000_000;

export interface VaultServiceOptions {
  index: VaultIndex;
  roots: () => VaultRoots;
  embed?: (text: string) => Promise<Float32Array | null>;
  onChange?: () => void;
  projectSlugOf?: (indexPath: string) => string | null;
}

/** The deepest existing ancestor's realpath, joined with the rest — so a not-yet-created
 *  file still resolves through any symlinked parent folder. */
function realResolve(p: string): string {
  let cur = path.resolve(p);
  const rest: string[] = [];
  while (!fs.existsSync(cur)) {
    rest.unshift(path.basename(cur));
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return path.join(fs.realpathSync(cur), ...rest);
}

export class VaultService {
  private opts: VaultServiceOptions;

  constructor(opts: VaultServiceOptions) {
    this.opts = opts;
  }

  roots(): VaultRoots {
    return this.opts.roots();
  }

  /** Obsidian mode needs the vault folder to exist — never create someone's vault for them. */
  writeAvailable(): boolean {
    const r = this.roots();
    return r.mode === 'app' || fs.existsSync(r.readRoot);
  }

  private projectSlugOf(indexPath: string): string | null {
    if (this.opts.projectSlugOf) return this.opts.projectSlugOf(indexPath);
    const rel = toWriteRel(this.roots(), indexPath);
    const m = rel?.match(/^projects\/([^/]+)\//);
    return m ? m[1] : null;
  }

  /** Absolute path for a write-relative path, or null when it would leave writeRoot. */
  private safeWritePath(writeRel: string): string | null {
    const r = this.roots();
    if (path.isAbsolute(writeRel)) return null;
    const abs = path.resolve(r.writeRoot, writeRel);
    if (!isInside(r.writeRoot, abs)) return null;
    if (fs.existsSync(r.writeRoot) && !isInside(fs.realpathSync(r.writeRoot), realResolve(abs))) return null;
    return abs;
  }

  private safeReadPath(indexPath: string): string | null {
    const r = this.roots();
    if (path.isAbsolute(indexPath)) return null;
    const abs = path.resolve(r.readRoot, indexPath);
    if (!isInside(r.readRoot, abs) || !fs.existsSync(abs)) return null;
    return isInside(fs.realpathSync(r.readRoot), fs.realpathSync(abs)) ? abs : null;
  }

  exists(writeRel: string): boolean {
    const abs = this.safeWritePath(writeRel);
    return !!abs && fs.existsSync(abs);
  }

  read(writeRel: string): string | undefined {
    const abs = this.safeWritePath(writeRel);
    if (!abs || !fs.existsSync(abs)) return undefined;
    return fs.readFileSync(abs, 'utf8');
  }

  /** A note the index knows about. Backs model-callable reads, so nothing else under
   *  readRoot (dot-folders like .obsidian with plugin tokens, non-markdown, folders) is reachable. */
  readIndexed(indexPath: string): string | undefined {
    if (!indexPath.toLowerCase().endsWith('.md')) return undefined;
    if (indexPath.split(/[\\/]/).some((seg) => seg.startsWith('.'))) return undefined;
    if (!this.opts.index.get(indexPath)) return undefined;
    const abs = this.safeReadPath(indexPath);
    if (!abs || !fs.statSync(abs).isFile()) return undefined;
    return fs.readFileSync(abs, 'utf8');
  }

  write(writeRel: string, content: string): void {
    if (!this.writeAvailable()) throw new VaultWriteError(`Memory vault not found at ${this.roots().readRoot}`);
    const abs = this.safeWritePath(writeRel);
    if (!abs) throw new VaultWriteError(`Refused to write outside Yuri's vault folder: ${writeRel}`);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, abs);
    this.reindex(writeRel);
    this.opts.onChange?.();
  }

  remove(writeRel: string): boolean {
    const abs = this.safeWritePath(writeRel);
    if (!abs || !fs.existsSync(abs)) return false;
    fs.rmSync(abs);
    this.opts.index.remove(toIndexPath(this.roots(), writeRel));
    this.opts.onChange?.();
    return true;
  }

  /** Re-read one of her notes into the index. */
  reindex(writeRel: string): void {
    const r = this.roots();
    const abs = this.safeWritePath(writeRel);
    if (!abs || !fs.existsSync(abs)) return;
    this.indexFile(toIndexPath(r, writeRel), abs, fs.readFileSync(abs, 'utf8'));
  }

  private indexFile(indexPath: string, abs: string, md: string, stat: fs.Stats = fs.statSync(abs)): void {
    const parsed = parseNote(md, path.basename(abs, '.md'));
    const kind = typeof parsed.frontmatter.kind === 'string' ? parsed.frontmatter.kind : null;
    this.opts.index.upsert({
      path: indexPath,
      owner: toWriteRel(this.roots(), indexPath) !== undefined ? 'yuri' : 'user',
      projectSlug: this.projectSlugOf(indexPath),
      title: parsed.title,
      kind,
      tags: parsed.tags,
      updatedAt: Math.round(stat.mtimeMs),
      hash: crypto.createHash('sha1').update(md).digest('hex'),
      summary: noteSummary(parsed.body),
      body: parsed.body,
      links: parsed.links,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    });
  }

  /** Reconcile the index with the files on disk. Cheap when little changed: a file whose
   *  mtime and size match the index is not even read; otherwise the hash decides. */
  rescan(): { changed: number; removed: number } {
    const r = this.roots();
    if (!fs.existsSync(r.readRoot)) return { changed: 0, removed: 0 };
    const known = this.opts.index.hashes();
    const stats = this.opts.index.fileStats();
    const seen = new Set<string>();
    let changed = 0;
    const walk = (absDir: string) => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const abs = path.join(absDir, e.name);
        if (e.isDirectory()) { walk(abs); continue; }
        if (!e.isFile() || !e.name.toLowerCase().endsWith('.md')) continue;
        const indexPath = path.relative(r.readRoot, abs).split(path.sep).join('/');
        seen.add(indexPath);
        try {
          const stat = fs.statSync(abs);
          if (stat.size > MAX_NOTE_BYTES) continue;
          const prev = stats.get(indexPath);
          if (prev && known.has(indexPath) && prev.mtimeMs === stat.mtimeMs && prev.size === stat.size) continue;
          const md = fs.readFileSync(abs, 'utf8');
          const hash = crypto.createHash('sha1').update(md).digest('hex');
          if (known.get(indexPath) === hash) { this.opts.index.setFileStats(indexPath, stat.mtimeMs, stat.size); continue; }
          this.indexFile(indexPath, abs, md, stat);
          changed++;
        } catch (err) {
          console.error(`[YURI:vault] Could not index ${indexPath}:`, err);
        }
      }
    };
    walk(r.readRoot);
    let removed = 0;
    for (const p of known.keys()) {
      if (!seen.has(p)) { this.opts.index.remove(p); removed++; }
    }
    if (changed || removed) this.opts.onChange?.();
    return { changed, removed };
  }

  search(query: string, opts: { projectSlug?: string; owner?: 'yuri' | 'user'; k?: number } = {}): VaultSearchHit[] {
    return this.opts.index.search(query, opts.k ?? 8, { projectSlug: opts.projectSlug, owner: opts.owner });
  }

  /** Embed up to `limit` notes whose content changed. Stops at the first failure
   *  (usually quota) and returns how many were embedded. */
  /** The notes most relevant to a task: hers for the project plus the user's, by embedding
   *  (one call) when it works, else by keyword. Never throws. */
  async rankForTask(task: string, opts: { projectSlug?: string; k?: number } = {}): Promise<Array<{ title: string; path: string; excerpt: string }>> {
    const k = opts.k ?? 3;
    const out = new Map<string, { title: string; path: string; excerpt: string }>();
    try {
      const vec = this.opts.embed ? await this.opts.embed(task) : null;
      if (vec) {
        const pool = [
          ...this.opts.index.embeddings({ projectSlug: opts.projectSlug, owner: 'yuri' }),
          ...this.opts.index.embeddings({ owner: 'user' }),
        ];
        const top = pool.map((e) => ({ path: e.path, score: cosineSim(e.vec, vec) })).filter((e) => e.score > 0.5).sort((a, b) => b.score - a.score).slice(0, k);
        for (const { path: p } of top) {
          const n = this.opts.index.get(p);
          if (n) out.set(p, { title: n.title, path: p, excerpt: n.summary });
        }
      }
    } catch (err) {
      console.error('[YURI:vault] rank by embedding failed:', err);
    }
    if (out.size < k) {
      try {
        const hits = [
          ...this.opts.index.search(task, k, { projectSlug: opts.projectSlug, owner: 'yuri' }),
          ...this.opts.index.search(task, k, { owner: 'user' }),
        ];
        for (const h of hits) {
          if (out.size >= k) break;
          if (!out.has(h.path)) out.set(h.path, { title: h.title, path: h.path, excerpt: h.snippet || h.summary });
        }
      } catch (err) {
        console.error('[YURI:vault] rank by keyword failed:', err);
      }
    }
    return [...out.values()];
  }

  async embedPending(limit: number, owner?: 'yuri' | 'user'): Promise<number> {
    if (!this.opts.embed) return 0;
    let n = 0;
    for (const p of this.opts.index.pendingEmbeddings(limit, owner)) {
      const vec = await this.opts.embed(p.text);
      if (!vec) break;
      this.opts.index.setEmbedding(p.path, p.hash, vec);
      n++;
    }
    return n;
  }
}
