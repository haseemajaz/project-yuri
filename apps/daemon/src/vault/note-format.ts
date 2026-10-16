// apps/daemon/src/vault/note-format.ts
//
// Obsidian-compatible markdown: a small, forgiving frontmatter reader (only the
// flat keys and lists she writes — anything fancier in a user's note is ignored,
// never fatal), [[wikilinks]], and Obsidian's link resolution order.

export type Frontmatter = Record<string, string | string[]>;

export interface ParsedNote {
  frontmatter: Frontmatter;
  body: string;
  title: string;
  tags: string[];
  /** Normalized link targets (see normalizeLinkTarget), in order, unique. */
  links: string[];
}

function unquote(s: string): string {
  const t = s.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    // renderValue writes double-quoted values as JSON, so escapes must be decoded too.
    try { return JSON.parse(t) as string; } catch { return t.slice(1, -1); }
  }
  if (t.length >= 2 && t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1);
  return t;
}

/** Splits a flow sequence body on commas that sit outside quotes. */
function splitFlow(inner: string): string[] {
  const items: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote === '"' && c === '\\' && i + 1 < inner.length) { cur += c + inner[++i]; continue; }
    if (quote) { if (c === quote) quote = null; cur += c; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === ',') { items.push(cur); cur = ''; continue; }
    cur += c;
  }
  items.push(cur);
  return items.filter((s) => s.trim()).map(unquote);
}

function parseFrontmatter(block: string): Frontmatter {
  const fm: Frontmatter = {};
  let listKey: string | null = null;
  for (const line of block.split('\n')) {
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) {
      (fm[listKey] as string[]).push(unquote(item[1]));
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) { listKey = null; continue; }
    const [, key, raw] = kv;
    if (raw === '') { fm[key] = []; listKey = key; continue; }
    listKey = null;
    const arr = raw.match(/^\[(.*)\]$/);
    fm[key] = arr ? splitFlow(arr[1]) : unquote(raw);
  }
  return fm;
}

export function normalizeLinkTarget(raw: string): string {
  return raw.split('|')[0].split('#')[0].split('^')[0].trim().replace(/\.md$/i, '').toLowerCase();
}

export function parseNote(md: string, fallbackTitle: string): ParsedNote {
  const text = md.replace(/\r\n/g, '\n');
  let frontmatter: Frontmatter = {};
  let body = text;
  if (text.startsWith('---\n')) {
    const end = text.indexOf('\n---', 4);
    if (end !== -1) {
      frontmatter = parseFrontmatter(text.slice(4, end));
      body = text.slice(end + 4).replace(/^[^\n]*\n/, '');
    }
  }
  const withoutCode = body.replace(/```[\s\S]*?```/g, '');
  const links: string[] = [];
  for (const m of withoutCode.matchAll(/!?\[\[([^\]\n]+)\]\]/g)) {
    const t = normalizeLinkTarget(m[1]);
    if (t && !links.includes(t)) links.push(t);
  }
  const fmTags = frontmatter.tags;
  const tags = Array.isArray(fmTags) ? [...fmTags] : typeof fmTags === 'string' && fmTags ? [fmTags] : [];
  for (const m of withoutCode.matchAll(/(?:^|\s)#([A-Za-z][\w/-]*)/g)) if (!tags.includes(m[1])) tags.push(m[1]);
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const fmTitle = typeof frontmatter.title === 'string' ? frontmatter.title.trim() : '';
  return { frontmatter, body, title: fmTitle || heading || fallbackTitle, tags, links };
}

function renderValue(v: string | string[]): string {
  if (Array.isArray(v)) return `[${v.map((x) => (/[,\[\]"'\n]|^\s|\s$/.test(x) ? JSON.stringify(x) : x)).join(', ')}]`;
  return /^[\[\-#&*!|>'"%@`]|:\s|\n|^\s|\s$/.test(v) ? JSON.stringify(v) : v;
}

export function renderNote(fm: Frontmatter, body: string): string {
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${renderValue(v)}`);
  return `---\n${lines.join('\n')}\n---\n${body}`;
}

/** Obsidian's order: an exact or suffix path match, then the same folder, then the shortest path. */
export function resolveLinkTarget(target: string, fromPath: string, allPaths: string[]): string | undefined {
  return makeLinkResolver(allPaths)(target, fromPath);
}

const dirOf = (p: string) => p.split('/').slice(0, -1).join('/');

/**
 * resolveLinkTarget's rules with the indexes built once: resolving every link of a
 * whole vault by scanning all paths per link took seconds and blocked the daemon.
 */
export function makeLinkResolver(allPaths: string[]): (target: string, fromPath: string) => string | undefined {
  const byFull = new Map<string, string>();
  const byBase = new Map<string, Array<{ path: string; norm: string }>>();
  allPaths.forEach((p) => {
    const norm = p.toLowerCase().replace(/\.md$/, '');
    if (!byFull.has(norm)) byFull.set(norm, p);
    const base = norm.split('/').pop()!;
    let list = byBase.get(base);
    if (!list) byBase.set(base, (list = []));
    list.push({ path: p, norm });
  });
  const shortest = new Map<string, string>();
  const byDir = new Map<string, Map<string, string>>();
  for (const [base, list] of byBase) {
    if (list.length <= 1) continue;
    shortest.set(base, [...list].sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.length - b.path.length)[0].path);
    const dirs = new Map<string, string>();
    for (const m of list) if (!dirs.has(dirOf(m.path))) dirs.set(dirOf(m.path), m.path);
    byDir.set(base, dirs);
  }
  return (target, fromPath) => {
    const t = target.toLowerCase();
    if (t.includes('/')) {
      const exact = byFull.get(t);
      if (exact) return exact;
      return byBase.get(t.split('/').pop()!)?.find((m) => m.norm.endsWith(`/${t}`))?.path;
    }
    const matches = byBase.get(t);
    if (!matches || matches.length <= 1) return matches?.[0]?.path;
    return byDir.get(t)!.get(dirOf(fromPath)) ?? shortest.get(t);
  };
}

export function noteSummary(body: string, max = 200): string {
  const flat = body.split('\n')
    .map((l) => l.replace(/^#+\s*|^\s*[-*]\s+/, '').trim())
    .filter(Boolean)
    .join(' · ');
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
