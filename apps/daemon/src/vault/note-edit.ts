// apps/daemon/src/vault/note-edit.ts
//
// Editing her notes without trampling the user's: new bullets go just above
// "## Archive" (or at the end), everything else in the file is left as written.

import { cosineSim } from '@yuri/memory-engine';
import { parseNote, renderNote } from './note-format';

const ARCHIVE = '## Archive';

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The frontmatter block is kept as raw text and re-emitted untouched: users hand-edit it
 * (nested maps, `key: |` blocks, comments) and a parse/render round-trip would rewrite it.
 * A block only counts when a closing `---` line exists.
 */
function split(md: string): { raw: string; body: string } {
  const text = md.replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return { raw: '', body: text };
  const close = /\n---[ \t]*(?:\n|$)/.exec(text.slice(3));
  if (!close) return { raw: '', body: text };
  const end = 3 + close.index + close[0].length;
  const raw = text.slice(0, end).replace(/\n?$/, '\n');
  return { raw, body: text.slice(end) };
}

const join = (raw: string, body: string): string => raw + body;

export function listBullets(md: string, opts: { includeArchive?: boolean } = {}): string[] {
  const { body } = split(md);
  const out: string[] = [];
  let archived = false;
  for (const line of body.split('\n')) {
    if (line.trim() === ARCHIVE) { archived = true; continue; }
    if (archived && !opts.includeArchive) continue;
    const m = line.match(/^- (.+)$/);
    if (m) out.push(m[1].trim());
  }
  return out;
}

export function mergeBullets(md: string, bullets: string[], cap = 60): { md: string; added: string[] } {
  const { raw, body } = split(md);
  const known = new Set(listBullets(md, { includeArchive: true }).map(norm));
  const added: string[] = [];
  for (const b of bullets) {
    const text = b.replace(/\s+/g, ' ').trim().replace(/^[-*]\s+/, '');
    if (!text || known.has(norm(text))) continue;
    known.add(norm(text));
    added.push(text);
  }
  if (!added.length) return { md, added };

  const lines = body.replace(/\s+$/, '').split('\n');
  const archiveAt = lines.findIndex((l) => l.trim() === ARCHIVE);
  const activeEnd = archiveAt === -1 ? lines.length : archiveAt;
  const active = lines.slice(0, activeEnd);
  while (active.length && !active[active.length - 1].trim()) active.pop();
  active.push(...added.map((a) => `- ${a}`));
  const archive = archiveAt === -1 ? [] : lines.slice(archiveAt + 1).filter((l) => l.trim());

  // A bullet travels with its indented continuation/sub-bullet lines.
  const unitEnd = (i: number): number => {
    let end = i + 1;
    for (let j = i + 1; j < active.length; j++) {
      if (/^\s+\S/.test(active[j])) end = j + 1;
      else if (active[j].trim()) break;
    }
    return end;
  };
  const bulletIdx = active.map((l, i) => (/^- /.test(l) ? i : -1)).filter((i) => i >= 0);
  const overflow = bulletIdx.length - cap;
  if (overflow > 0) {
    const drop = new Set<number>();
    const moved: string[] = [];
    for (const i of bulletIdx.slice(0, overflow)) {
      for (let j = i; j < unitEnd(i); j++) { drop.add(j); if (active[j].trim()) moved.push(active[j]); }
    }
    archive.unshift(...moved);
    for (let i = active.length - 1; i >= 0; i--) if (drop.has(i)) active.splice(i, 1);
  }
  const outBody = [...active, ...(archive.length ? ['', ARCHIVE, '', ...archive] : [])].join('\n') + '\n';
  return { md: join(raw, outBody), added };
}

export function removeBullets(md: string, needle: string): { md: string; removed: number } {
  const n = needle.toLowerCase().trim();
  if (!n) return { md, removed: 0 };
  const { raw, body } = split(md);
  const lines = body.split('\n');
  const kept = lines.filter((l) => !(/^- /.test(l) && l.toLowerCase().includes(n)));
  return { md: join(raw, kept.join('\n')), removed: lines.length - kept.length };
}

export interface LogEntry {
  at: Date;
  agent: string;
  status: string;
  task: string;
  outcome?: string;
  files?: string[];
}

const ICON: Record<string, string> = { completed: '✅', failed: '❌', cancelled: '⏹' };

export function appendLogEntry(md: string, e: LogEntry, keep = 30): string {
  const { raw, body } = split(md);
  const iso = e.at.toISOString();
  const heading = `## ${iso.slice(0, 10)} ${iso.slice(11, 16)} · ${e.agent} · ${ICON[e.status] ?? '•'} ${e.status}`;
  const entry = [
    heading,
    `Task: ${e.task.split('\n')[0].slice(0, 200)}`,
    ...(e.outcome ? [`Outcome: ${e.outcome.replace(/\s+/g, ' ').slice(0, 400)}`] : []),
    ...(e.files?.length ? [`Files: ${e.files.slice(0, 15).join(', ')}`] : []),
  ].join('\n');

  const lines = body.split('\n');
  const firstSection = lines.findIndex((l) => l.startsWith('## '));
  const head = (firstSection === -1 ? lines : lines.slice(0, firstSection)).join('\n').replace(/\s+$/, '');
  const rest = firstSection === -1 ? '' : lines.slice(firstSection).join('\n');
  const sections = rest.split(/\n(?=## )/).map((s) => s.replace(/\s+$/, '')).filter(Boolean);
  const earlierIdx = sections.findIndex((s) => s.startsWith('## Earlier'));
  const earlier = earlierIdx === -1 ? '' : sections.splice(earlierIdx, 1)[0];
  // Only dated headings are log entries; hand-added sections are kept and never count toward `keep`.
  const isEntry = (s: string) => /^## \d{4}-\d{2}-\d{2} /.test(s);
  const others = sections.filter((s) => !isEntry(s));
  const entries = [entry, ...sections.filter(isEntry)];

  const counts = new Map<string, number>();
  for (const l of earlier.split('\n')) {
    const m = l.match(/^- (\d{4}-\d{2}): (\d+) entr/);
    if (m) counts.set(m[1], Number(m[2]));
  }
  for (const old of entries.splice(keep)) {
    const month = old.match(/^## (\d{4}-\d{2})/)?.[1];
    if (month) counts.set(month, (counts.get(month) ?? 0) + 1);
  }
  const earlierOut = counts.size
    ? `## Earlier\n${[...counts].sort().reverse().map(([m, n]) => `- ${m}: ${n} ${n === 1 ? 'entry' : 'entries'}`).join('\n')}`
    : '';
  return join(raw, [head, ...entries, ...others, ...(earlierOut ? [earlierOut] : [])].join('\n\n') + '\n');
}

export async function semanticFilter(
  existing: string[], candidates: string[], embed: (t: string) => Promise<Float32Array | null>, threshold = 0.9,
): Promise<string[]> {
  if (!existing.length || !candidates.length) return candidates;
  // Sequential on purpose: a burst of parallel calls trips the embedding rate limit.
  const ex: Float32Array[] = [];
  for (const e of existing) {
    const v = await embed(e);
    if (v) ex.push(v);
  }
  if (!ex.length) return candidates;
  const out: string[] = [];
  for (const c of candidates) {
    const v = await embed(c);
    if (!v || !ex.some((e) => cosineSim(e, v) >= threshold)) out.push(c);
  }
  return out;
}

/** Wraps an embedder with a small LRU keyed by normalized text, so the same bullets
 *  aren't re-embedded on every conversation end. Failures (null) are not cached. */
export function cachingEmbed(
  embed: (t: string) => Promise<Float32Array | null>, cache: Map<string, Float32Array>, cap = 2000,
): (t: string) => Promise<Float32Array | null> {
  return async (t) => {
    const key = t.trim().toLowerCase().replace(/\s+/g, ' ');
    const hit = cache.get(key);
    if (hit) { cache.delete(key); cache.set(key, hit); return hit; }
    const v = await embed(t);
    if (v) {
      cache.set(key, v);
      while (cache.size > cap) cache.delete(cache.keys().next().value!);
    }
    return v;
  };
}

export function touchUpdated(md: string, source?: string): string {
  const { raw, body } = split(md);
  if (!raw) return md;
  const lines = raw.replace(/\n$/, '').split('\n'); // first and last are the `---` fences
  const set = (key: string, value: string) => {
    const at = lines.findIndex((l, i) => i > 0 && i < lines.length - 1 && l.startsWith(`${key}:`));
    if (at === -1) { lines.splice(lines.length - 1, 0, `${key}: ${value}`); return; }
    let end = at + 1; // also swallow a block-list value's `  - x` lines
    while (end < lines.length - 1 && /^\s+\S/.test(lines[end])) end++;
    lines.splice(at, end - at, `${key}: ${value}`);
  };
  set('updated', new Date().toISOString());
  const current = parseNote(md, '').frontmatter.sources;
  const sources = Array.isArray(current) ? [...current] : [];
  if (source && !sources.includes(source)) {
    sources.push(source);
    const line = renderNote({ sources: sources.slice(-20) }, '').split('\n')[1];
    set('sources', line.slice('sources: '.length));
  }
  return join(lines.join('\n') + '\n', body);
}
