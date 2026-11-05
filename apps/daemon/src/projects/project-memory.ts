// apps/daemon/src/projects/project-memory.ts
//
// Yuri's memory of each code project, kept as notes in the vault. The daemon
// talks to this; this talks to VaultService (files) and the stores (SQLite).

import * as fs from 'fs';
import * as path from 'path';
import type { ProjectRecord, ProjectStore, VaultIndex } from '@yuri/memory-engine';
import type { VaultService } from '../vault/vault-service';
import { renderNote } from '../vault/note-format';
import { buildProjectBlock, detectProjectFacts, editSection, renderProjectHub, type NoteSection } from './project-context';
import { appendLogEntry, cachingEmbed, listBullets, mergeBullets, removeBullets, semanticFilter, touchUpdated, type LogEntry } from '../vault/note-edit';
import { NOTE_TITLES, PROJECT_NOTES, hubRel, noteRel, noteSkeleton } from './project-notes';
import { buildAgentBrief } from './agent-brief';
import { BOOTSTRAP_PROMPT, parseBootstrapAnswer, shouldBootstrap } from './bootstrap';
import type { ProjectNoteUpdate } from '../brain/extract-memory';

export interface ProjectMemoryDeps {
  vault: VaultService;
  projects: ProjectStore;
  index: VaultIndex;
  now?: () => number;
}

/** Bullets a candidate is compared against for near-duplicates (newest active ones). */
const SEMANTIC_COMPARE_LAST = 30;

export class ProjectMemory {
  protected deps: ProjectMemoryDeps;
  private bootstrapping = false;
  /** Bullet vectors by normalized text, kept across conversations (LRU, see cachingEmbed). */
  private embedCache = new Map<string, Float32Array>();

  constructor(deps: ProjectMemoryDeps) {
    this.deps = deps;
  }

  protected now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Seed a new project's notes once (at most daily on failure). `run` executes the
   *  prompt with the user's opencode in the project root and returns its answer. */
  async maybeBootstrap(record: ProjectRecord, run: (prompt: string, cwd: string) => Promise<string>): Promise<'skipped' | 'done' | 'failed'> {
    const fresh = this.deps.projects.get(record.slug) ?? record;
    if (!this.deps.vault.writeAvailable() || !shouldBootstrap({
      hasArchitecture: this.deps.vault.exists(noteRel(record.slug, 'architecture')),
      lastAttemptAt: fresh.bootstrapAttemptedAt, now: this.now(), running: this.bootstrapping,
    })) return 'skipped';
    this.bootstrapping = true;
    this.deps.projects.markBootstrapAttempt(record.slug, this.now());
    try {
      const parsed = parseBootstrapAnswer(await run(BOOTSTRAP_PROMPT, record.rootPath));
      if (!parsed.architecture.length && !parsed.conventions.length) return 'failed';
      // Whatever came back is kept, but without an architecture the study didn't do its job.
      await this.applyNoteUpdates([
        { project: record.slug, note: 'architecture', bullets: parsed.architecture },
        { project: record.slug, note: 'conventions', bullets: parsed.conventions },
        { project: record.slug, note: 'gotchas', bullets: parsed.gotchas },
        { project: record.slug, note: 'invariants', bullets: parsed.keyinvariants },
      ].filter((u) => u.bullets.length), 'bootstrap');
      for (const b of parsed.overview) this.editNote(record, 'overview', b, 'add');
      return parsed.architecture.length ? 'done' : 'failed';
    } finally {
      this.bootstrapping = false;
    }
  }

  appendLog(slug: string, e: LogEntry): void {
    const rel = noteRel(slug, 'log');
    const current = this.deps.vault.read(rel) ?? noteSkeleton(NOTE_TITLES.log, slug, 'log');
    this.deps.vault.write(rel, touchUpdated(appendLogEntry(current, e)));
  }

  editNote(record: ProjectRecord, note: string, text: string, action: 'add' | 'remove'): string {
    const n = note.trim().toLowerCase();
    // The log is written by the daemon when jobs finish; merging bullets into it would corrupt its entries.
    if (n === 'log') return 'Error: the work log is written automatically — pick another note.';
    if (['overview', 'rules', 'tasks', 'notes'].includes(n)) {
      const current = this.hub(record) ?? this.refreshHub(record);
      const { md, changed } = editSection(current, n as NoteSection, text, action);
      if (!changed) return action === 'remove' ? `Nothing in ${n} matched "${text}".` : `Already noted in ${record.name}.`;
      this.deps.vault.write(hubRel(record.slug), touchUpdated(md));
      return `${action === 'remove' ? 'Removed from' : 'Saved to'} ${record.name} ${n}.`;
    }
    const rel = noteRel(record.slug, note);
    if (action === 'remove') {
      const current = this.deps.vault.read(rel);
      const r = current ? removeBullets(current, text) : { md: '', removed: 0 };
      if (!r.removed) return `Nothing in ${note} matched "${text}".`;
      this.deps.vault.write(rel, touchUpdated(r.md));
      return `Removed from ${record.name} ${note}.`;
    }
    const kind = (PROJECT_NOTES as readonly string[]).includes(n) ? n : 'topic';
    const current = this.deps.vault.read(rel) ?? noteSkeleton(kind === 'topic' ? note.trim() : NOTE_TITLES[kind as keyof typeof NOTE_TITLES], record.slug, kind);
    const { md, added } = mergeBullets(current, [text]);
    if (!added.length) return `Already noted in ${record.name}.`;
    this.deps.vault.write(rel, touchUpdated(md));
    return `Saved to ${record.name} ${note}.`;
  }

  hub(record: ProjectRecord): string | undefined {
    return this.deps.vault.read(hubRel(record.slug));
  }

  /** Refresh the hub's detected facts (creating it on first sight). Returns its markdown. */
  refreshHub(record: ProjectRecord): string {
    const existing = this.hub(record);
    const md = renderProjectHub(existing, record, detectProjectFacts(record.rootPath));
    // The `updated:` stamp is new on every render; a refresh that changes nothing
    // else must not rewrite the file (mtime churn in Obsidian, graph broadcasts).
    const stamp = /^updated:.*$/m;
    if (existing !== undefined && existing.replace(stamp, '') === md.replace(stamp, '')) return md;
    if (this.deps.vault.writeAvailable()) {
      this.deps.vault.write(hubRel(record.slug), md);
      this.refreshRootHub();
    }
    return md;
  }

  /** Yuri.md at the vault root: links every project hub, so her notes form one graph
   *  in Obsidian too. Rewritten only when the list of projects changes. */
  refreshRootHub(): void {
    const links = this.deps.projects.list(500).filter((p) => this.deps.vault.exists(hubRel(p.slug)))
      .map((p) => `- [[${p.slug}|${p.name}]]`).sort();
    const md = renderNote({ title: 'Yuri', tags: ['yuri/hub'], kind: 'root' }, `# Yuri's memory\n\n## Projects\n\n${links.join('\n')}\n`);
    if (this.deps.vault.read('Yuri.md') !== md) this.deps.vault.write('Yuri.md', md);
  }

  /** Bullets of one of a project's notes (archive excluded). */
  noteBullets(slug: string, note: string): string[] {
    const md = this.deps.vault.read(noteRel(slug, note));
    return md ? listBullets(md) : [];
  }

  /** Topic notes she has written for a project (titles). */
  topicTitles(slug: string): string[] {
    return this.deps.index.list({ projectSlug: slug, owner: 'yuri' })
      .filter((n) => n.path.includes(`/projects/${slug}/topics/`) || n.path.startsWith(`projects/${slug}/topics/`))
      .map((n) => n.title);
  }

  /** What she already knows about a project, compact, so the extractor adds only what is new. */
  digestForExtract(slug: string): string {
    const lines: string[] = [];
    for (const note of PROJECT_NOTES) {
      const b = this.noteBullets(slug, note);
      if (b.length) lines.push(`${note}: ${b.slice(-25).join(' | ')}`);
    }
    const topics = this.topicTitles(slug);
    if (topics.length) lines.push(`topics: ${topics.join(', ')}`);
    return (lines.join('\n') || '(nothing yet)').slice(0, 3000);
  }

  /** Merge extracted bullets into the notes. Returns how many bullets were added. */
  async applyNoteUpdates(
    updates: ProjectNoteUpdate[], source: string, embed?: (t: string) => Promise<Float32Array | null>,
  ): Promise<number> {
    let total = 0;
    const cached = embed ? cachingEmbed(embed, this.embedCache) : undefined;
    for (const u of updates) {
      // The log is written by the daemon when jobs finish; merging bullets into it would corrupt its entries.
      if (u.note.trim().toLowerCase() === 'log') continue;
      const record = this.deps.projects.get(u.project);
      if (!record) continue;
      const rel = noteRel(record.slug, u.note);
      const kind = (PROJECT_NOTES as readonly string[]).includes(u.note.toLowerCase()) ? u.note.toLowerCase() : 'topic';
      const title = kind === 'topic' ? u.note.trim() : NOTE_TITLES[kind as keyof typeof NOTE_TITLES];
      const current = this.deps.vault.read(rel) ?? noteSkeleton(title, record.slug, kind);
      const fresh = cached ? await semanticFilter(listBullets(current).slice(-SEMANTIC_COMPARE_LAST), u.bullets, cached) : u.bullets;
      const { md, added } = mergeBullets(current, fresh);
      if (!added.length) continue;
      this.deps.vault.write(rel, touchUpdated(md, source));
      total += added.length;
    }
    return total;
  }

  /** Move pre-vault ~/.yuri/projects/<slug>.md files into the vault, once. */
  migrateLegacy(legacyDir: string): number {
    if (!fs.existsSync(legacyDir) || !this.deps.vault.writeAvailable()) return 0;
    let moved = 0;
    for (const file of fs.readdirSync(legacyDir)) {
      if (!file.endsWith('.md')) continue;
      const slug = file.slice(0, -3);
      const record = this.deps.projects.get(slug);
      if (!record || this.deps.vault.exists(hubRel(slug))) continue;
      const legacy = path.join(legacyDir, file);
      const md = renderProjectHub(fs.readFileSync(legacy, 'utf8'), record, detectProjectFacts(record.rootPath));
      this.deps.vault.write(hubRel(slug), md);
      fs.renameSync(legacy, `${legacy}.bak`);
      moved++;
    }
    return moved;
  }

  /** The newest log headings ("2026-10-15 14:02 · claude · ✅ completed — task"), newest first. */
  recentLog(slug: string, n = 3): string[] {
    const md = this.deps.vault.read(noteRel(slug, 'log'));
    if (!md) return [];
    const out: string[] = [];
    const re = /^## (\d{4}-\d{2}-\d{2} [^\n]+)\nTask: ([^\n]+)/gm;
    for (const m of md.matchAll(re)) { out.push(`${m[1]} — ${m[2]}`); if (out.length >= n) break; }
    return out;
  }

  projectBlock(record: ProjectRecord): string {
    return buildProjectBlock(record, {
      hub: this.hub(record),
      conventions: this.noteBullets(record.slug, 'conventions'),
      gotchas: this.noteBullets(record.slug, 'gotchas'),
      decisions: this.noteBullets(record.slug, 'decisions'),
      recentLog: this.recentLog(record.slug),
      topics: this.topicTitles(record.slug),
    });
  }

  private hubSection(record: ProjectRecord, heading: string): string[] {
    const lines = (this.hub(record) ?? '').split('\n');
    const h = lines.findIndex((l) => l.trim() === heading);
    if (h === -1) return [];
    const out: string[] = [];
    for (let i = h + 1; i < lines.length && !lines[i].startsWith('## '); i++) {
      const m = lines[i].match(/^- (.+)$/);
      if (m) out.push(m[1].trim());
    }
    return out;
  }

  /** The compact context a coding agent starts a job with. */
  async briefFor(record: ProjectRecord, task: string): Promise<string> {
    const f = detectProjectFacts(record.rootPath);
    return buildAgentBrief({
      name: record.name,
      facts: [`Root: ${record.rootPath}`, `Stack: ${f.stack.join(', ') || 'unknown'}`, ...(f.packageManager ? [`Package manager: ${f.packageManager}`] : []), ...(f.branch ? [`Branch: ${f.branch}`] : [])],
      rules: this.hubSection(record, '## Key rules'),
      conventions: this.noteBullets(record.slug, 'conventions').slice(-20),
      gotchas: this.noteBullets(record.slug, 'gotchas').slice(-15),
      relevant: await this.deps.vault.rankForTask(task, { projectSlug: record.slug, k: 3 }),
      recentLog: this.recentLog(record.slug, 3),
    });
  }
}
