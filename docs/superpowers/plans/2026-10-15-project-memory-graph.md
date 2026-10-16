# Project Memory Vault, Obsidian Integration & 3D Memory Graph — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Yuri a per-project markdown memory she builds herself (in `~/.yuri/vault` or a connected Obsidian vault), feed it to her voice session and — compacted — to every coding agent, and show all her memory as a 3D graph with a markdown side panel.

**Architecture:** Markdown files are the source of truth; a derived SQLite index (`VaultIndex`, memory-engine) makes them searchable and graphable. The daemon owns all file I/O through one guarded `VaultService` and one domain class `ProjectMemory` (hub, notes, log, brief, bootstrap). The renderer gets a graph payload over the existing WebSocket and renders it with `3d-force-graph`, with `react-markdown` in a new `SidePanel`.

**Tech Stack:** TypeScript, better-sqlite3 (FTS5), vitest, React 19 + zustand, Electron 35, `3d-force-graph@1.80.1` (three.js `0.186.1`), `react-markdown@10.1.0`, `remark-gfm@4.0.1`.

**Spec:** `docs/superpowers/specs/2026-10-15-project-memory-graph-design.md`

## Global Constraints

- **Never `git commit` / `git push`** (CLAUDE.md §1.2): the maintainer commits manually. Each task ends with a verification step instead of a commit step.
- **Verify before claiming done** (CLAUDE.md §1.1): run `typecheck` → `test` → `build` for every package a task touches, and show the output.
  - For desktop-ui, use its `typecheck` script, never bare `tsc --noEmit`.
- **Rebuild a workspace package after editing it** (CLAUDE.md §1.3): `pnpm --filter @yuri/memory-engine build` and `pnpm --filter @yuri/shared-types build` before the daemon will see the changes.
- **New dependencies are pinned exactly**, with no `^` or `~`:
  - `3d-force-graph@1.80.1`
  - `three@0.186.1`
  - `@types/three@0.186.0`
  - `react-markdown@10.1.0`
  - `remark-gfm@4.0.1`
- **No new per-utterance or per-frame Gemini calls** (CLAUDE.md §6).
  - Project notes ride on the existing single extract call.
  - Embeddings use the separate `gemini-embedding-001` bucket. The user-note backfill is capped by `vaultEmbedDailyCap` (default **300**).
- **Write guard:** Yuri writes and deletes only inside `writeRoot`. Every path is checked with `realpath`, so `..` and symlinks can't escape.
- **App vault root:** `~/.yuri/vault/`.
- **Obsidian write root:** `<vaultPath>/<subfolder>/`, with subfolder default **`Yuri`**.
- **Limits:**
  - Per-note bullet cap **60**, with overflow moving to `## Archive`.
  - `log.md` keeps **30** entries.
  - Prompt project block cap **4000** chars.
  - Agent brief budget **6000** chars.
  - Graph shows the last **50** conversations.
  - Graph hard cap **3000** nodes.
  - `similar` link threshold cosine **≥ 0.8**, **2** neighbours.
  - `read_note` truncates at **8000** chars.
  - `search_notes` returns the top **8**.
- **Bootstrap:** at most once per project per day.
- **`memory_graph_changed`:** debounced **2 s**.
- **Errors** go through `activityLog.record({ kind: 'error', status: 'failed', ... })`, de-duped (CLAUDE.md §7).
- **WS messages** are handled on BOTH sides (CLAUDE.md §4).
- **Migrations** use `CREATE TABLE IF NOT EXISTS` / `addColumnIfMissing` (CLAUDE.md §9).

## Deviations from the spec (decided while planning, from reading the code)

1. **`think` keeps `cwd = ~/.yuri/workspace`.**
   - **Why:** `opencode-brain.ts` `defaultThinkDir()` exists precisely because running opencode inside a large repo makes it index the whole project and stall. `consultViaSdk` also caps each attempt at 35 s.
   - **What changes:** `think` gets the project brief in its context, not a new cwd. Spec §4.3 is updated accordingly.
2. **Bootstrap calls `opencodeBrain.runJob()` directly** instead of `jobManager.dispatch()`.
   - **Why:** `runJob` resolves to the final assistant text, which is exactly what the parser needs.
   - **Effect:** the run doesn't appear as a user job tab in the dock. It is still recorded in the activity log.
3. **Graph nodes are three.js spheres** (`3d-force-graph` defaults with per-type colour and opacity), not custom glow sprites. The visual polish can be layered on later.
4. **`similar` links are computed only among memories and Yuri's own notes.** The user's notes are excluded, because O(n²) over a whole vault is too slow.
5. **A missing Obsidian vault pauses reads and writes; it does not fall back to the app vault.** Silently reading `~/.yuri/vault` would show stale notes as current. Instead, the error toast names the path, and the existing SQLite index keeps serving search until the vault is reconnected.

## Review Focus

| Input | Expected behaviour | Pinned in |
|---|---|---|
| An Obsidian vault with odd notes: no frontmatter, malformed YAML, CRLF line endings, `[[link\|alias]]`, `[[note#heading]]`, files in `.obsidian/` and `.trash/` | Indexing never throws, dot-folders are skipped, and titles fall back to the first `# ` heading, then the filename | Task 2, Task 4 |
| A path from the model or the renderer that tries to escape: `../../.ssh/x`, an absolute path, a symlink inside the vault pointing out | `VaultService.write` / `remove` / `read` refuse it; main's `open-memory-path` refuses it | Task 4, Task 20 |
| The configured Obsidian vault folder was moved or deleted | Reads fall back to the app vault, writes pause, and one error toast names the path. Nothing crashes at daemon startup | Task 6 |
| A user hand-edits a Yuri note (removes the frontmatter, reorders bullets, adds headings) | The next merge keeps their content, adds new bullets above `## Archive`, and recreates the frontmatter | Task 8 |
| A project directory name with spaces or unicode, and two projects whose notes are both named `architecture` | Slugs are file-safe (`projectSlug`), and `[[architecture]]` resolves to the note in the same project folder | Task 2, Task 5 |

---

## File Structure

**memory-engine (`packages/memory-engine/src/`)**
- `db.ts` (modify): new tables, plus the `projects.bootstrap_attempted_at` column.
- `vault-index.ts` (create): the `VaultIndex` store, a derived index over vault notes, plus `conversation_projects` and the embedding budget.
- `vault-index.test.ts` (create)
- `project-store.ts` (modify): `bootstrapAttemptedAt` and `markBootstrapAttempt`.
- `persistent-store.ts` (modify): an `embeddings()` accessor.
- `conversation-store.ts` (modify): export `toFtsQuery`; add `conversationPersons`.
- `index.ts` (modify): exports.

**shared-types (`packages/shared-types/src/config.ts`)** (modify): the `MemoryVault` type, plus `YuriConfig.memoryVault` and `vaultEmbedDailyCap`.

**daemon (`apps/daemon/src/`)**
- `config.ts` (modify): load `memoryVault` and `vaultEmbedDailyCap`.
- `vault/vault-roots.ts` (create): the root resolver, `isInside` and `obsidianUri`.
- `vault/note-format.ts` (create): frontmatter, wikilinks, link resolution, rendering.
- `vault/note-edit.ts` (create): `mergeBullets`, `removeBullets`, `listBullets`, `appendLogEntry`, `semanticFilter`.
- `vault/vault-service.ts` (create): scan, read, write, remove, search, rank and embed.
- `vault/obsidian.ts` (create): detect vaults and move notes between roots.
- each of the above gets a `*.test.ts` alongside
- `projects/project-notes.ts` (create): the vault layout for projects (paths, note names, skeletons).
- `projects/project-memory.ts` (create): the `ProjectMemory` domain class.
- `projects/agent-brief.ts` (create): pure brief builder.
- `projects/bootstrap.ts` (create): bootstrap prompt, parser and gate.
- `projects/project-context.ts` (modify): `overview` section, hub rendering, vault-based `buildProjectBlock`.
- the `*.test.ts` files for the projects modules above
- `memory-graph/graph.ts` (create): `buildMemoryGraph`.
- `memory-graph/node-markdown.ts` (create): markdown for non-file nodes.
- the `*.test.ts` files for the memory-graph modules
- `brain/extract-memory.ts` (modify): `projectNotes` in the schema and result.
- `brain/extract-memory.test.ts` (create)
- `job-manager.ts` (modify): the `brief` option and the composed prompt.
- `agents/tool-agent.ts` (modify):
  - the brief in `dispatch_subagent` and `think`
  - `update_project_notes` `note` param
  - `search_notes`, `read_note`, `set_active_project`
- `server.ts` (modify): wiring, WS handlers, removal of `memory_sync` and `saveMemoryItem`.

**desktop-ui (`apps/desktop-ui/src/`)**
- `main/index.ts` + `preload/index.ts` (modify): the `pick-folder`, `open-memory-path` and `open-external-uri` IPC.
- `main/memory-paths.ts` (create): pure allow-check for main.
- `main/memory-paths.test.ts` (create)
- `renderer/stores/memoryGraph.ts` (create): graph, selection, node cache, stats.
- `renderer/stores/memoryGraph.test.ts` (create)
- `renderer/stores/vault.ts` (create): vault settings.
- `renderer/stores/memory.ts` (delete)
- `renderer/lib/wikilinks.ts` (create): wikilink → markdown link transform.
- `renderer/lib/wikilinks.test.ts` (create)
- `renderer/components/ui/Markdown.tsx`, `SidePanel.tsx` (create)
- `renderer/components/views/MemoryView.tsx` (rewrite): graph and list.
- `renderer/components/views/MemoryGraphCanvas.tsx` (create): the three.js wrapper.
- `renderer/components/views/SettingsSections.tsx` (modify): `MemoryVaultSettings`.
- `renderer/components/PushedModal.tsx`, `shell/Home.tsx`, `shell/Stage.tsx`, `Dashboard.tsx`, `hooks/useDaemonSocket.ts` (modify)
- `renderer/styles/views.css` (modify): graph and side panel styles.

---

# Phase 1 — Vault foundation

### Task 1: `MemoryVault` config and the root resolver

**Files:**
- Modify: `packages/shared-types/src/config.ts` (the `YuriConfig` interface, ~line 302)
- Modify: `apps/daemon/src/config.ts` (the merged `config` object, ~line 77)
- Create: `apps/daemon/src/vault/vault-roots.ts`
- Test: `apps/daemon/src/vault/vault-roots.test.ts`

**Interfaces:**
- Produces:
  - `type MemoryVault = { kind: 'app' } | { kind: 'obsidian'; vaultPath: string; subfolder: string }`
  - `YuriConfig.memoryVault?: MemoryVault`
  - `YuriConfig.vaultEmbedDailyCap?: number`
  - `interface VaultRoots { mode: 'app' | 'obsidian'; readRoot: string; writeRoot: string; yuriPrefix: string; vaultPath?: string }`
  - `resolveVaultRoots(v: MemoryVault | undefined, home?: string): VaultRoots`
  - `sanitizeSubfolder(s: string | undefined): string`
  - `isInside(root: string, target: string): boolean`
  - `obsidianUri(roots: VaultRoots, indexPath: string): string | undefined`
  - `toIndexPath(roots: VaultRoots, writeRel: string): string`
  - `toWriteRel(roots: VaultRoots, indexPath: string): string | undefined`

- [ ] **Step 1: Add the config types.**

In `packages/shared-types/src/config.ts`, add the following above `export interface YuriConfig`:

```ts
/** Where Yuri's markdown memory lives. 'app' = ~/.yuri/vault; 'obsidian' = a folder
 *  inside the user's Obsidian vault, which she may also read (never write) outside of. */
export type MemoryVault =
  | { kind: 'app' }
  | { kind: 'obsidian'; vaultPath: string; subfolder: string };
```

Then add these fields inside `YuriConfig`, after `opencode?: OpencodeConfig;`:

```ts
  /** Where her markdown memory lives (Settings → Memory vault). Unset = { kind: 'app' }. */
  memoryVault?: MemoryVault;
  /** Max user-note embeddings backfilled per day (gemini-embedding-001 quota). Default 300. */
  vaultEmbedDailyCap?: number;
```

- [ ] **Step 2: Load the new fields in the daemon's config.**

In `apps/daemon/src/config.ts`, inside the `const config: YuriConfig = { ... }` literal, after `opencode: raw.opencode ?? {},`, add:

```ts
    memoryVault: raw.memoryVault,
    vaultEmbedDailyCap: raw.vaultEmbedDailyCap,
```

- [ ] **Step 3: Write the failing test.** Create `apps/daemon/src/vault/vault-roots.test.ts`:

```ts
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
```

- [ ] **Step 4: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/vault/vault-roots.test.ts`
Expected: FAIL with "Failed to resolve import './vault-roots'".

- [ ] **Step 5: Implement it.** Create `apps/daemon/src/vault/vault-roots.ts`:

```ts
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
  if (v?.kind === 'obsidian' && v.vaultPath.trim()) {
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
```

- [ ] **Step 6: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/shared-types build && pnpm --filter @yuri/daemon exec vitest run src/vault/vault-roots.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 7: Verify.**

Run: `pnpm --filter @yuri/daemon typecheck`
Expected: no errors.

---

### Task 2: Note format (frontmatter, wikilinks, link resolution)

**Files:**
- Create: `apps/daemon/src/vault/note-format.ts`
- Test: `apps/daemon/src/vault/note-format.test.ts`

**Interfaces:**
- Produces:
  - `type Frontmatter = Record<string, string | string[]>`
  - `interface ParsedNote { frontmatter: Frontmatter; body: string; title: string; tags: string[]; links: string[] }`
  - `parseNote(md: string, fallbackTitle: string): ParsedNote`. `links` are normalized targets.
  - `renderNote(fm: Frontmatter, body: string): string`
  - `normalizeLinkTarget(raw: string): string`
  - `resolveLinkTarget(target: string, fromPath: string, allPaths: string[]): string | undefined`
  - `noteSummary(body: string, max?: number): string`

- [ ] **Step 1: Write the failing test.** Create `apps/daemon/src/vault/note-format.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { noteSummary, normalizeLinkTarget, parseNote, renderNote, resolveLinkTarget } from './note-format';

describe('parseNote', () => {
  it('reads flat and list frontmatter, tags and links', () => {
    const md = '---\ntitle: Conventions\ntags: [yuri/project, "yuri/conventions"]\nsources:\n  - conv:1\n  - job:2\n---\n- Never mock the DB, see [[decisions]] and [[Auth Flow|auth]].\n';
    const n = parseNote(md, 'conventions');
    expect(n.title).toBe('Conventions');
    expect(n.tags).toEqual(['yuri/project', 'yuri/conventions']);
    expect(n.frontmatter.sources).toEqual(['conv:1', 'job:2']);
    expect(n.links).toEqual(['decisions', 'auth flow']);
    expect(n.body.startsWith('- Never mock')).toBe(true);
  });

  it('survives no frontmatter, CRLF, broken yaml, and links inside code', () => {
    const md = '# My Title\r\n\r\nText [[a#Heading]] ![[img.png]]\r\n```\n[[not-a-link]]\n```\n';
    const n = parseNote(md, 'file');
    expect(n.title).toBe('My Title');
    expect(n.links).toEqual(['a', 'img.png']);
    expect(parseNote('---\n: : :\n---\nbody', 'f').title).toBe('f');
    expect(parseNote('---\nunterminated', 'f').body).toBe('---\nunterminated');
  });

  it('reads inline #tags from the body too', () => {
    expect(parseNote('hello #work and #yuri/x', 'f').tags).toEqual(['work', 'yuri/x']);
  });
});

describe('renderNote', () => {
  it('round-trips through parseNote', () => {
    const md = renderNote({ title: 'Log', tags: ['yuri/log'], project: 'p-1' }, '# Log\n');
    const n = parseNote(md, 'x');
    expect(n.frontmatter).toEqual({ title: 'Log', tags: ['yuri/log'], project: 'p-1' });
    expect(n.body).toBe('# Log\n');
  });
});

describe('links', () => {
  it('normalizes aliases, headings, block refs and .md', () => {
    expect(normalizeLinkTarget(' Projects/A.md#h|alias ')).toBe('projects/a');
    expect(normalizeLinkTarget('note^block')).toBe('note');
  });

  it('prefers a full path, then the same folder, then the shortest path', () => {
    const all = ['Yuri/projects/a-1/architecture.md', 'Yuri/projects/b-2/architecture.md', 'Notes/architecture.md', 'Yuri/projects/a-1/a-1.md'];
    expect(resolveLinkTarget('architecture', 'Yuri/projects/b-2/b-2.md', all)).toBe('Yuri/projects/b-2/architecture.md');
    expect(resolveLinkTarget('architecture', 'Daily/x.md', all)).toBe('Notes/architecture.md');
    expect(resolveLinkTarget('projects/a-1/architecture', 'Daily/x.md', all)).toBe('Yuri/projects/a-1/architecture.md');
    expect(resolveLinkTarget('missing', 'x.md', all)).toBeUndefined();
  });
});

describe('noteSummary', () => {
  it('flattens the first lines of the body', () => {
    expect(noteSummary('# T\n\n- one\n- two\n', 20)).toBe('T · one · two');
  });
});
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/vault/note-format.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement it.** Create `apps/daemon/src/vault/note-format.ts`:

```ts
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
  return (t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")) ? t.slice(1, -1) : t;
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
    fm[key] = arr ? arr[1].split(',').map(unquote).filter(Boolean) : unquote(raw);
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
  if (Array.isArray(v)) return `[${v.map((x) => (/[,\[\]"]/.test(x) ? JSON.stringify(x) : x)).join(', ')}]`;
  return /^[\[\-#&*!|>'"%@`]|:\s/.test(v) ? JSON.stringify(v) : v;
}

export function renderNote(fm: Frontmatter, body: string): string {
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${renderValue(v)}`);
  return `---\n${lines.join('\n')}\n---\n${body}`;
}

/** Obsidian's order: an exact or suffix path match, then the same folder, then the shortest path. */
export function resolveLinkTarget(target: string, fromPath: string, allPaths: string[]): string | undefined {
  const t = target.toLowerCase();
  const norm = (p: string) => p.toLowerCase().replace(/\.md$/, '');
  if (t.includes('/')) {
    return allPaths.find((p) => norm(p) === t) ?? allPaths.find((p) => norm(p).endsWith(`/${t}`));
  }
  const matches = allPaths.filter((p) => norm(p).split('/').pop() === t);
  if (matches.length <= 1) return matches[0];
  const dir = fromPath.split('/').slice(0, -1).join('/');
  return matches.find((p) => p.split('/').slice(0, -1).join('/') === dir)
    ?? [...matches].sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length)[0];
}

export function noteSummary(body: string, max = 200): string {
  const flat = body.split('\n')
    .map((l) => l.replace(/^#+\s*|^\s*[-*]\s+/, '').trim())
    .filter(Boolean)
    .join(' · ');
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
```

- [ ] **Step 4: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/vault/note-format.test.ts`
Expected: PASS. If `noteSummary`'s expected string differs only in truncation, adjust the implementation, not the test.

- [ ] **Step 5: Verify.** Run: `pnpm --filter @yuri/daemon typecheck`

---

### Task 3: The `VaultIndex` store and schema

**Files:**
- Modify: `packages/memory-engine/src/db.ts` (the `migrate()` tail, ~line 168)
- Modify: `packages/memory-engine/src/conversation-store.ts` (export `toFtsQuery`; add `conversationPersons`)
- Modify: `packages/memory-engine/src/persistent-store.ts` (add `embeddings()`)
- Modify: `packages/memory-engine/src/project-store.ts` (`bootstrapAttemptedAt`)
- Create: `packages/memory-engine/src/vault-index.ts`
- Modify: `packages/memory-engine/src/index.ts`
- Test: `packages/memory-engine/src/vault-index.test.ts`, plus additions to `project-store.test.ts`

**Interfaces:**
- Produces, from `@yuri/memory-engine`:
  - **The record type:**

    ```ts
    interface VaultNoteRecord {
      path: string; owner: 'yuri' | 'user'; projectSlug: string | null;
      title: string; kind: string | null; tags: string[];
      updatedAt: number; hash: string; summary: string;
    }
    ```
  - `interface IndexedNoteInput extends VaultNoteRecord { body: string; links: string[] }`
  - `interface VaultSearchHit extends VaultNoteRecord { snippet: string }`
  - **`class VaultIndex`:**
    - `constructor(db?)`
    - `hashes(): Map<string, string>`
    - `upsert(n: IndexedNoteInput): void`
    - `remove(path: string): void`
    - `clear(): void`
    - `get(path: string): VaultNoteRecord | undefined`
    - `body(path: string): string | undefined`
    - `list(filter?: { owner?: 'yuri' | 'user'; projectSlug?: string }): VaultNoteRecord[]`
    - `links(): Array<{ from: string; target: string }>`
    - `search(query: string, k?: number, filter?: { owner?: 'yuri' | 'user'; projectSlug?: string }): VaultSearchHit[]`
    - `setEmbedding(path: string, hash: string, vec: Float32Array): void`
    - `pendingEmbeddings(limit: number, owner?: 'yuri' | 'user'): Array<{ path: string; hash: string; text: string }>`
    - `embeddings(filter?: { owner?: 'yuri' | 'user'; projectSlug?: string }): Array<{ path: string; vec: Float32Array }>`
    - `linkConversationProject(conversationId: string, slug: string): void`
    - `projectsForConversation(conversationId: string): string[]`
    - `conversationProjects(): Array<{ conversationId: string; projectSlug: string }>`
    - `embedBudgetUsed(day: string): number`
    - `addEmbedBudget(day: string, n: number): void`
  - `ConversationStore.conversationPersons(ids: string[]): Array<{ conversationId: string; personId: string }>`
  - `export function toFtsQuery(query: string): string`
  - `PersistentMemory.embeddings(): Array<{ id: string; vec: Float32Array }>`
  - `ProjectRecord.bootstrapAttemptedAt?: number`
  - `ProjectStore.markBootstrapAttempt(slug: string, now?: number): void`

- [ ] **Step 1: Write the failing test.** Create `packages/memory-engine/src/vault-index.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from './db';
import { VaultIndex, type IndexedNoteInput } from './vault-index';

let idx: VaultIndex;
beforeEach(() => { idx = new VaultIndex(openDb(':memory:')); });

const note = (p: Partial<IndexedNoteInput> = {}): IndexedNoteInput => ({
  path: 'projects/a/conventions.md', owner: 'yuri', projectSlug: 'a', title: 'Conventions', kind: 'conventions',
  tags: ['yuri/conventions'], updatedAt: 1, hash: 'h1', summary: 's', body: '- Never mock the database', links: ['decisions'], ...p,
});

describe('VaultIndex', () => {
  it('upserts, lists by owner/project, and reports hashes', () => {
    idx.upsert(note());
    idx.upsert(note({ path: 'Daily/x.md', owner: 'user', projectSlug: null, hash: 'h2', title: 'Daily' }));
    expect(idx.hashes()).toEqual(new Map([['projects/a/conventions.md', 'h1'], ['Daily/x.md', 'h2']]));
    expect(idx.list({ owner: 'user' }).map((n) => n.title)).toEqual(['Daily']);
    expect(idx.list({ projectSlug: 'a' })).toHaveLength(1);
    expect(idx.get('projects/a/conventions.md')?.tags).toEqual(['yuri/conventions']);
  });

  it('replaces links and FTS on re-upsert, and searches with snippets', () => {
    idx.upsert(note());
    idx.upsert(note({ body: '- Always use pnpm', links: ['tooling'], hash: 'h3' }));
    expect(idx.links()).toEqual([{ from: 'projects/a/conventions.md', target: 'tooling' }]);
    expect(idx.search('mock')).toHaveLength(0);
    const hits = idx.search('pnpm');
    expect(hits[0].path).toBe('projects/a/conventions.md');
    expect(hits[0].snippet.toLowerCase()).toContain('pnpm');
  });

  it('drops the embedding when content changes, and lists pending ones', () => {
    idx.upsert(note());
    idx.setEmbedding('projects/a/conventions.md', 'h1', new Float32Array([1, 0]));
    expect(idx.pendingEmbeddings(10)).toHaveLength(0);
    expect(idx.embeddings()[0].vec).toEqual(new Float32Array([1, 0]));
    idx.upsert(note({ hash: 'h9' }));
    expect(idx.pendingEmbeddings(10)).toEqual([{ path: 'projects/a/conventions.md', hash: 'h9', text: 'Conventions\n- Never mock the database' }]);
  });

  it('removes, clears, and tracks conversation projects and the daily budget', () => {
    idx.upsert(note());
    idx.remove('projects/a/conventions.md');
    expect(idx.list()).toHaveLength(0);
    expect(idx.links()).toHaveLength(0);
    idx.linkConversationProject('c1', 'a');
    idx.linkConversationProject('c1', 'a');
    expect(idx.projectsForConversation('c1')).toEqual(['a']);
    idx.addEmbedBudget('2026-10-15', 3);
    idx.addEmbedBudget('2026-10-15', 2);
    expect(idx.embedBudgetUsed('2026-10-15')).toBe(5);
    idx.upsert(note());
    idx.clear();
    expect(idx.list()).toHaveLength(0);
  });
});
```

Append this to `packages/memory-engine/src/project-store.test.ts`, inside `describe('ProjectStore', ...)`:

```ts
  it('records bootstrap attempts', () => {
    const a = store.touch('/p/x', undefined, 1);
    expect(store.get(a.slug)?.bootstrapAttemptedAt).toBeUndefined();
    store.markBootstrapAttempt(a.slug, 500);
    expect(store.get(a.slug)?.bootstrapAttemptedAt).toBe(500);
  });
```

- [ ] **Step 2: Run them and confirm they fail.**

Run: `pnpm --filter @yuri/memory-engine exec vitest run src/vault-index.test.ts src/project-store.test.ts`
Expected: FAIL, module not found and `markBootstrapAttempt` not a function.

- [ ] **Step 3: Add the schema.** In `db.ts` `migrate()`, add this inside the big `db.exec` template, after the `projects` index:

```sql
    -- Derived index over the markdown memory vault (the files are the truth).
    CREATE TABLE IF NOT EXISTS vault_notes (
      path           TEXT PRIMARY KEY,
      owner          TEXT NOT NULL,
      project_slug   TEXT,
      title          TEXT NOT NULL,
      kind           TEXT,
      tags_json      TEXT,
      updated_at     INTEGER NOT NULL,
      hash           TEXT NOT NULL,
      summary        TEXT,
      embedding      BLOB,
      embedded_hash  TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_vault_notes_project ON vault_notes(project_slug);
    CREATE TABLE IF NOT EXISTS vault_links (
      from_path TEXT NOT NULL,
      target    TEXT NOT NULL,
      PRIMARY KEY (from_path, target)
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS vault_notes_fts USING fts5(title, body, path UNINDEXED);
    -- Which projects a conversation touched (graph "about" links + project extraction).
    CREATE TABLE IF NOT EXISTS conversation_projects (
      conversation_id TEXT NOT NULL,
      project_slug    TEXT NOT NULL,
      PRIMARY KEY (conversation_id, project_slug)
    );
    -- Daily cap on user-note embeddings (gemini-embedding-001 quota).
    CREATE TABLE IF NOT EXISTS vault_embed_budget (
      day  TEXT PRIMARY KEY,
      used INTEGER NOT NULL DEFAULT 0
    );
```

Then, after `addColumnIfMissing(db, 'messages', 'person_id', 'TEXT');`, add:

```ts
  addColumnIfMissing(db, 'projects', 'bootstrap_attempted_at', 'INTEGER');
```

- [ ] **Step 4: Export `toFtsQuery` and add `conversationPersons`.**

In `conversation-store.ts`, change `function toFtsQuery(` to `export function toFtsQuery(`, then add this method to `ConversationStore`:

```ts
  /** Who spoke in each of these conversations (graph "about" links). */
  conversationPersons(ids: string[]): Array<{ conversationId: string; personId: string }> {
    if (ids.length === 0) return [];
    const marks = ids.map(() => '?').join(',');
    return (this.db
      .prepare(`SELECT DISTINCT conversation_id, person_id FROM messages WHERE person_id IS NOT NULL AND conversation_id IN (${marks})`)
      .all(...ids) as any[]).map((r) => ({ conversationId: r.conversation_id, personId: r.person_id }));
  }
```

- [ ] **Step 5: Add `PersistentMemory.embeddings()`.** In `persistent-store.ts`, inside the class after `searchSemantic`:

```ts
  /** Every stored memory vector, for graph similarity links (no API calls). */
  embeddings(): Array<{ id: string; vec: Float32Array }> {
    return (this.db.prepare('SELECT id, embedding FROM memories WHERE embedding IS NOT NULL').all() as any[])
      .map((r) => ({ id: r.id, vec: blobToVec(r.embedding) }));
  }
```

- [ ] **Step 6: Record bootstrap attempts in `ProjectStore`.**
  1. In `project-store.ts`, add `bootstrapAttemptedAt?: number;` to `ProjectRecord`.
  2. Change `rowToProject` to:

     ```ts
     function rowToProject(r: any): ProjectRecord {
       return {
         slug: r.slug, rootPath: r.root_path, name: r.name, lastActiveAt: r.last_active_at,
         ...(r.bootstrap_attempted_at != null ? { bootstrapAttemptedAt: r.bootstrap_attempted_at } : {}),
       };
     }
     ```
  3. Add this method:

     ```ts
     /** When Yuri last tried to study this project (bootstrap runs at most once a day). */
     markBootstrapAttempt(slug: string, now = Date.now()): void {
       this.db.prepare('UPDATE projects SET bootstrap_attempted_at = ? WHERE slug = ?').run(now, slug);
     }
     ```

- [ ] **Step 7: Implement `VaultIndex`.** Create `packages/memory-engine/src/vault-index.ts`:

```ts
import { getDb, type DB } from './db';
import { blobToVec, vecToBlob } from './embeddings';
import { toFtsQuery } from './conversation-store';

export interface VaultNoteRecord {
  path: string;
  owner: 'yuri' | 'user';
  projectSlug: string | null;
  title: string;
  kind: string | null;
  tags: string[];
  updatedAt: number;
  hash: string;
  summary: string;
}

export interface IndexedNoteInput extends VaultNoteRecord {
  body: string;
  /** Normalized wikilink targets; resolved to paths at read time. */
  links: string[];
}

export interface VaultSearchHit extends VaultNoteRecord {
  snippet: string;
}

type Filter = { owner?: 'yuri' | 'user'; projectSlug?: string };

function rowToNote(r: any): VaultNoteRecord {
  return {
    path: r.path, owner: r.owner, projectSlug: r.project_slug ?? null, title: r.title, kind: r.kind ?? null,
    tags: r.tags_json ? JSON.parse(r.tags_json) : [], updatedAt: r.updated_at, hash: r.hash, summary: r.summary ?? '',
  };
}

function where(f: Filter = {}, alias = ''): { sql: string; args: unknown[] } {
  const parts: string[] = [];
  const args: unknown[] = [];
  if (f.owner) { parts.push(`${alias}owner = ?`); args.push(f.owner); }
  if (f.projectSlug) { parts.push(`${alias}project_slug = ?`); args.push(f.projectSlug); }
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', args };
}

/**
 * Derived index over the markdown memory vault. Synchronous and free of
 * filesystem/network work like the other stores: the daemon's VaultService
 * reads the files and computes embeddings, then hands the results in here.
 */
export class VaultIndex {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  hashes(): Map<string, string> {
    return new Map((this.db.prepare('SELECT path, hash FROM vault_notes').all() as any[]).map((r) => [r.path, r.hash]));
  }

  upsert(n: IndexedNoteInput): void {
    const tx = this.db.transaction(() => {
      const prev = this.db.prepare('SELECT hash FROM vault_notes WHERE path = ?').get(n.path) as any;
      const keepEmbedding = prev?.hash === n.hash;
      this.db.prepare(
        `INSERT INTO vault_notes (path, owner, project_slug, title, kind, tags_json, updated_at, hash, summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET owner = excluded.owner, project_slug = excluded.project_slug,
           title = excluded.title, kind = excluded.kind, tags_json = excluded.tags_json,
           updated_at = excluded.updated_at, hash = excluded.hash, summary = excluded.summary`,
      ).run(n.path, n.owner, n.projectSlug, n.title, n.kind, JSON.stringify(n.tags), n.updatedAt, n.hash, n.summary);
      if (!keepEmbedding) this.db.prepare('UPDATE vault_notes SET embedding = NULL, embedded_hash = NULL WHERE path = ?').run(n.path);
      this.db.prepare('DELETE FROM vault_notes_fts WHERE path = ?').run(n.path);
      this.db.prepare('INSERT INTO vault_notes_fts (title, body, path) VALUES (?, ?, ?)').run(n.title, n.body, n.path);
      this.db.prepare('DELETE FROM vault_links WHERE from_path = ?').run(n.path);
      const link = this.db.prepare('INSERT OR IGNORE INTO vault_links (from_path, target) VALUES (?, ?)');
      for (const t of n.links) link.run(n.path, t);
    });
    tx();
  }

  remove(path: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM vault_notes WHERE path = ?').run(path);
      this.db.prepare('DELETE FROM vault_notes_fts WHERE path = ?').run(path);
      this.db.prepare('DELETE FROM vault_links WHERE from_path = ?').run(path);
    })();
  }

  /** Forget every indexed note (the vault root changed). */
  clear(): void {
    this.db.exec('DELETE FROM vault_notes; DELETE FROM vault_notes_fts; DELETE FROM vault_links;');
  }

  get(path: string): VaultNoteRecord | undefined {
    const r = this.db.prepare('SELECT * FROM vault_notes WHERE path = ?').get(path);
    return r ? rowToNote(r) : undefined;
  }

  body(path: string): string | undefined {
    return (this.db.prepare('SELECT body FROM vault_notes_fts WHERE path = ?').get(path) as any)?.body;
  }

  list(filter?: Filter): VaultNoteRecord[] {
    const w = where(filter);
    return (this.db.prepare(`SELECT * FROM vault_notes ${w.sql} ORDER BY updated_at DESC`).all(...w.args) as any[]).map(rowToNote);
  }

  links(): Array<{ from: string; target: string }> {
    return (this.db.prepare('SELECT from_path, target FROM vault_links').all() as any[]).map((r) => ({ from: r.from_path, target: r.target }));
  }

  search(query: string, k = 8, filter?: Filter): VaultSearchHit[] {
    const fts = toFtsQuery(query);
    if (!fts) return [];
    const w = where(filter, 'n.');
    const rows = this.db.prepare(
      `SELECT n.*, snippet(vault_notes_fts, 1, '', '', '…', 16) AS snip
       FROM vault_notes_fts f JOIN vault_notes n ON n.path = f.path
       ${w.sql ? `${w.sql} AND` : 'WHERE'} vault_notes_fts MATCH ?
       ORDER BY bm25(vault_notes_fts) LIMIT ?`,
    ).all(...w.args, fts, k) as any[];
    return rows.map((r) => ({ ...rowToNote(r), snippet: r.snip ?? '' }));
  }

  setEmbedding(path: string, hash: string, vec: Float32Array): void {
    this.db.prepare('UPDATE vault_notes SET embedding = ?, embedded_hash = ? WHERE path = ? AND hash = ?').run(vecToBlob(vec), hash, path, hash);
  }

  pendingEmbeddings(limit: number, owner?: 'yuri' | 'user'): Array<{ path: string; hash: string; text: string }> {
    const rows = this.db.prepare(
      `SELECT n.path, n.hash, n.title, f.body FROM vault_notes n JOIN vault_notes_fts f ON f.path = n.path
       WHERE (n.embedded_hash IS NULL OR n.embedded_hash != n.hash) ${owner ? 'AND n.owner = ?' : ''}
       ORDER BY n.updated_at DESC LIMIT ?`,
    ).all(...(owner ? [owner, limit] : [limit])) as any[];
    return rows.map((r) => ({ path: r.path, hash: r.hash, text: `${r.title}\n${r.body}`.slice(0, 8000) }));
  }

  embeddings(filter?: Filter): Array<{ path: string; vec: Float32Array }> {
    const w = where(filter);
    return (this.db.prepare(`SELECT path, embedding FROM vault_notes ${w.sql ? `${w.sql} AND` : 'WHERE'} embedding IS NOT NULL`).all(...w.args) as any[])
      .map((r) => ({ path: r.path, vec: blobToVec(r.embedding) }));
  }

  linkConversationProject(conversationId: string, slug: string): void {
    this.db.prepare('INSERT OR IGNORE INTO conversation_projects (conversation_id, project_slug) VALUES (?, ?)').run(conversationId, slug);
  }

  projectsForConversation(conversationId: string): string[] {
    return (this.db.prepare('SELECT project_slug FROM conversation_projects WHERE conversation_id = ?').all(conversationId) as any[]).map((r) => r.project_slug);
  }

  conversationProjects(): Array<{ conversationId: string; projectSlug: string }> {
    return (this.db.prepare('SELECT * FROM conversation_projects').all() as any[]).map((r) => ({ conversationId: r.conversation_id, projectSlug: r.project_slug }));
  }

  embedBudgetUsed(day: string): number {
    return (this.db.prepare('SELECT used FROM vault_embed_budget WHERE day = ?').get(day) as any)?.used ?? 0;
  }

  addEmbedBudget(day: string, n: number): void {
    this.db.prepare('INSERT INTO vault_embed_budget (day, used) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET used = used + excluded.used').run(day, n);
  }
}
```

- [ ] **Step 8: Export the new pieces.** In `packages/memory-engine/src/index.ts`, add:

```ts
export { VaultIndex } from './vault-index';
export type { VaultNoteRecord, IndexedNoteInput, VaultSearchHit } from './vault-index';
export { toFtsQuery } from './conversation-store';
```

- [ ] **Step 9: Run the tests and confirm they pass.**

Run: `pnpm --filter @yuri/memory-engine test`
Expected: all PASS, including the existing suites.

- [ ] **Step 10: Verify and rebuild.**

Run: `pnpm --filter @yuri/memory-engine typecheck && pnpm --filter @yuri/memory-engine build`

---

### Task 4: `VaultService` (scan, guarded write, read, remove, search)

**Files:**
- Create: `apps/daemon/src/vault/vault-service.ts`
- Test: `apps/daemon/src/vault/vault-service.test.ts`

**Interfaces:**
- Consumes:
  - `VaultIndex` (Task 3)
  - `parseNote`, `noteSummary` (Task 2)
  - `VaultRoots`, `toIndexPath`, `toWriteRel`, `isInside` (Task 1)
- Produces:
  - `class VaultWriteError extends Error {}`
  - **`class VaultService`:**
    - `constructor(opts: { index: VaultIndex; roots: () => VaultRoots; embed?: (text: string) => Promise<Float32Array | null>; onChange?: () => void; projectSlugOf?: (indexPath: string) => string | null })`
    - `roots(): VaultRoots`
    - `rescan(): { changed: number; removed: number }`
    - `reindex(writeRel: string): void`
    - `read(writeRel: string): string | undefined` (Yuri's notes)
    - `readIndexed(indexPath: string): string | undefined` (any note in `readRoot`)
    - `write(writeRel: string, content: string): void` (throws `VaultWriteError`)
    - `remove(writeRel: string): boolean`
    - `exists(writeRel: string): boolean`
    - `writeAvailable(): boolean`
    - `search(query: string, opts?: { projectSlug?: string; owner?: 'yuri' | 'user'; k?: number }): VaultSearchHit[]`
    - `embedPending(limit: number, owner?: 'yuri' | 'user'): Promise<number>`
  - **Project-slug inference:** `projectSlugOf` defaults to "the path segment after `projects/` under the Yuri prefix".

- [ ] **Step 1: Write the failing test.** Create `apps/daemon/src/vault/vault-service.test.ts`:

```ts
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
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/vault/vault-service.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement it.** Create `apps/daemon/src/vault/vault-service.ts`:

```ts
// apps/daemon/src/vault/vault-service.ts
//
// The only thing that touches the vault on disk. Writes and deletes are confined
// to Yuri's own folder (writeRoot), checked against realpath so neither `..` nor
// a symlink can carry them out of it; reads may range over the whole readRoot.
// The SQLite index is derived: rescan() reconciles it with the files by hash.

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { VaultIndex, VaultSearchHit } from '@yuri/memory-engine';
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

  readIndexed(indexPath: string): string | undefined {
    const abs = this.safeReadPath(indexPath);
    return abs ? fs.readFileSync(abs, 'utf8') : undefined;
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

  private indexFile(indexPath: string, abs: string, md: string): void {
    const parsed = parseNote(md, path.basename(abs, '.md'));
    const kind = typeof parsed.frontmatter.kind === 'string' ? parsed.frontmatter.kind : null;
    this.opts.index.upsert({
      path: indexPath,
      owner: toWriteRel(this.roots(), indexPath) !== undefined ? 'yuri' : 'user',
      projectSlug: this.projectSlugOf(indexPath),
      title: parsed.title,
      kind,
      tags: parsed.tags,
      updatedAt: Math.round(fs.statSync(abs).mtimeMs),
      hash: crypto.createHash('sha1').update(md).digest('hex'),
      summary: noteSummary(parsed.body),
      body: parsed.body,
      links: parsed.links,
    });
  }

  /** Reconcile the index with the files on disk. Cheap when little changed (hash compare). */
  rescan(): { changed: number; removed: number } {
    const r = this.roots();
    if (!fs.existsSync(r.readRoot)) return { changed: 0, removed: 0 };
    const known = this.opts.index.hashes();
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
          if (fs.statSync(abs).size > MAX_NOTE_BYTES) continue;
          const md = fs.readFileSync(abs, 'utf8');
          const hash = crypto.createHash('sha1').update(md).digest('hex');
          if (known.get(indexPath) === hash) continue;
          this.indexFile(indexPath, abs, md);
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
```

- [ ] **Step 4: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/vault/vault-service.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Verify.** Run: `pnpm --filter @yuri/daemon typecheck`

---

### Task 5: Project layout, hub rendering, `ProjectMemory` core, migration and server wiring

**Files:**
- Create: `apps/daemon/src/projects/project-notes.ts`
- Modify: `apps/daemon/src/projects/project-context.ts`. Add the `overview` section and `renderProjectHub`.
- Create: `apps/daemon/src/projects/project-memory.ts`
- Test: `apps/daemon/src/projects/project-notes.test.ts`, `apps/daemon/src/projects/project-memory.test.ts`
- Modify: `apps/daemon/src/server.ts`. Change `projectFile`, `noteProject`, `editProjectNotes`, the connect-time `activeProject`, and the constructor.

**Interfaces:**
- Consumes:
  - `VaultService` (Task 4)
  - `ProjectStore`, `VaultIndex` (Task 3)
  - `renderProjectFile`, `detectProjectFacts`, `editSection` (existing)
- Produces:
  - **From `project-notes.ts`:**
    - `PROJECT_NOTES = ['architecture', 'conventions', 'decisions', 'gotchas'] as const`
    - `type ProjectNoteName`
    - `hubRel(slug: string): string`
    - `noteRel(slug: string, note: string): string`
    - `slugifyTopic(name: string): string`
    - `noteSkeleton(title: string, slug: string, kind: string): string`
    - `HUB_SECTIONS = ['overview', 'rules', 'tasks', 'notes'] as const`
  - **From `project-context.ts`:**
    - `NoteSection` becomes `'overview' | 'rules' | 'tasks' | 'notes'`
    - `renderProjectHub(existing: string | undefined, record: ProjectRecord, facts: ProjectFacts): string`
  - **`ProjectMemory`:**
    - `constructor(deps: { vault: VaultService; projects: ProjectStore; index: VaultIndex; now?: () => number })`
    - `refreshHub(record: ProjectRecord): string`
    - `hub(record: ProjectRecord): string | undefined`
    - `migrateLegacy(legacyDir: string): number`

- [ ] **Step 1: Write the failing tests.**

Create `apps/daemon/src/projects/project-notes.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { parseNote } from '../vault/note-format';
import { hubRel, noteRel, noteSkeleton, slugifyTopic } from './project-notes';

describe('project-notes layout', () => {
  it('places hub, fixed notes, the log and topics', () => {
    expect(hubRel('app-1')).toBe('projects/app-1/app-1.md');
    expect(noteRel('app-1', 'conventions')).toBe('projects/app-1/conventions.md');
    expect(noteRel('app-1', 'log')).toBe('projects/app-1/log.md');
    expect(noteRel('app-1', 'Auth Flow!')).toBe('projects/app-1/topics/auth-flow.md');
    expect(slugifyTopic('  ')).toBe('note');
  });
  it('writes an Obsidian-native skeleton', () => {
    const n = parseNote(noteSkeleton('Conventions', 'app-1', 'conventions'), 'x');
    expect(n.frontmatter).toMatchObject({ title: 'Conventions', project: 'app-1', kind: 'conventions', tags: ['yuri/project', 'yuri/conventions'] });
    expect(n.body).toContain('[[app-1]]');
  });
});
```

Create `apps/daemon/src/projects/project-memory.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { openDb, ProjectStore, VaultIndex } from '@yuri/memory-engine';
import { resolveVaultRoots } from '../vault/vault-roots';
import { VaultService } from '../vault/vault-service';
import { parseNote } from '../vault/note-format';
import { ProjectMemory } from './project-memory';

let tmp: string;
let repo: string;
let pm: ProjectMemory;
let vault: VaultService;
let projects: ProjectStore;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-'));
  repo = path.join(tmp, 'My App');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), '{"devDependencies":{"vitest":"1"}}');
  const db = openDb(':memory:');
  const index = new VaultIndex(db);
  projects = new ProjectStore(db);
  vault = new VaultService({ index, roots: () => resolveVaultRoots(undefined, tmp) });
  pm = new ProjectMemory({ vault, projects, index });
});

describe('ProjectMemory hub', () => {
  it('creates the hub with frontmatter, facts and links to its notes, and keeps edits on refresh', () => {
    const rec = projects.touch(repo);
    const md = pm.refreshHub(rec);
    const n = parseNote(md, 'x');
    expect(n.frontmatter).toMatchObject({ title: 'My App', project: rec.slug, kind: 'hub' });
    expect(md).toContain('Stack: JavaScript, Vitest');
    expect(n.links).toEqual(expect.arrayContaining(['architecture', 'conventions', 'decisions', 'gotchas', 'log']));
    vault.write(`projects/${rec.slug}/${rec.slug}.md`, md.replace('## Key rules\n', '## Key rules\n- always pnpm\n'));
    expect(pm.refreshHub(rec)).toContain('- always pnpm');
    expect(vault.read('Yuri.md')).toContain(`[[${rec.slug}|My App]]`);
  });

  it('migrates a legacy ~/.yuri/projects/<slug>.md once and keeps a .bak', () => {
    const rec = projects.touch(repo);
    const legacy = path.join(tmp, 'legacy');
    fs.mkdirSync(legacy);
    fs.writeFileSync(path.join(legacy, `${rec.slug}.md`), '# My App\n\n## Key rules\n- no mocks\n');
    expect(pm.migrateLegacy(legacy)).toBe(1);
    expect(pm.hub(rec)).toContain('- no mocks');
    expect(fs.existsSync(path.join(legacy, `${rec.slug}.md.bak`))).toBe(true);
    expect(pm.migrateLegacy(legacy)).toBe(0);
  });
});
```

- [ ] **Step 2: Run them and confirm they fail.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/projects/project-notes.test.ts src/projects/project-memory.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement `project-notes.ts`.**

```ts
// apps/daemon/src/projects/project-notes.ts
//
// The vault layout for one code project (paths relative to Yuri's writeRoot):
//   projects/<slug>/<slug>.md   hub — facts, overview, rules, tasks, links to the notes
//   projects/<slug>/{architecture,conventions,decisions,gotchas,log}.md
//   projects/<slug>/topics/<name>.md
// Links are written as basenames: Obsidian and resolveLinkTarget both prefer the
// note in the same folder, so [[architecture]] means this project's.

import { renderNote } from '../vault/note-format';

export const PROJECT_NOTES = ['architecture', 'conventions', 'decisions', 'gotchas'] as const;
export type ProjectNoteName = (typeof PROJECT_NOTES)[number];

export const NOTE_TITLES: Record<ProjectNoteName | 'log', string> = {
  architecture: 'Architecture', conventions: 'Conventions', decisions: 'Decisions', gotchas: 'Gotchas', log: 'Work log',
};

export function slugifyTopic(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'note';
}

export function hubRel(slug: string): string {
  return `projects/${slug}/${slug}.md`;
}

export function noteRel(slug: string, note: string): string {
  const n = note.trim().toLowerCase();
  if ((PROJECT_NOTES as readonly string[]).includes(n) || n === 'log') return `projects/${slug}/${n}.md`;
  return `projects/${slug}/topics/${slugifyTopic(note)}.md`;
}

export function noteSkeleton(title: string, slug: string, kind: string): string {
  return renderNote(
    { title, tags: ['yuri/project', `yuri/${kind}`], project: slug, kind, updated: new Date().toISOString() },
    `# ${title}\n\nPart of [[${slug}]].\n\n`,
  );
}
```

- [ ] **Step 4: Extend `project-context.ts`.**
  1. Change `export type NoteSection = 'rules' | 'tasks' | 'notes';` to:

     ```ts
     export type NoteSection = 'overview' | 'rules' | 'tasks' | 'notes';
     ```
  2. Add `overview: '## Overview',` as the first entry of `SECTION_HEADINGS`.
  3. Add the following after `renderProjectFile`, and add `import { parseNote, renderNote } from '../vault/note-format';` at the top:

```ts
const HUB_LINKS_HEADING = '## Memory';

/**
 * The project hub in the vault: Obsidian frontmatter, then the classic project
 * file (facts block refreshed, user/her sections untouched), then a "Memory"
 * section linking every note so Obsidian's graph and hers connect them.
 */
export function renderProjectHub(existing: string | undefined, record: ProjectRecord, facts: ProjectFacts): string {
  const parsed = existing ? parseNote(existing, record.name) : undefined;
  let body = renderProjectFile(parsed?.body, record, facts);
  if (!body.includes(SECTION_HEADINGS.overview)) {
    body = body.replace(SECTION_HEADINGS.rules, `${SECTION_HEADINGS.overview}\n\n${SECTION_HEADINGS.rules}`);
  }
  if (!body.includes(HUB_LINKS_HEADING)) {
    body = `${body.trimEnd()}\n\n${HUB_LINKS_HEADING}\n\n- [[architecture]] · [[conventions]] · [[decisions]] · [[gotchas]] · [[log]]\n`;
  }
  const fm = {
    ...(parsed?.frontmatter ?? {}),
    title: record.name,
    tags: ['yuri/project', 'yuri/hub'],
    project: record.slug,
    kind: 'hub',
    root: record.rootPath,
    updated: new Date().toISOString(),
  };
  return renderNote(fm, body);
}
```

- [ ] **Step 5: Implement the core of `project-memory.ts`.**

```ts
// apps/daemon/src/projects/project-memory.ts
//
// Yuri's memory of each code project, kept as notes in the vault. The daemon
// talks to this; this talks to VaultService (files) and the stores (SQLite).

import * as fs from 'fs';
import * as path from 'path';
import type { ProjectRecord, ProjectStore, VaultIndex } from '@yuri/memory-engine';
import type { VaultService } from '../vault/vault-service';
import { renderNote } from '../vault/note-format';
import { detectProjectFacts, renderProjectHub } from './project-context';
import { hubRel } from './project-notes';

export interface ProjectMemoryDeps {
  vault: VaultService;
  projects: ProjectStore;
  index: VaultIndex;
  now?: () => number;
}

export class ProjectMemory {
  protected deps: ProjectMemoryDeps;

  constructor(deps: ProjectMemoryDeps) {
    this.deps = deps;
  }

  protected now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  hub(record: ProjectRecord): string | undefined {
    return this.deps.vault.read(hubRel(record.slug));
  }

  /** Refresh the hub's detected facts (creating it on first sight). Returns its markdown. */
  refreshHub(record: ProjectRecord): string {
    const md = renderProjectHub(this.hub(record), record, detectProjectFacts(record.rootPath));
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
}
```

- [ ] **Step 6: Run the tests and confirm they pass.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/projects`
Expected: PASS. The existing `project-context.test.ts` must still pass.

- [ ] **Step 7: Wire it into `server.ts`.**
  1. **Imports.** Add `VaultIndex` to the `@yuri/memory-engine` import, and add:

     ```ts
     import { VaultService, VaultWriteError } from './vault/vault-service';
     import { resolveVaultRoots } from './vault/vault-roots';
     import { ProjectMemory } from './projects/project-memory';
     import { hubRel } from './projects/project-notes';
     ```
  2. **Fields.** Next to `private conversationStore = new ConversationStore();`, add:

     ```ts
     private vaultIndex = new VaultIndex();
     private vault!: VaultService;
     private projectMemory!: ProjectMemory;
     /** Errors already shown this session — vault problems are reported once, not per write. */
     private reportedVaultErrors = new Set<string>();
     ```
  3. **Constructor.** In the constructor, right after `this.config` is assigned, add:

     ```ts
     this.vault = new VaultService({
       index: this.vaultIndex,
       roots: () => resolveVaultRoots(this.config.memoryVault),
       embed: (t) => this.pooledEmbed(t),
       onChange: () => this.memoryGraphChanged(),
     });
     this.projectMemory = new ProjectMemory({ vault: this.vault, projects: this.projectStore, index: this.vaultIndex });
     ```

     `memoryGraphChanged` is added in Task 17. Until then, add this stub method:

     ```ts
     /** Debounced "the memory graph changed" broadcast (Task 17 fills this in). */
     private memoryGraphChanged(): void {}
     ```

     If `projectStore` is declared below the constructor as a field initializer, it is already initialised when the constructor body runs.
  4. **Startup work.** In `start()`'s `listening` callback, add this before `setTimeout(() => this.catchUpMemory(), 15_000);`:

     ```ts
     // Vault: move pre-vault project files in, then index what is on disk.
     setTimeout(() => {
       try {
         const moved = this.projectMemory.migrateLegacy(path.join(os.homedir(), '.yuri', 'projects'));
         if (moved) console.log(`[YURI:daemon] Moved ${moved} project file(s) into the memory vault`);
         const { changed, removed } = this.vault.rescan();
         console.log(`[YURI:daemon] Memory vault indexed (${changed} changed, ${removed} removed)`);
       } catch (err) { this.reportVaultError(err); }
     }, 2_000);
     ```
  5. **Error helper.** Add this method:

     ```ts
     /** A vault failure, shown once per distinct message per session (CLAUDE.md §7). */
     private reportVaultError(err: unknown): void {
       const message = err instanceof Error ? err.message : String(err);
       console.error('[YURI:vault]', message);
       if (this.reportedVaultErrors.has(message)) return;
       this.reportedVaultErrors.add(message);
       const missing = err instanceof VaultWriteError && /not found/.test(message);
       activityLog.record({
         kind: 'error', status: 'failed', title: 'memory vault',
         detail: missing ? `${message} — reconnect it in Settings → Memory vault.` : message,
       });
     }
     ```
  6. **`noteProject`.** Replace the body from `const record = this.projectStore.touch(root);` through `this.writeYuriFile(file, md);` with:

     ```ts
     const record = this.projectStore.touch(root);
     let md = '';
     try { md = this.projectMemory.refreshHub(record); } catch (err) { this.reportVaultError(err); }
     if (this.currentConversationId) this.vaultIndex.linkConversationProject(this.currentConversationId, record.slug);
     ```

     Keep the rest of the method. For now the injection still calls `buildProjectBlock(record, md)`; Task 12 replaces it.
  7. **`editProjectNotes`.**
     - Change `const file = this.projectFile(record);` to `const file = hubRel(record.slug);`.
     - Change `const current = this.readYuriFile(file) ?? renderProjectFile(...)` to `const current = this.vault.read(file) ?? this.projectMemory.refreshHub(record);`.
     - Change `this.writeYuriFile(file, md);` to:

       ```ts
       try { this.vault.write(file, md); } catch (err) { this.reportVaultError(err); return `Error: ${(err as Error).message}`; }
       ```

     Task 10 extends this method further.
  8. **Connect-time block.** Replace `this.readYuriFile(this.projectFile(recentProject))` with `this.projectMemory.hub(recentProject)`.
  9. **Link the active project to new conversations.** Right after `this.currentConversationId = this.conversationStore.startConversation();` (line ~1177), add:

     ```ts
     if (this.activeProjectSlug) this.vaultIndex.linkConversationProject(this.currentConversationId, this.activeProjectSlug);
     ```

     If `activeProjectSlug` is set later than this line (line ~1225), move the call so it runs right after `this.activeProjectSlug = recentProject?.slug;`, and guard on `this.currentConversationId`.
  10. **Cleanup.** Delete the now-unused `projectFile()` method, and remove `renderProjectFile` from the imports if it is unused.

- [ ] **Step 8: Verify.**

Run: `pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon test`
Expected: no type errors, all tests PASS.

---

### Task 6: Obsidian detection, moving notes, and the vault-settings WS contract (daemon)

**Files:**
- Create: `apps/daemon/src/vault/obsidian.ts`
- Test: `apps/daemon/src/vault/obsidian.test.ts`
- Modify: `apps/daemon/src/server.ts`
  - `handleMessage` switch, near `case 'get_settings':`
  - the connect snapshot array
  - a new `handleUpdateVaultSettings`

**Interfaces:**
- Produces:
  - `obsidianConfigPath(platform: NodeJS.Platform, home: string, env: Record<string, string | undefined>): string`
  - `detectObsidianVaults(configPath: string): Array<{ path: string; name: string; open: boolean }>`
  - `moveYuriNotes(fromRoot: string, toRoot: string): { moved: number; skipped: number }`
  - **WS:**
    - UI → daemon `get_vault_settings`, answered by `vault_settings`
    - UI → daemon `update_vault_settings { memoryVault, moveExisting }`, answered by `vault_settings`, or by `error` (on an error, the daemon sends `{ type: 'error', message }` in the existing shape)
    - `vault_settings` payload: `{ current: MemoryVault; roots: { readRoot, writeRoot, mode }; writeAvailable: boolean; detectedVaults: Array<{ path, name, open }> }`

- [ ] **Step 1: Write the failing test.** Create `apps/daemon/src/vault/obsidian.test.ts`:

```ts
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
    expect(fs.existsSync(from)).toBe(false);
    expect(moveYuriNotes(path.join(dir, 'nope'), to)).toEqual({ moved: 0, skipped: 0 });
  });
});
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/vault/obsidian.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement it.** Create `apps/daemon/src/vault/obsidian.ts`:

```ts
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

/** Move her notes to a new root: copy (never overwriting the user's files), verify, delete the old copy. */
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
      moved++;
    }
  };
  walk('');
  fs.rmSync(fromRoot, { recursive: true, force: true });
  return { moved, skipped };
}
```

- [ ] **Step 4: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/vault/obsidian.test.ts`
Expected: PASS.

- [ ] **Step 5: Add the WS handlers in `server.ts`.**

Add the imports `import { detectObsidianVaults, moveYuriNotes, obsidianConfigPath } from './vault/obsidian';` and `import type { MemoryVault } from '@yuri/shared-types';`. Then add these methods:

```ts
  private vaultSettingsMessage() {
    const roots = this.vault.roots();
    return {
      type: 'vault_settings',
      current: this.config.memoryVault ?? { kind: 'app' },
      roots: { readRoot: roots.readRoot, writeRoot: roots.writeRoot, mode: roots.mode },
      writeAvailable: this.vault.writeAvailable(),
      detectedVaults: detectObsidianVaults(obsidianConfigPath(process.platform, os.homedir(), process.env)),
    };
  }

  /** Settings → Memory vault: switch roots, optionally carrying her notes across. */
  private handleUpdateVaultSettings(ws: WebSocket, next: MemoryVault | undefined, moveExisting: boolean): void {
    if (!next || (next.kind !== 'app' && next.kind !== 'obsidian')) return;
    if (next.kind === 'obsidian') {
      let isDir = false;
      try { isDir = fs.statSync(next.vaultPath).isDirectory(); } catch { /* missing */ }
      if (!isDir) { this.send(ws, { type: 'error', message: `No folder at ${next.vaultPath}` }); return; }
    }
    const before = this.vault.roots();
    const after = resolveVaultRoots(next);
    try {
      if (moveExisting && before.writeRoot !== after.writeRoot) {
        const r = moveYuriNotes(before.writeRoot, after.writeRoot);
        activityLog.record({ kind: 'system', status: 'ok', title: 'memory vault · moved', detail: `${r.moved} note(s) moved to ${after.writeRoot}${r.skipped ? `, ${r.skipped} left (already there)` : ''}` });
      }
    } catch (err) {
      this.send(ws, { type: 'error', message: `Could not move notes: ${(err as Error).message}` });
      return;
    }
    this.config.memoryVault = next;
    this.saveConfig();
    this.reportedVaultErrors.clear();
    this.vaultIndex.clear();
    try { this.vault.rescan(); } catch (err) { this.reportVaultError(err); }
    this.broadcast(this.vaultSettingsMessage());
    this.memoryGraphChanged();
  }
```

In `handleMessage`, before `case 'get_settings':`, add:

```ts
      case 'get_vault_settings':
        this.send(ws, this.vaultSettingsMessage());
        break;

      case 'update_vault_settings':
        this.handleUpdateVaultSettings(ws, payload.memoryVault, payload.moveExisting === true);
        break;
```

Add `this.vaultSettingsMessage(),` to the connect snapshot array, after the `settings_config` entry.

- [ ] **Step 6: Report a missing vault at startup.** In the Task 5 startup block, after the rescan, add:

```ts
if (!this.vault.writeAvailable()) this.reportVaultError(new VaultWriteError(`Memory vault not found at ${this.vault.roots().readRoot}`));
```

- [ ] **Step 7: Verify.**

Run: `pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon test`

---

### Task 7: Settings UI, Memory vault section (renderer + main IPC)

**Files:**
- Create: `apps/desktop-ui/src/renderer/stores/vault.ts`
- Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts` (add `case 'vault_settings':` near `case 'settings_config':`)
- Modify: `apps/desktop-ui/src/renderer/components/views/SettingsSections.tsx` (add `MemoryVaultSettings`)
- Modify: `apps/desktop-ui/src/renderer/components/views/SettingsView.tsx` (render it)
- Modify: `apps/desktop-ui/src/renderer/components/shell/Stage.tsx` + `components/Dashboard.tsx` (the `onSend` prop)
- Modify: `apps/desktop-ui/src/main/index.ts` + `apps/desktop-ui/src/preload/index.ts` (`pick-folder`, `open-external-uri`)

**Interfaces:**
- Consumes: the WS `vault_settings` / `get_vault_settings` / `update_vault_settings` contract (Task 6).
- Produces:
  - **The vault store:** `useVaultStore` with `{ settings: VaultSettings | null; set(s: VaultSettings): void }`, where:

    ```ts
    interface VaultSettings {
      current: { kind: 'app' } | { kind: 'obsidian'; vaultPath: string; subfolder: string };
      roots: { readRoot: string; writeRoot: string; mode: 'app' | 'obsidian' };
      writeAvailable: boolean;
      detectedVaults: Array<{ path: string; name: string; open: boolean }>;
    }
    ```
  - **The `onSend` prop:** `StageProps.onSend: (msg: Record<string, unknown>) => void`, a generic sender for new views. Dashboard passes `daemon.sendRawJSON`.
  - **Preload additions:**
    - `window.yuri.pickFolder(): Promise<string | null>`
    - `window.yuri.openExternalUri(uri: string): Promise<boolean>`

- [ ] **Step 1: Create the store** at `apps/desktop-ui/src/renderer/stores/vault.ts`:

```ts
import { create } from 'zustand'

/** Mirrors the daemon's `vault_settings` message (server.ts vaultSettingsMessage). */
export interface VaultSettings {
  current: { kind: 'app' } | { kind: 'obsidian'; vaultPath: string; subfolder: string }
  roots: { readRoot: string; writeRoot: string; mode: 'app' | 'obsidian' }
  writeAvailable: boolean
  detectedVaults: Array<{ path: string; name: string; open: boolean }>
}

interface VaultState {
  /** null until the daemon has sent them. */
  settings: VaultSettings | null
  set: (s: VaultSettings) => void
}

export const useVaultStore = create<VaultState>((set) => ({
  settings: null,
  set: (settings) => set({ settings }),
}))
```

- [ ] **Step 2: Handle `vault_settings` in the socket hook.** In `useDaemonSocket.ts`, add the import `import { useVaultStore } from '../stores/vault'`, then add this case beside `settings_config`:

```ts
          case 'vault_settings':
            useVaultStore.getState().set({
              current: payload.current, roots: payload.roots,
              writeAvailable: payload.writeAvailable, detectedVaults: payload.detectedVaults ?? [],
            })
            break
```

- [ ] **Step 3: Add the main IPC and preload.**

In `apps/desktop-ui/src/main/index.ts`, next to `ipcMain.handle('reveal-log', ...)`, add:

```ts
    /** Settings → Memory vault: choose a folder. */
    ipcMain.handle('pick-folder', async (e) => {
        const win = BrowserWindow.fromWebContents(e.sender)
        const r = win
            ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
            : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
        return r.canceled ? null : r.filePaths[0] ?? null
    })

    /** "Open in Obsidian": only obsidian:// URIs, never arbitrary schemes from a page. */
    ipcMain.handle('open-external-uri', (_e, uri: unknown) => {
        if (typeof uri !== 'string' || !uri.startsWith('obsidian://')) return false
        void shell.openExternal(uri)
        return true
    })
```

In `apps/desktop-ui/src/preload/index.ts`, inside the exposed object, add:

```ts
  /** Native folder picker (Settings → Memory vault). Resolves null when cancelled. */
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('pick-folder'),
  /** Open an obsidian:// URI. Anything else is refused by main. */
  openExternalUri: (uri: string): Promise<boolean> => ipcRenderer.invoke('open-external-uri', uri),
```

- [ ] **Step 4: Add the `onSend` prop.**
  1. In `Stage.tsx`, add `onSend: (msg: Record<string, unknown>) => void` to `StageProps`.
  2. Pass `onSend={props.onSend}` to `<SettingsView ... />`, and add `onSend` to `SettingsView`'s props type.
  3. In `Dashboard.tsx`, add `onSend={(msg) => daemon.sendRawJSON(msg)}` to the `<Stage ... />` element.

- [ ] **Step 5: Add `MemoryVaultSettings`.** In `SettingsSections.tsx`, add:

```tsx
import { useEffect, useState } from 'react'
import { useVaultStore } from '../../stores/vault'

/** Where her memory lives: the app's own folder, or the user's Obsidian vault. */
export function MemoryVaultSettings({ onSend }: { onSend: (msg: Record<string, unknown>) => void }) {
  const s = useVaultStore((st) => st.settings)
  const [vaultPath, setVaultPath] = useState('')
  const [subfolder, setSubfolder] = useState('Yuri')
  const [confirm, setConfirm] = useState<null | { memoryVault: Record<string, unknown> }>(null)

  useEffect(() => { onSend({ type: 'get_vault_settings' }) }, [onSend])
  useEffect(() => {
    if (s?.current.kind === 'obsidian') { setVaultPath(s.current.vaultPath); setSubfolder(s.current.subfolder) }
  }, [s])

  if (!s) return null
  const connected = s.current.kind === 'obsidian'
  const yuri = (window as any).yuri
  const pick = async () => { const p = await yuri?.pickFolder?.(); if (p) setVaultPath(p) }
  const apply = (memoryVault: Record<string, unknown>, moveExisting: boolean) => {
    onSend({ type: 'update_vault_settings', memoryVault, moveExisting })
    setConfirm(null)
  }

  return (
    <div className="vaultset">
      <p className="hint">
        {connected ? <>Connected to Obsidian — her notes are in <code>{s.roots.writeRoot}</code>, and she can read the rest of the vault.</>
          : <>Managed by Yuri in <code>{s.roots.writeRoot}</code>.</>}
        {!s.writeAvailable && <strong className="warn"> The vault folder is missing — reconnect it below.</strong>}
      </p>
      {s.detectedVaults.length > 0 && (
        <div className="field">
          <label htmlFor="vault-detected">Obsidian vaults on this Mac</label>
          <select id="vault-detected" value={vaultPath} onChange={(e) => setVaultPath(e.target.value)}>
            <option value="">Choose…</option>
            {s.detectedVaults.map((v) => <option key={v.path} value={v.path}>{v.name} — {v.path}</option>)}
          </select>
        </div>
      )}
      <div className="fgrid">
        <div className="field">
          <label htmlFor="vault-path">Vault folder</label>
          <input id="vault-path" type="text" value={vaultPath} onChange={(e) => setVaultPath(e.target.value)} placeholder="/Users/you/Documents/MyVault" />
        </div>
        <div className="field">
          <label htmlFor="vault-sub">Her folder inside it</label>
          <input id="vault-sub" type="text" value={subfolder} onChange={(e) => setSubfolder(e.target.value)} />
        </div>
      </div>
      <div className="row">
        <button type="button" className="btn" onClick={pick}>Choose folder…</button>
        <button type="button" className="btn primary" disabled={!vaultPath.trim()}
          onClick={() => setConfirm({ memoryVault: { kind: 'obsidian', vaultPath: vaultPath.trim(), subfolder: subfolder.trim() || 'Yuri' } })}>
          {connected ? 'Update' : 'Connect Obsidian'}
        </button>
        {connected && (
          <>
            <button type="button" className="btn" onClick={() => yuri?.openExternalUri?.(`obsidian://open?path=${encodeURIComponent(s.roots.writeRoot)}`)}>Open in Obsidian</button>
            <button type="button" className="btn" onClick={() => setConfirm({ memoryVault: { kind: 'app' } })}>Disconnect</button>
          </>
        )}
      </div>
      {confirm && (
        <div className="confirm">
          <p>Move her existing notes to the new location? Files already there are never overwritten.</p>
          <button type="button" className="btn primary" onClick={() => apply(confirm.memoryVault, true)}>Move notes</button>
          <button type="button" className="btn" onClick={() => apply(confirm.memoryVault, false)}>Start empty there</button>
          <button type="button" className="btn" onClick={() => setConfirm(null)}>Cancel</button>
        </div>
      )}
    </div>
  )
}
```

**Class names:** before using `btn`, `primary`, `row`, `hint` and `confirm`, check them against the existing classes in `styles/forms.css` with `grep -n "^\.btn\|^\.row\|^\.hint" apps/desktop-ui/src/renderer/styles/*.css`. Swap in the names that file actually uses, and never invent design tokens.

- [ ] **Step 6: Render it in `SettingsView.tsx`.** Add a section next to the others:

```tsx
      <Section title="Memory vault">
        <MemoryVaultSettings onSend={props.onSend} />
      </Section>
```

Import `MemoryVaultSettings` alongside the existing `SettingsSections` imports, and use the same props access pattern as the rest of `SettingsView`.

- [ ] **Step 7: Verify.**

Run: `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test`
Expected: no errors; existing tests PASS.

**Manual check:** run `pnpm dev` → Settings → Memory vault.
- The detected `Yuri-brain` vault is listed.
- Connect → Move notes, then check that `<vault>/Yuri/projects/...` exists on disk.
- Disconnect, and check the notes move back to `~/.yuri/vault`.

---

# Phase 2 — Building memory

### Task 8: Note editing (`mergeBullets`, `removeBullets`, `listBullets`, `appendLogEntry`, `semanticFilter`)

**Files:**
- Create: `apps/daemon/src/vault/note-edit.ts`
- Test: `apps/daemon/src/vault/note-edit.test.ts`

**Interfaces:**
- Produces:
  - `listBullets(md: string, opts?: { includeArchive?: boolean }): string[]`. Returns the text of top-level `- ` bullets, excluding those under `## Archive` unless asked.
  - `mergeBullets(md: string, bullets: string[], cap?: number): { md: string; added: string[] }`. Cap defaults to 60.
  - `removeBullets(md: string, needle: string): { md: string; removed: number }`
  - `interface LogEntry { at: Date; agent: string; status: string; task: string; outcome?: string; files?: string[] }`
  - `appendLogEntry(md: string, e: LogEntry, keep?: number): string`. Keep defaults to 30.
  - `semanticFilter(existing: string[], candidates: string[], embed: (t: string) => Promise<Float32Array | null>, threshold?: number): Promise<string[]>`. Threshold defaults to 0.9.
  - `touchUpdated(md: string, source?: string): string`. Sets frontmatter `updated` and appends `source` to `sources`.

- [ ] **Step 1: Write the failing test.** Create `apps/daemon/src/vault/note-edit.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { appendLogEntry, listBullets, mergeBullets, removeBullets, semanticFilter, touchUpdated } from './note-edit';
import { parseNote } from './note-format';

const base = '---\ntitle: Conventions\n---\n# Conventions\n\nPart of [[app]].\n\n- use pnpm\n';

describe('mergeBullets', () => {
  it('adds new bullets, skips normalized duplicates, keeps hand-written content', () => {
    const r = mergeBullets(base, ['Use PNPM.', 'never mock the DB', '  ']);
    expect(r.added).toEqual(['never mock the DB']);
    expect(r.md).toContain('Part of [[app]].');
    expect(listBullets(r.md)).toEqual(['use pnpm', 'never mock the DB']);
  });

  it('moves the oldest bullets to ## Archive past the cap, and archived ones are not re-added', () => {
    let md = base;
    md = mergeBullets(md, ['b', 'c'], 2).md;
    expect(listBullets(md)).toEqual(['b', 'c']);
    expect(listBullets(md, { includeArchive: true })).toEqual(['b', 'c', 'use pnpm']);
    expect(md.indexOf('## Archive')).toBeGreaterThan(md.indexOf('- c'));
    expect(mergeBullets(md, ['use pnpm'], 2).added).toEqual([]);
  });

  it('recreates a missing frontmatter-less file sensibly', () => {
    expect(listBullets(mergeBullets('', ['x']).md)).toEqual(['x']);
  });
});

describe('removeBullets', () => {
  it('removes matching bullets case-insensitively', () => {
    const r = removeBullets(base, 'PNPM');
    expect(r.removed).toBe(1);
    expect(listBullets(r.md)).toEqual([]);
  });
});

describe('appendLogEntry', () => {
  it('puts the newest first and rolls the oldest into Earlier', () => {
    let md = '# Work log\n';
    for (let i = 1; i <= 3; i++) {
      md = appendLogEntry(md, { at: new Date(Date.UTC(2026, 9, i, 10, 0)), agent: 'opencode', status: 'completed', task: `task ${i}\nmore`, outcome: 'ok', files: ['a.ts'] }, 2);
    }
    expect(md.indexOf('task 3')).toBeLessThan(md.indexOf('task 2'));
    expect(md).not.toContain('task 1');
    expect(md).toContain('## Earlier');
    expect(md).toContain('- 2026-10: 1 entry');
    expect(md).toContain('Files: a.ts');
    expect(md).not.toContain('more');
  });
});

describe('semanticFilter', () => {
  it('drops candidates too close to an existing bullet, and passes everything through when embedding fails', async () => {
    const vecs: Record<string, number[]> = { 'use pnpm': [1, 0], 'pnpm only': [0.99, 0.05], 'no mocks': [0, 1] };
    const embed = async (t: string) => (vecs[t] ? new Float32Array(vecs[t]) : null);
    expect(await semanticFilter(['use pnpm'], ['pnpm only', 'no mocks'], embed)).toEqual(['no mocks']);
    expect(await semanticFilter(['use pnpm'], ['zzz'], async () => null)).toEqual(['zzz']);
  });
});

describe('touchUpdated', () => {
  it('stamps updated and appends unique sources', () => {
    const md = touchUpdated(touchUpdated(base, 'conv:1'), 'conv:1');
    const fm = parseNote(md, 'x').frontmatter;
    expect(typeof fm.updated).toBe('string');
    expect(fm.sources).toEqual(['conv:1']);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/vault/note-edit.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement it.** Create `apps/daemon/src/vault/note-edit.ts`:

```ts
// apps/daemon/src/vault/note-edit.ts
//
// Editing her notes without trampling the user's: new bullets go just above
// "## Archive" (or at the end), everything else in the file is left as written.

import { cosineSim } from '@yuri/memory-engine';
import { parseNote, renderNote } from './note-format';

const ARCHIVE = '## Archive';

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function split(md: string): { fm: ReturnType<typeof parseNote>['frontmatter'] | null; body: string } {
  if (!md.startsWith('---\n')) return { fm: null, body: md };
  const p = parseNote(md, '');
  return { fm: p.frontmatter, body: p.body };
}

function join(fm: ReturnType<typeof parseNote>['frontmatter'] | null, body: string): string {
  return fm ? renderNote(fm, body) : body;
}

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
  const { fm, body } = split(md);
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
  let archiveAt = lines.findIndex((l) => l.trim() === ARCHIVE);
  const activeEnd = archiveAt === -1 ? lines.length : archiveAt;
  const active = lines.slice(0, activeEnd);
  while (active.length && !active[active.length - 1].trim()) active.pop();
  active.push(...added.map((a) => `- ${a}`));
  const archive = archiveAt === -1 ? [] : lines.slice(archiveAt + 1).filter((l) => l.trim());

  const bulletIdx = active.map((l, i) => (/^- /.test(l) ? i : -1)).filter((i) => i >= 0);
  const overflow = bulletIdx.length - cap;
  if (overflow > 0) {
    const drop = new Set(bulletIdx.slice(0, overflow));
    archive.unshift(...bulletIdx.slice(0, overflow).map((i) => active[i]));
    for (let i = active.length - 1; i >= 0; i--) if (drop.has(i)) active.splice(i, 1);
  }
  const outBody = [...active, ...(archive.length ? ['', ARCHIVE, '', ...archive] : [])].join('\n') + '\n';
  return { md: join(fm, outBody), added };
}

export function removeBullets(md: string, needle: string): { md: string; removed: number } {
  const n = needle.toLowerCase().trim();
  if (!n) return { md, removed: 0 };
  const { fm, body } = split(md);
  const lines = body.split('\n');
  const kept = lines.filter((l) => !(/^- /.test(l) && l.toLowerCase().includes(n)));
  return { md: join(fm, kept.join('\n')), removed: lines.length - kept.length };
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
  const { fm, body } = split(md);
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
  const sections = rest.split(/\n(?=## )/).filter((s) => s.trim());
  const earlierIdx = sections.findIndex((s) => s.startsWith('## Earlier'));
  const earlier = earlierIdx === -1 ? '' : sections.splice(earlierIdx, 1)[0];
  const entries = [entry, ...sections];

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
  return join(fm, [head, ...entries, ...(earlierOut ? [earlierOut] : [])].join('\n\n') + '\n');
}

export async function semanticFilter(
  existing: string[], candidates: string[], embed: (t: string) => Promise<Float32Array | null>, threshold = 0.9,
): Promise<string[]> {
  if (!existing.length || !candidates.length) return candidates;
  const ex = (await Promise.all(existing.map(embed))).filter((v): v is Float32Array => !!v);
  if (!ex.length) return candidates;
  const out: string[] = [];
  for (const c of candidates) {
    const v = await embed(c);
    if (!v || !ex.some((e) => cosineSim(e, v) >= threshold)) out.push(c);
  }
  return out;
}

export function touchUpdated(md: string, source?: string): string {
  const { fm, body } = split(md);
  if (!fm) return md;
  const sources = Array.isArray(fm.sources) ? [...fm.sources] : [];
  if (source && !sources.includes(source)) sources.push(source);
  return renderNote({ ...fm, updated: new Date().toISOString(), ...(sources.length ? { sources: sources.slice(-20) } : {}) }, body);
}
```

- [ ] **Step 4: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/vault/note-edit.test.ts`
Expected: PASS. If the `## Earlier` formatting test is off by whitespace only, fix the implementation.

- [ ] **Step 5: Verify.** Run: `pnpm --filter @yuri/daemon typecheck`

---

### Task 9: `projectNotes` in the extract call, and applying them

**Files:**
- Modify: `apps/daemon/src/brain/extract-memory.ts`
- Test: `apps/daemon/src/brain/extract-memory.test.ts` (create)
- Modify: `apps/daemon/src/projects/project-memory.ts` (add `digestForExtract` and `applyNoteUpdates`)
- Modify: `apps/daemon/src/projects/project-memory.test.ts`
- Modify: `apps/daemon/src/server.ts` (`summarizeConversation`)

**Interfaces:**
- Consumes: `mergeBullets`, `semanticFilter`, `touchUpdated`, `listBullets` (Task 8); `noteRel`, `noteSkeleton`, `NOTE_TITLES` (Task 5).
- Produces:
  - `interface ProjectNoteUpdate { project: string; note: string; bullets: string[] }`
  - `ExtractionContext.projects?: Array<{ slug: string; name: string; known: string }>`
  - `ExtractionResult.projectNotes: ProjectNoteUpdate[]`
  - `ProjectMemory.digestForExtract(slug: string): string`
  - `ProjectMemory.applyNoteUpdates(updates: ProjectNoteUpdate[], source: string, embed?: (t: string) => Promise<Float32Array | null>): Promise<number>`

- [ ] **Step 1: Write the failing tests.**

Create `apps/daemon/src/brain/extract-memory.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import type { StoredMessage } from '@yuri/memory-engine';

vi.mock('./recall', () => ({ embedText: async () => null }));
vi.mock('@yuri/memory-engine', async (orig) => {
  const real: any = await orig();
  return { ...real, persistentMemory: { upsertMemory: () => ({ created: true }) } };
});

const { extractAndStoreMemories } = await import('./extract-memory');

const msg = (role: 'user' | 'assistant', content: string): StoredMessage => ({ id: content, conversationId: 'c', role, content, ts: 1 });

describe('extractAndStoreMemories projectNotes', () => {
  it('asks for project notes only for listed projects and returns them', async () => {
    let prompt = '';
    const provider = {
      generateStructured: async (req: any) => {
        prompt = req.userText;
        expect(req.schema.required).toContain('projectNotes');
        return { data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [{ project: 'app-1', note: 'gotchas', bullets: ['vite needs --force after lockfile change'] }, { project: 'other', note: 'x', bullets: ['y'] }] } };
      },
    } as any;
    const r = await extractAndStoreMemories(provider, 'm', [msg('user', 'the vite cache bit us again today, remember that'), msg('assistant', 'noted')], {
      projects: [{ slug: 'app-1', name: 'App', known: 'conventions: use pnpm' }],
    });
    expect(prompt).toContain('PROJECTS TOUCHED');
    expect(prompt).toContain('app-1 (App)');
    expect(prompt).toContain('use pnpm');
    expect(r.projectNotes).toEqual([{ project: 'app-1', note: 'gotchas', bullets: ['vite needs --force after lockfile change'] }]);
  });

  it('returns no project notes when no project was touched', async () => {
    const provider = { generateStructured: async () => ({ data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [{ project: 'x', note: 'y', bullets: ['z'] }] } }) } as any;
    const r = await extractAndStoreMemories(provider, 'm', [msg('user', 'a long enough message here'), msg('assistant', 'ok')]);
    expect(r.projectNotes).toEqual([]);
  });
});
```

Append this to `project-memory.test.ts`:

```ts
describe('ProjectMemory notes', () => {
  it('applies updates to fixed notes and topics, creating skeletons, and digests them', async () => {
    const rec = projects.touch(repo);
    pm.refreshHub(rec);
    const added = await pm.applyNoteUpdates([
      { project: rec.slug, note: 'conventions', bullets: ['use pnpm', 'use pnpm'] },
      { project: rec.slug, note: 'Auth Flow', bullets: ['tokens live in keychain'] },
      { project: 'unknown-slug', note: 'gotchas', bullets: ['ignored'] },
    ], 'conv:1');
    expect(added).toBe(2);
    expect(vault.read(`projects/${rec.slug}/conventions.md`)).toContain('- use pnpm');
    expect(vault.read(`projects/${rec.slug}/topics/auth-flow.md`)).toContain('title: Auth Flow');
    const digest = pm.digestForExtract(rec.slug);
    expect(digest).toContain('conventions: use pnpm');
    expect(digest).toContain('Auth Flow');
  });
});
```

- [ ] **Step 2: Run them and confirm they fail.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/brain/extract-memory.test.ts src/projects/project-memory.test.ts`
Expected: FAIL. `projectNotes` is undefined and `applyNoteUpdates` is not a function.

- [ ] **Step 3: Extend `extract-memory.ts`.**
  1. Add `projectNotes` to `MEMORY_SCHEMA.properties`, and append `'projectNotes'` to `required`:

     ```ts
         projectNotes: {
           type: 'array',
           items: {
             type: 'object',
             properties: { project: { type: 'string' }, note: { type: 'string' }, bullets: { type: 'array', items: { type: 'string' } } },
             required: ['project', 'note', 'bullets'],
           },
         },
     ```
  2. Add `projects?: Array<{ slug: string; name: string; known: string }>;` to `ExtractionContext`.
  3. Add this type, and `projectNotes: ProjectNoteUpdate[];` to `ExtractionResult`:

     ```ts
     export interface ProjectNoteUpdate { project: string; note: string; bullets: string[] }
     ```
  4. Set `projectNotes: []` in `empty`.
  5. Add this before the `'Respond ONLY with a JSON object ...'` line of the prompt:

     ```ts
             '- projectNotes: NEW durable knowledge about the code projects listed under PROJECTS TOUCHED — how the code is built (note "architecture"), rules and style (note "conventions"), choices made and why (note "decisions"), traps and their fixes (note "gotchas"), or a short topic name for anything else. Each bullet one self-contained line naming files or commands. Skip anything already listed under KNOWN for that project, anything transient, and any project not listed. Empty array if none.\n' +
     ```
  6. Change the shape hint to `{"summary": string, "facts": string[], "preferences": string[], "state": string, "projectNotes": {"project": string, "note": string, "bullets": string[]}[]}`.
  7. Add this after the `RECENT AGENT WORK` line:

     ```ts
             `PROJECTS TOUCHED:\n${ctx.projects?.length ? ctx.projects.map((p) => `- ${p.slug} (${p.name})\n  KNOWN:\n${p.known.split('\n').map((l) => `    ${l}`).join('\n')}`).join('\n') : '(none — return an empty projectNotes)'}\n\n` +
     ```
  8. In the parsed type, add `projectNotes?: ProjectNoteUpdate[]`. Before the return, compute:

     ```ts
         const allowed = new Set((ctx.projects ?? []).map((p) => p.slug));
         const projectNotes = (parsed.projectNotes ?? [])
           .filter((u) => allowed.has(u?.project) && typeof u.note === 'string' && Array.isArray(u.bullets))
           .map((u) => ({ project: u.project, note: u.note.trim(), bullets: u.bullets.filter((b) => typeof b === 'string' && b.trim()) }))
           .filter((u) => u.note && u.bullets.length);
     ```

     Then add `projectNotes` to the returned object.

- [ ] **Step 4: Add `digestForExtract` and `applyNoteUpdates` to `ProjectMemory`.**

Extend the imports:

```ts
import { listBullets, mergeBullets, semanticFilter, touchUpdated } from '../vault/note-edit';
import { NOTE_TITLES, PROJECT_NOTES, hubRel, noteRel, noteSkeleton } from './project-notes';
import type { ProjectNoteUpdate } from '../brain/extract-memory';
```

Add these methods:

```ts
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
    for (const u of updates) {
      const record = this.deps.projects.get(u.project);
      if (!record) continue;
      const rel = noteRel(record.slug, u.note);
      const kind = (PROJECT_NOTES as readonly string[]).includes(u.note.toLowerCase()) ? u.note.toLowerCase() : 'topic';
      const title = kind === 'topic' ? u.note.trim() : NOTE_TITLES[kind as keyof typeof NOTE_TITLES];
      const current = this.deps.vault.read(rel) ?? noteSkeleton(title, record.slug, kind);
      const fresh = embed ? await semanticFilter(listBullets(current, { includeArchive: true }), u.bullets, embed) : u.bullets;
      const { md, added } = mergeBullets(current, fresh);
      if (!added.length) continue;
      this.deps.vault.write(rel, touchUpdated(md, source));
      total += added.length;
    }
    return total;
  }
```

- [ ] **Step 5: Wire it into `summarizeConversation` in `server.ts`.** Replace the `extractAndStoreMemories(...)` call with:

```ts
        const touched = this.vaultIndex.projectsForConversation(convId)
          .map((slug) => this.projectStore.get(slug))
          .filter((p): p is ProjectRecord => !!p);
        const result = await extractAndStoreMemories(provider, model, transcript, {
          previousState: this.readWorkingState().text,
          recentWork: buildRecentWorkBlock(this.workLog.recent(5)),
          projects: touched.map((p) => ({ slug: p.slug, name: p.name, known: this.projectMemory.digestForExtract(p.slug) })),
        });
        if (result.projectNotes.length) {
          try {
            const n = await this.projectMemory.applyNoteUpdates(result.projectNotes, `conv:${convId}`, (t) => this.pooledEmbed(t));
            if (n) activityLog.record({ kind: 'system', status: 'ok', title: 'memory · project notes', detail: `${n} new note(s) for ${touched.map((p) => p.name).join(', ')}` });
          } catch (err) { this.reportVaultError(err); }
        }
```

- [ ] **Step 6: Run the tests and confirm they pass.**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS.

- [ ] **Step 7: Verify.** Run: `pnpm --filter @yuri/daemon typecheck`

---

### Task 10: Job log entries, and the `note` param on `update_project_notes`

**Files:**
- Modify: `apps/daemon/src/projects/project-memory.ts` (add `appendLog` and `editNote`)
- Modify: `apps/daemon/src/projects/project-memory.test.ts`
- Modify: `apps/daemon/src/server.ts` (`recordWork`, `editProjectNotes`)
- Modify: `apps/daemon/src/agents/tool-agent.ts`
  - `ProjectHooks.editNotes` signature
  - `update_project_notes` tool

**Interfaces:**
- Produces:
  - `ProjectMemory.appendLog(slug: string, e: LogEntry): void`
  - `ProjectMemory.editNote(record: ProjectRecord, note: string, text: string, action: 'add' | 'remove'): string`. Returns a status line.
  - `ProjectHooks.editNotes(dir: string | undefined, note: string, text: string, action: 'add' | 'remove'): string`. `note` accepts `"rules" | "tasks" | "notes" | "overview"` (the hub sections) or any note or topic name.

- [ ] **Step 1: Write the failing test.** Append this to `project-memory.test.ts`:

```ts
describe('ProjectMemory log and edits', () => {
  it('appends job entries and edits hub sections and notes', () => {
    const rec = projects.touch(repo);
    pm.refreshHub(rec);
    pm.appendLog(rec.slug, { at: new Date(Date.UTC(2026, 9, 15, 14, 2)), agent: 'claude', status: 'completed', task: 'add login', outcome: 'done', files: ['src/login.ts'] });
    expect(vault.read(`projects/${rec.slug}/log.md`)).toContain('## 2026-10-15 14:02 · claude · ✅ completed');
    expect(pm.editNote(rec, 'rules', 'always pnpm', 'add')).toMatch(/Saved/);
    expect(pm.hub(rec)).toContain('- always pnpm');
    expect(pm.editNote(rec, 'conventions', 'never mock the DB', 'add')).toMatch(/Saved/);
    expect(pm.editNote(rec, 'conventions', 'never mock the DB', 'add')).toMatch(/Already/);
    expect(pm.editNote(rec, 'conventions', 'mock', 'remove')).toMatch(/Removed/);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/projects/project-memory.test.ts`
Expected: FAIL, `appendLog` is not a function.

- [ ] **Step 3: Implement the methods** in `ProjectMemory`. Add `appendLogEntry`, `removeBullets` and `type LogEntry` to the note-edit import, and add `editSection, type NoteSection` to the project-context import.

```ts
  appendLog(slug: string, e: LogEntry): void {
    const rel = noteRel(slug, 'log');
    const current = this.deps.vault.read(rel) ?? noteSkeleton(NOTE_TITLES.log, slug, 'log');
    this.deps.vault.write(rel, touchUpdated(appendLogEntry(current, e)));
  }

  editNote(record: ProjectRecord, note: string, text: string, action: 'add' | 'remove'): string {
    const n = note.trim().toLowerCase();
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
```

`editSection` works on a full file string including frontmatter, because it scans for `## ` headings, so passing the hub markdown is safe.

- [ ] **Step 4: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/projects/project-memory.test.ts`
Expected: PASS.

- [ ] **Step 5: Update the tool and the hook.**
  1. **`ProjectHooks` type.** In `tool-agent.ts`, change the `editNotes` signature in `ProjectHooks` to `editNotes(dir: string | undefined, note: string, text: string, action: 'add' | 'remove'): string;`.
  2. **`update_project_notes` description and parameters.** Replace them with:

     ```ts
           description: 'Save something lasting about a code project to Yuri\'s project memory, which you are given whenever that project is active and which is passed to coding agents. note: "rules" (rules the user states), "tasks" (to-dos; remove when done), "notes", "overview", or a knowledge note — "architecture", "conventions", "decisions", "gotchas" — or any short topic name (e.g. "auth flow"), which becomes its own note.',
           parameters: {
             note: param('string', 'Where it goes: rules, tasks, notes, overview, architecture, conventions, decisions, gotchas, or a topic name', true),
             text: param('string', 'One short self-contained line (or, to remove, words from it)', true),
             action: param('string', '"add" (default) or "remove"'),
             projectPath: param('string', 'The project folder. Omit for the active project.'),
           },
     ```
  3. **Handler.** Replace the `section` validation with:

     ```ts
             const note = String(args.note ?? args.section ?? '').trim();
             if (!note) return { id: crypto.randomUUID(), name: 'update_project_notes', success: false, error: 'note is required' };
     ```

     Then pass `note` instead of `section` to `editNotes`.
  4. **Server side.** In `server.ts`, change `editProjectNotes(dir, section: NoteSection, ...)` to `editProjectNotes(dir: string | undefined, note: string, text: string, action: 'add' | 'remove'): string`. Keep the record lookup. Replace everything after `if (!record) return ...` with:

     ```ts
         try { return this.projectMemory.editNote(record, note, text, action); }
         catch (err) { this.reportVaultError(err); return `Error: ${(err as Error).message}`; }
     ```

     Update the `setProjectHooks` call accordingly, and remove the unused `editSection` / `NoteSection` imports from `server.ts`.
  5. **Log entries in `recordWork`.** After the `this.workLog.record({...})` call, add:

     ```ts
         const project = job.cwd ? this.projectStore.findByPath(job.cwd) : undefined;
         if (project) {
           try {
             this.projectMemory.appendLog(project.slug, {
               at: new Date(job.endTime ?? Date.now()), agent: job.agent, status: job.status,
               task: job.task, outcome: outcome || undefined, files,
             });
           } catch (err) { this.reportVaultError(err); }
         }
     ```

- [ ] **Step 6: Verify.**

Run: `pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon test`

---

### Task 11: Bootstrap — studying a new project with opencode

**Files:**
- Create: `apps/daemon/src/projects/bootstrap.ts`
- Test: `apps/daemon/src/projects/bootstrap.test.ts`
- Modify: `apps/daemon/src/projects/project-memory.ts` (add `maybeBootstrap`)
- Modify: `apps/daemon/src/server.ts` (`noteProject`)

**Interfaces:**
- Produces:
  - `BOOTSTRAP_PROMPT: string`
  - `parseBootstrapAnswer(text: string): { overview: string[]; architecture: string[]; conventions: string[] }`
  - `shouldBootstrap(o: { hasArchitecture: boolean; lastAttemptAt?: number; now: number; running: boolean }): boolean`
  - `ProjectMemory.maybeBootstrap(record: ProjectRecord, run: (prompt: string, cwd: string) => Promise<string>): Promise<'skipped' | 'done' | 'failed'>`

- [ ] **Step 1: Write the failing test.** Create `apps/daemon/src/projects/bootstrap.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { parseBootstrapAnswer, shouldBootstrap } from './bootstrap';

describe('parseBootstrapAnswer', () => {
  it('reads the three sections in any heading level/case and ignores chatter', () => {
    const text = 'Sure! Here you go.\n\n## Overview\n- A voice assistant (README.md)\n\n### architecture\n* daemon ⇄ UI over WS (apps/daemon/src/server.ts)\n- SQLite store\n\n## Conventions\n- pnpm only\n\nHope that helps';
    expect(parseBootstrapAnswer(text)).toEqual({
      overview: ['A voice assistant (README.md)'],
      architecture: ['daemon ⇄ UI over WS (apps/daemon/src/server.ts)', 'SQLite store'],
      conventions: ['pnpm only'],
    });
  });
  it('returns empty sections for an unusable answer', () => {
    expect(parseBootstrapAnswer('I could not read the repo.')).toEqual({ overview: [], architecture: [], conventions: [] });
  });
});

describe('shouldBootstrap', () => {
  const day = 86_400_000;
  it('runs once per day for projects without an architecture note, one at a time', () => {
    expect(shouldBootstrap({ hasArchitecture: false, now: day * 10, running: false })).toBe(true);
    expect(shouldBootstrap({ hasArchitecture: true, now: day * 10, running: false })).toBe(false);
    expect(shouldBootstrap({ hasArchitecture: false, lastAttemptAt: day * 10 - 1000, now: day * 10, running: false })).toBe(false);
    expect(shouldBootstrap({ hasArchitecture: false, lastAttemptAt: day * 8, now: day * 10, running: false })).toBe(true);
    expect(shouldBootstrap({ hasArchitecture: false, now: day * 10, running: true })).toBe(false);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/projects/bootstrap.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `bootstrap.ts`.**

```ts
// apps/daemon/src/projects/bootstrap.ts
//
// The first time she works in a project, she studies it once with the user's
// opencode (their providers, not Gemini quota) and seeds its notes. The daemon
// writes the files — opencode only answers.

export const BOOTSTRAP_PROMPT = [
  'Study this repository READ-ONLY (do not edit, create or delete any file, and do not run commands that change anything).',
  'Then answer with EXACTLY these three markdown sections and nothing else:',
  '## Overview — 2-4 bullets: what this project is and who it is for.',
  '## Architecture — 5-12 bullets: the main parts, how they talk to each other, where the entry points are. Cite file paths.',
  '## Conventions — 3-10 bullets: languages, package manager, test/build commands, code style and rules a contributor must follow (check README, CONTRIBUTING, CLAUDE.md, AGENTS.md if present). Cite file paths.',
  'Every bullet is one self-contained line starting with "- ".',
].join('\n');

const SECTIONS = ['overview', 'architecture', 'conventions'] as const;

export function parseBootstrapAnswer(text: string): Record<(typeof SECTIONS)[number], string[]> {
  const out = { overview: [] as string[], architecture: [] as string[], conventions: [] as string[] };
  let current: (typeof SECTIONS)[number] | null = null;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const h = line.match(/^#{1,4}\s+(.+?)\s*$/);
    if (h) {
      const name = h[1].toLowerCase().replace(/[^a-z]/g, '');
      current = (SECTIONS as readonly string[]).includes(name) ? (name as (typeof SECTIONS)[number]) : null;
      continue;
    }
    const b = line.match(/^\s*[-*]\s+(.+)$/);
    if (current && b) out[current].push(b[1].trim());
  }
  return out;
}

const DAY_MS = 86_400_000;

export function shouldBootstrap(o: { hasArchitecture: boolean; lastAttemptAt?: number; now: number; running: boolean }): boolean {
  if (o.hasArchitecture || o.running) return false;
  return o.lastAttemptAt === undefined || o.now - o.lastAttemptAt >= DAY_MS;
}
```

- [ ] **Step 4: Add `maybeBootstrap` to `ProjectMemory`.**

Add `import { BOOTSTRAP_PROMPT, parseBootstrapAnswer, shouldBootstrap } from './bootstrap';`, then add:

```ts
  private bootstrapping = false;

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
      await this.applyNoteUpdates([
        { project: record.slug, note: 'architecture', bullets: parsed.architecture },
        { project: record.slug, note: 'conventions', bullets: parsed.conventions },
      ].filter((u) => u.bullets.length), 'bootstrap');
      for (const b of parsed.overview) this.editNote(record, 'overview', b, 'add');
      return 'done';
    } finally {
      this.bootstrapping = false;
    }
  }
```

Append this test to `project-memory.test.ts`:

```ts
describe('ProjectMemory bootstrap', () => {
  it('seeds notes from the answer once, and records the attempt even on failure', async () => {
    const rec = projects.touch(repo);
    pm.refreshHub(rec);
    const answer = '## Overview\n- a demo app\n## Architecture\n- src/index.ts boots it\n## Conventions\n- vitest for tests';
    expect(await pm.maybeBootstrap(rec, async (_p, cwd) => { expect(cwd).toBe(repo); return answer; })).toBe('done');
    expect(vault.read(`projects/${rec.slug}/architecture.md`)).toContain('src/index.ts boots it');
    expect(pm.hub(rec)).toContain('- a demo app');
    expect(await pm.maybeBootstrap(rec, async () => answer)).toBe('skipped');

    const rec2 = projects.touch(path.join(tmp, 'other'));
    expect(await pm.maybeBootstrap(rec2, async () => 'no idea')).toBe('failed');
    expect(projects.get(rec2.slug)?.bootstrapAttemptedAt).toBeDefined();
    expect(await pm.maybeBootstrap(rec2, async () => answer)).toBe('skipped');
  });
});
```

For `rec2`, the folder `other` doesn't exist; that's fine, because `detectProjectFacts` tolerates missing files. If it throws, create the folder in the test with `fs.mkdirSync`.

- [ ] **Step 5: Trigger bootstrap from `noteProject` in `server.ts`.** After the `refreshHub` try/catch from Task 5, add:

```ts
    void this.projectMemory.maybeBootstrap(record, async (prompt, cwd) => {
      if (!findExecutable('opencode')) throw new Error('opencode is not installed');
      return opencodeBrain.runJob(prompt, cwd, { timeoutMs: 10 * 60_000 });
    }).then((r) => {
      if (r === 'done') activityLog.record({ kind: 'system', status: 'ok', title: 'project · studied', detail: `Wrote first notes for ${record.name}` });
      if (r === 'failed') activityLog.record({ kind: 'error', status: 'failed', title: 'project · study failed', detail: `${record.name}: the answer had no usable sections — will retry tomorrow` });
    }).catch((err) => {
      activityLog.record({ kind: 'error', status: 'failed', title: 'project · study failed', detail: `${record.name}: ${(err as Error).message} — will retry tomorrow` });
    });
```

Add `import { findExecutable } from './system-path';` if it isn't already imported. Each failure is recorded once per project per day, because `markBootstrapAttempt` runs first.

- [ ] **Step 6: Verify.**

Run: `pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon test`

---

# Phase 3 — Delivering context

### Task 12: Vault-based `buildProjectBlock` for Yuri's Live prompt

**Files:**
- Modify: `apps/daemon/src/projects/project-context.ts` (`buildProjectBlock`)
- Modify: `apps/daemon/src/projects/project-context.test.ts`
- Modify: `apps/daemon/src/projects/project-memory.ts` (add `projectBlock` and `recentLog`)
- Modify: `apps/daemon/src/server.ts` (both `buildProjectBlock` call sites)

**Interfaces:**
- Produces:
  - **The parts type:**

    ```ts
    interface ProjectBlockParts {
      hub?: string; conventions: string[]; gotchas: string[]; decisions: string[];
      recentLog: string[]; topics: string[];
    }
    ```
  - `buildProjectBlock(record: ProjectRecord, parts: ProjectBlockParts, cap?: number): string`. The cap defaults to 4000.
  - `ProjectMemory.projectBlock(record: ProjectRecord): string`
  - `ProjectMemory.recentLog(slug: string, n?: number): string[]`

- [ ] **Step 1: Update the test.** Replace the `describe('buildProjectBlock', ...)` block in `project-context.test.ts` with:

```ts
describe('buildProjectBlock', () => {
  const parts = (p: Partial<Parameters<typeof buildProjectBlock>[1]> = {}) => ({
    hub: renderProjectHub(undefined, record, facts), conventions: ['use pnpm'], gotchas: ['vite cache'], decisions: ['sqlite over postgres'],
    recentLog: ['2026-10-15 · claude · completed — add login'], topics: ['Auth flow'], ...p,
  });

  it('names the project, hides markers and frontmatter, and includes every part', () => {
    const out = buildProjectBlock(record, parts());
    expect(out).toContain('--- ACTIVE PROJECT: app ---');
    expect(out).toContain('Stack: TypeScript, React');
    expect(out).not.toContain('<!--');
    expect(out).not.toContain('tags:');
    for (const s of ['use pnpm', 'vite cache', 'sqlite over postgres', 'add login', 'Auth flow', 'read_note']) expect(out).toContain(s);
  });

  it('stays under the cap, keeping the hub and conventions first', () => {
    const many = Array.from({ length: 400 }, (_, i) => `decision number ${i} with some words`);
    const out = buildProjectBlock(record, parts({ decisions: many }), 1500);
    expect(out.length).toBeLessThanOrEqual(1500);
    expect(out).toContain('use pnpm');
  });
});
```

Add `renderProjectHub` to the test's imports.

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/projects/project-context.test.ts`
Expected: FAIL (type mismatch; the old signature takes a string).

- [ ] **Step 3: Rewrite `buildProjectBlock`.** Replace it, and its `PROJECT_BLOCK_CAP` constant, with:

```ts
export interface ProjectBlockParts {
  hub?: string;
  conventions: string[];
  gotchas: string[];
  decisions: string[];
  recentLog: string[];
  topics: string[];
}

/** Prompt cap for one project — her context is shared with everything else. */
const PROJECT_BLOCK_CAP = 4000;

/** The ACTIVE PROJECT section of her prompt (or the mid-session injection), filled in
 *  priority order until the cap: hub, conventions, gotchas, decisions, recent work, topics. */
export function buildProjectBlock(record: ProjectRecord, parts: ProjectBlockParts, cap = PROJECT_BLOCK_CAP): string {
  const head = [
    `--- ACTIVE PROJECT: ${record.name} ---`,
    'The code project the user is working on with you right now — your memory of it. Use it when you dispatch or review work there; save lasting rules, decisions and gotchas with update_project_notes; read a topic note with read_note.',
  ].join('\n');
  const hubBody = parts.hub ? parseNote(parts.hub, record.name).body : '';
  const hub = hubBody.replace(FACTS_START, '').replace(FACTS_END, '').replace(/\n## Memory[\s\S]*$/, '').trim() || `Root: ${record.rootPath}`;
  const section = (title: string, items: string[]) => (items.length ? `${title}:\n${items.map((i) => `- ${i}`).join('\n')}` : '');
  const chunks = [
    hub,
    section('Conventions', parts.conventions),
    section('Gotchas', parts.gotchas),
    section('Decisions', parts.decisions),
    section('Recent work here', parts.recentLog),
    parts.topics.length ? `Topic notes (read_note): ${parts.topics.join(', ')}` : '',
  ].filter(Boolean);
  let out = head;
  for (const c of chunks) {
    const next = `${out}\n\n${c}`;
    if (next.length <= cap) { out = next; continue; }
    const room = cap - out.length - 20;
    if (room > 80) out = `${out}\n\n${c.slice(0, room)}\n… (more in notes)`;
    break;
  }
  return out.slice(0, cap);
}
```

- [ ] **Step 4: Add `recentLog` and `projectBlock` to `ProjectMemory`.**

Add this import: `import { buildProjectBlock } from './project-context';`

```ts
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
```

- [ ] **Step 5: Use it in `server.ts`.**
  1. In `noteProject`, change the injection to `buildProjectBlock(record, md)` → `this.projectMemory.projectBlock(record)`.
  2. At connect, change `recentProject ? buildProjectBlock(recentProject, this.projectMemory.hub(recentProject)) : ''` to `recentProject ? this.projectMemory.projectBlock(recentProject) : ''`.
  3. Before that connect-time line, add `try { this.vault.rescan(); } catch (err) { this.reportVaultError(err); }`, so edits made in Obsidian are picked up at session start.
  4. Remove `buildProjectBlock` from `server.ts`'s imports.

- [ ] **Step 6: Run the tests and confirm they pass.**

Run: `pnpm --filter @yuri/daemon test && pnpm --filter @yuri/daemon typecheck`
Expected: PASS.

---

### Task 13: The agent brief, wired into `dispatch_subagent` and `think`

**Files:**
- Create: `apps/daemon/src/projects/agent-brief.ts`
- Test: `apps/daemon/src/projects/agent-brief.test.ts`
- Modify: `apps/daemon/src/vault/vault-service.ts` (add `rankForTask`)
- Modify: `apps/daemon/src/vault/vault-service.test.ts`
- Modify: `apps/daemon/src/projects/project-memory.ts` (add `briefFor`)
- Modify: `apps/daemon/src/job-manager.ts`
  - `Job.brief`
  - `dispatch` opts
  - a composed prompt for the three agents
- Modify: `apps/daemon/src/agents/tool-agent.ts`
  - `ProjectHooks.briefFor`
  - `dispatch_subagent`
  - `think`
- Modify: `apps/daemon/src/server.ts` (`setProjectHooks`)
- Modify: `apps/desktop-ui/src/renderer/stores/jobs.ts` (`JobInfo.brief?`)
- Modify: `apps/desktop-ui/src/renderer/components/shell/JobPanel.tsx`

**Interfaces:**
- Produces:
  - **The brief input:**

    ```ts
    interface BriefInput {
      name: string; facts: string[]; rules: string[]; conventions: string[]; gotchas: string[];
      relevant: Array<{ title: string; path: string; excerpt: string }>; recentLog: string[];
    }
    ```
  - `buildAgentBrief(input: BriefInput, budgetChars?: number): string`. The budget defaults to 6000.
  - `composeAgentPrompt(task: string, brief?: string): string`
  - `VaultService.rankForTask(task: string, opts: { projectSlug?: string; k?: number }): Promise<Array<{ title: string; path: string; excerpt: string }>>`
  - `ProjectMemory.briefFor(record: ProjectRecord, task: string): Promise<string>`
  - `ProjectHooks.briefFor?(dir: string | undefined, task: string): Promise<string | undefined>`. When `dir` is undefined, it uses the active project.
  - `Job.brief?: string`
  - `jobManager.dispatch(agent, task, cwd, { model, resume, brief })`

- [ ] **Step 1: Write the failing tests.**

Create `apps/daemon/src/projects/agent-brief.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { buildAgentBrief, composeAgentPrompt } from './agent-brief';

const input = {
  name: 'App', facts: ['Stack: TypeScript', 'Package manager: pnpm'], rules: ['never push to main'],
  conventions: ['use vitest'], gotchas: ['vite cache needs --force'],
  relevant: [{ title: 'Auth flow', path: 'projects/app/topics/auth-flow.md', excerpt: 'tokens in keychain' }],
  recentLog: ['2026-10-15 · claude · completed — add login'],
};

describe('buildAgentBrief', () => {
  it('includes every section under the stale-warning header', () => {
    const b = buildAgentBrief(input);
    expect(b.startsWith("## Project context (from Yuri's memory of App — may be stale; the code wins)")).toBe(true);
    for (const s of ['Package manager: pnpm', 'never push to main', 'use vitest', 'vite cache', 'Auth flow (projects/app/topics/auth-flow.md): tokens in keychain', 'add login']) expect(b).toContain(s);
  });
  it('omits empty sections and respects the budget, keeping rules before recent work', () => {
    const b = buildAgentBrief({ ...input, gotchas: [], recentLog: Array.from({ length: 200 }, (_, i) => `entry ${i} ${'x'.repeat(50)}`) }, 800);
    expect(b.length).toBeLessThanOrEqual(800);
    expect(b).not.toContain('Gotchas');
    expect(b).toContain('never push to main');
  });
});

describe('composeAgentPrompt', () => {
  it('prepends the brief and labels the task, or passes the task through', () => {
    expect(composeAgentPrompt('do x')).toBe('do x');
    expect(composeAgentPrompt('do x', 'BRIEF')).toBe('BRIEF\n\n## Your task\ndo x');
  });
});
```

Append this to `vault-service.test.ts`:

```ts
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
```

The second query has no embedding key, so it exercises the FTS fallback ("sqlite" matches the DB note's body).

- [ ] **Step 2: Run them and confirm they fail.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/projects/agent-brief.test.ts src/vault/vault-service.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `agent-brief.ts`.**

```ts
// apps/daemon/src/projects/agent-brief.ts
//
// The compact project context prepended to every coding agent's task, so opencode,
// Claude Code and Gemini CLI start a job knowing what Yuri knows about the repo.

export interface BriefInput {
  name: string;
  facts: string[];
  rules: string[];
  conventions: string[];
  gotchas: string[];
  relevant: Array<{ title: string; path: string; excerpt: string }>;
  recentLog: string[];
}

export function buildAgentBrief(input: BriefInput, budgetChars = 6000): string {
  const list = (title: string, items: string[]) => (items.length ? `${title}:\n${items.map((i) => `- ${i}`).join('\n')}` : '');
  const parts = [
    `## Project context (from Yuri's memory of ${input.name} — may be stale; the code wins)`,
    input.facts.join(' · '),
    list('Key rules', input.rules),
    list('Conventions', input.conventions),
    list('Gotchas', input.gotchas),
    list('Relevant notes', input.relevant.map((r) => `${r.title} (${r.path}): ${r.excerpt}`)),
    list('Recent work', input.recentLog),
  ].filter(Boolean);
  let out = '';
  for (const p of parts) {
    const next = out ? `${out}\n\n${p}` : p;
    if (next.length <= budgetChars) { out = next; continue; }
    const room = budgetChars - out.length - 4;
    if (room > 60) out = `${out}\n\n${p.slice(0, room - 2)}…`;
    break;
  }
  return out;
}

export function composeAgentPrompt(task: string, brief?: string): string {
  return brief?.trim() ? `${brief.trim()}\n\n## Your task\n${task}` : task;
}
```

- [ ] **Step 4: Implement `rankForTask` in `VaultService`.** Add `import { cosineSim } from '@yuri/memory-engine';`, then:

```ts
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
        for (const { path: p } of pool.map((e) => ({ ...e, score: cosineSim(e.vec, vec) })).filter((e) => e.score > 0.5).sort((a, b) => b.score - a.score).slice(0, k)) {
          const n = this.opts.index.get(p);
          if (n) out.set(p, { title: n.title, path: p, excerpt: n.summary });
        }
      }
    } catch (err) {
      console.error('[YURI:vault] rank by embedding failed:', err);
    }
    if (out.size < k) {
      const hits = [
        ...this.opts.index.search(task, k, { projectSlug: opts.projectSlug, owner: 'yuri' }),
        ...this.opts.index.search(task, k, { owner: 'user' }),
      ];
      for (const h of hits) {
        if (out.size >= k) break;
        if (!out.has(h.path)) out.set(h.path, { title: h.title, path: h.path, excerpt: h.snippet || h.summary });
      }
    }
    return [...out.values()];
  }
```

FTS uses implicit AND over the tokens, so a long task may match nothing. If the test's FTS fallback fails for that reason, change `toFtsQuery`'s join to `' OR '` *only inside* `VaultIndex.search`: build the query as `toFtsQuery(query).split(' ').join(' OR ')`. Keep `ConversationStore`'s AND behaviour untouched.

- [ ] **Step 5: Add `briefFor` to `ProjectMemory`.** Add `import { buildAgentBrief } from './agent-brief';` and `detectProjectFacts` (already imported), then:

```ts
  private hubSection(record: ProjectRecord, heading: string): string[] {
    const md = this.hub(record) ?? '';
    const lines = md.split('\n');
    const h = lines.findIndex((l) => l.trim() === heading);
    if (h === -1) return [];
    const out: string[] = [];
    for (let i = h + 1; i < lines.length && !lines[i].startsWith('## '); i++) {
      const m = lines[i].match(/^- (.+)$/);
      if (m) out.push(m[1].trim());
    }
    return out;
  }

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
```

Add this test to `project-memory.test.ts`:

```ts
describe('ProjectMemory brief', () => {
  it('builds a brief from the hub rules and notes', async () => {
    const rec = projects.touch(repo);
    pm.refreshHub(rec);
    pm.editNote(rec, 'rules', 'never push to main', 'add');
    pm.editNote(rec, 'conventions', 'use vitest', 'add');
    const b = await pm.briefFor(rec, 'add a test');
    expect(b).toContain('never push to main');
    expect(b).toContain('use vitest');
    expect(b).toContain(`Root: ${repo}`);
  });
});
```

- [ ] **Step 6: Make `job-manager.ts` send the brief.**
  1. Add `/** Yuri's project context, prepended to the task the agent receives (shown in its tab). */ brief?: string;` to `Job`.
  2. Change the `dispatch` opts type to `opts: { model?: string; resume?: { sessionId: string; fromJob: string }; brief?: string } = {}`.
  3. Add `import { composeAgentPrompt } from './projects/agent-brief';`.
  4. In `dispatch`, right after the `logFile` line, add:

     ```ts
         const prompt = composeAgentPrompt(task, opts.brief);
         if (opts.brief) fs.appendFileSync(logFile, `${opts.brief}\n---\n`);
     ```

     Leave the `writeFileSync` line before it as is: the log keeps `Task: ${task}`.
  5. Change `args = ['--print', task, ...` to `args = ['--print', prompt, ...`.
  6. Change ``args = [`--prompt=${task}`, ...`` to ``args = [`--prompt=${prompt}`, ...``.
  7. Change `return this.dispatchViaSdk(id, task, cwd || defaultWorkspace, logFile, opts.resume);` to `return this.dispatchViaSdk(id, task, prompt, cwd || defaultWorkspace, logFile, opts.resume, opts.brief);`.
  8. Update `dispatchViaSdk`'s signature to `(id: string, task: string, prompt: string, cwd: string, logFile: string, resume?: {...}, brief?: string)`. Add `brief` to its `job` literal, and call `opencodeBrain.runJob(prompt, cwd, {...})`.
  9. In the CLI path's `job` literal (the object with `task,` around line 237), add `brief: opts.brief,`.

- [ ] **Step 7: Wire the tool side.**
  1. **`ProjectHooks`.** In `tool-agent.ts`, add:

     ```ts
       /** Yuri's compact memory of the project a folder belongs to (the active project when
        *  dir is undefined), for a coding agent's prompt. Undefined when there is none. */
       briefFor?(dir: string | undefined, task: string): Promise<string | undefined>;
     ```
  2. **`dispatch_subagent`.** Replace the `jobManager.dispatch(...)` line with:

     ```ts
               // Not for a continued job: its session already carries the brief it started with.
               const brief = resume ? undefined : await this.projectHooks?.briefFor?.(cwd, String(args.task)).catch(() => undefined);
               const job = jobManager.dispatch(agent as any, args.task as string, cwd, { model, resume, brief });
     ```

     Also add `brief: job.brief ? 'yes' : ''` to the activity `debug.facts` object.
  3. **`think`.** After `const context = await gatherContext(task);`, add:

     ```ts
               // The active project's memory rides along; think still runs in its neutral
               // workspace (a repo cwd makes opencode index the whole project and stall).
               const brief = await this.projectHooks?.briefFor?.(undefined, task).catch(() => undefined);
     ```

     Then change `opencodeBrain.consult(task, context)` to `opencodeBrain.consult(task, brief ? `${brief}\n\n${context}` : context)`.
  4. **`server.ts`.** In `setProjectHooks`, add:

     ```ts
           briefFor: async (dir, task) => {
             const record = dir ? (findProjectRoot(dir) ? this.projectStore.findByPath(findProjectRoot(dir)!) : undefined)
               : this.activeProjectSlug ? this.projectStore.get(this.activeProjectSlug) : undefined;
             if (!record) return undefined;
             try { return await this.projectMemory.briefFor(record, task); } catch (err) { this.reportVaultError(err); return undefined; }
           },
     ```

     `dispatch_subagent` calls `this.touchProject(cwd)` *after* dispatch, so a brand-new folder has no record yet and gets no brief on its very first job. To give that job a brief too, move `this.touchProject(cwd);` to just before the `briefFor` call.

- [ ] **Step 8: Show the brief in the UI.**
  1. In `apps/desktop-ui/src/renderer/stores/jobs.ts`, add `brief?: string` to `JobInfo`.
  2. In `JobPanel.tsx`, below the task text, render this:

     ```tsx
           {job.brief && (
             <details className="jobbrief">
               <summary>Context sent to the agent</summary>
               <pre className="selectable">{job.brief}</pre>
             </details>
           )}
     ```

     Use the job variable name the file already uses.
  3. Add to `styles/dock.css`:

     ```css
     .jobbrief { margin-top: 8px; color: var(--mut); font-size: 12px; }
     .jobbrief pre { white-space: pre-wrap; max-height: 220px; overflow: auto; font-family: var(--mono); }
     ```

- [ ] **Step 9: Verify.**

Run:

```bash
pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon test && pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test
```

Expected: all PASS.

---

### Task 14: `search_notes`, `read_note` and `set_active_project` voice tools

**Files:**
- Create: `apps/daemon/src/projects/match-project.ts`
- Test: `apps/daemon/src/projects/match-project.test.ts`
- Modify: `apps/daemon/src/agents/tool-agent.ts`
  - `ProjectHooks`
  - three tool registrations
  - `TOOL_CATEGORIES`, if the file has such a map
- Modify: `apps/daemon/src/server.ts` (`setProjectHooks`)

**Interfaces:**
- Produces:
  - `matchProject(query: string, projects: ProjectRecord[]): ProjectRecord | undefined`
  - **New `ProjectHooks` members:**
    - `searchNotes?(query: string, scope: 'yuri' | 'mine' | 'all', project?: string): Promise<string>`
    - `readNote?(path: string): string`
    - `setActive?(query: string): string`

- [ ] **Step 1: Write the failing test.** Create `apps/daemon/src/projects/match-project.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { matchProject } from './match-project';

const p = (slug: string, name: string, lastActiveAt = 1) => ({ slug, name, rootPath: `/p/${name}`, lastActiveAt });

describe('matchProject', () => {
  const all = [p('project-yuri-abc123', 'project-yuri', 5), p('yuri-code-def456', 'yuri-code', 9), p('api-111111', 'api', 1)];
  it('prefers exact name or slug, then all words contained, then the most recent', () => {
    expect(matchProject('project-yuri', all)?.slug).toBe('project-yuri-abc123');
    expect(matchProject('Project Yuri', all)?.slug).toBe('project-yuri-abc123');
    expect(matchProject('yuri', all)?.slug).toBe('yuri-code-def456');
    expect(matchProject('the api', all)?.slug).toBe('api-111111');
    expect(matchProject('billing', all)).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/projects/match-project.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement it.** Create `apps/daemon/src/projects/match-project.ts`:

```ts
import type { ProjectRecord } from '@yuri/memory-engine';

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !['the', 'project', 'repo', 'my', 'on'].includes(w));

/** The project the user means by a spoken name: exact name/slug, else the most recent
 *  project whose name contains every meaningful word they said. */
export function matchProject(query: string, projects: ProjectRecord[]): ProjectRecord | undefined {
  const q = query.trim().toLowerCase();
  const flat = q.replace(/[^a-z0-9]+/g, '-');
  const exact = projects.find((p) => p.name.toLowerCase() === q || p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') === flat || p.slug === q);
  if (exact) return exact;
  const want = words(query);
  if (!want.length) return undefined;
  return projects
    .filter((p) => { const have = words(p.name); return want.every((w) => have.some((h) => h.includes(w))); })
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
}
```

`words('project-yuri')` drops "project", so the query `project-yuri` matches via the `exact` path. The bare query `yuri` matches both projects by containment, and the more recent one, `yuri-code`, wins. That is the behaviour the test expects.

- [ ] **Step 4: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/projects/match-project.test.ts`
Expected: PASS.

- [ ] **Step 5: Register the tools in `tool-agent.ts`.** Add the three hook members to `ProjectHooks`, then add these registrations after `update_project_notes`:

```ts
    this.registry.register({
      name: 'search_notes',
      description: 'Search your memory notes — your own project notes and, when the user has connected their Obsidian vault, their personal notes too. Use when the user asks what you or they wrote about something, or before answering a question their notes likely cover.',
      parameters: {
        query: param('string', 'What to look for, in plain words', true),
        scope: param('string', '"yuri" (your notes), "mine" (the user\'s notes) or "all" (default)'),
        project: param('string', 'Optional project name to limit your notes to'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        if (!this.projectHooks?.searchNotes) return { id: crypto.randomUUID(), name: 'search_notes', success: false, error: 'Notes are not available.' };
        const scope = args.scope === 'yuri' || args.scope === 'mine' ? args.scope : 'all';
        const result = await this.projectHooks.searchNotes(String(args.query ?? ''), scope, args.project ? String(args.project) : undefined);
        return { id: crypto.randomUUID(), name: 'search_notes', success: true, result };
      },
    });

    this.registry.register({
      name: 'read_note',
      description: 'Read one memory note in full, by the path search_notes or your ACTIVE PROJECT block gave you.',
      parameters: { path: param('string', 'The note path, exactly as listed', true) },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        if (!this.projectHooks?.readNote) return { id: crypto.randomUUID(), name: 'read_note', success: false, error: 'Notes are not available.' };
        const result = this.projectHooks.readNote(String(args.path ?? ''));
        const failed = result.startsWith('Error:');
        return { id: crypto.randomUUID(), name: 'read_note', success: !failed, ...(failed ? { error: result } : { result }) };
      },
    });

    this.registry.register({
      name: 'set_active_project',
      description: 'Make a code project the one you are working on, when the user says which project they mean ("let\'s work on yuri"). Loads your memory of it.',
      parameters: { project: param('string', 'The project name as the user said it', true) },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        if (!this.projectHooks?.setActive) return { id: crypto.randomUUID(), name: 'set_active_project', success: false, error: 'Projects are not available.' };
        const result = this.projectHooks.setActive(String(args.project ?? ''));
        const failed = result.startsWith('Error:');
        return { id: crypto.randomUUID(), name: 'set_active_project', success: !failed, ...(failed ? { error: result } : { result }) };
      },
    });
```

If `tool-agent.ts` has a `TOOL_CATEGORIES` map (check with `grep -n "TOOL_CATEGORIES" apps/daemon/src/agents/tool-agent.ts`), add the three tool names under the same category as `update_project_notes`.

- [ ] **Step 6: Implement the hooks in `server.ts`.** Add `import { matchProject } from './projects/match-project';`, then add the following inside the object passed to `setProjectHooks`:

```ts
      searchNotes: async (query, scope, project) => {
        try { this.vault.rescan(); } catch (err) { this.reportVaultError(err); }
        const slug = project ? matchProject(project, this.projectStore.list(100))?.slug : undefined;
        const owner = scope === 'yuri' ? 'yuri' : scope === 'mine' ? 'user' : undefined;
        const hits = this.vault.search(query, { owner, projectSlug: slug, k: 8 });
        if (!hits.length) return `No notes match "${query}".`;
        return hits.map((h) => `- ${h.title} [${h.owner === 'yuri' ? 'yours' : 'user\'s'}] path: ${h.path}\n  ${h.snippet || h.summary}`).join('\n');
      },
      readNote: (p) => {
        const md = this.vault.readIndexed(p);
        if (md === undefined) return `Error: no note at ${p} (use a path from search_notes).`;
        return md.length > 8000 ? `${md.slice(0, 8000)}\n… (truncated)` : md;
      },
      setActive: (q) => {
        const record = matchProject(q, this.projectStore.list(100));
        if (!record) return `Error: I don't know a project called "${q}" yet — work in its folder once (or name the path) and I'll remember it.`;
        this.noteProject(record.rootPath);
        return `Active project: ${record.name}. Its memory is loaded.`;
      },
```

`noteProject` returns early when the project is already active. That is harmless: the block was injected the first time.

- [ ] **Step 7: Verify.**

Run: `pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon test`

---

### Task 15: Embedding backfill with a daily cap

**Files:**
- Create: `apps/daemon/src/vault/embed-backfill.ts`
- Test: `apps/daemon/src/vault/embed-backfill.test.ts`
- Modify: `apps/daemon/src/server.ts` (schedule it)

**Interfaces:**
- Produces: `runEmbedBackfill(deps: { vault: VaultService; index: VaultIndex; cap: number; day: string; batch?: number }): Promise<{ embedded: number; exhausted: boolean }>`

- [ ] **Step 1: Write the failing test.** Create `apps/daemon/src/vault/embed-backfill.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { openDb, VaultIndex } from '@yuri/memory-engine';
import { resolveVaultRoots } from './vault-roots';
import { VaultService } from './vault-service';
import { runEmbedBackfill } from './embed-backfill';

function setup(embedOk: (n: number) => boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-'));
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(dir, `n${i}.md`), `# N${i}\nbody ${i}`);
  const index = new VaultIndex(openDb(':memory:'));
  let calls = 0;
  const vault = new VaultService({ index, roots: () => resolveVaultRoots({ kind: 'obsidian', vaultPath: dir, subfolder: 'Yuri' }), embed: async () => (embedOk(++calls) ? new Float32Array([1]) : null) });
  vault.rescan();
  return { vault, index };
}

describe('runEmbedBackfill', () => {
  it('embeds user notes up to the remaining daily cap', async () => {
    const { vault, index } = setup(() => true);
    expect(await runEmbedBackfill({ vault, index, cap: 3, day: 'd1' })).toEqual({ embedded: 3, exhausted: true });
    expect(await runEmbedBackfill({ vault, index, cap: 3, day: 'd1' })).toEqual({ embedded: 0, exhausted: true });
    expect(await runEmbedBackfill({ vault, index, cap: 3, day: 'd2' })).toEqual({ embedded: 2, exhausted: false });
  });
  it('stops for the day on the first failed embed', async () => {
    const { vault, index } = setup((n) => n < 2);
    expect(await runEmbedBackfill({ vault, index, cap: 100, day: 'd1' })).toEqual({ embedded: 1, exhausted: true });
  });
});
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/vault/embed-backfill.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement it.** Create `apps/daemon/src/vault/embed-backfill.ts`:

```ts
// apps/daemon/src/vault/embed-backfill.ts
//
// The user's notes are embedded gradually — newest first, a capped number per
// day — so connecting a large Obsidian vault never floods the embeddings quota.
// Until a note is embedded it is still found by keyword (FTS).

import type { VaultIndex } from '@yuri/memory-engine';
import type { VaultService } from './vault-service';

export async function runEmbedBackfill(deps: { vault: VaultService; index: VaultIndex; cap: number; day: string; batch?: number }): Promise<{ embedded: number; exhausted: boolean }> {
  const remaining = deps.cap - deps.index.embedBudgetUsed(deps.day);
  if (remaining <= 0) return { embedded: 0, exhausted: true };
  const want = Math.min(remaining, deps.batch ?? remaining);
  const pending = deps.index.pendingEmbeddings(want, 'user').length;
  const embedded = await deps.vault.embedPending(want, 'user');
  if (embedded) deps.index.addEmbedBudget(deps.day, embedded);
  const failed = embedded < pending;
  return { embedded, exhausted: failed || embedded >= remaining };
}
```

Case 1 checks: on day d1 with a cap of 3 and 5 notes pending, `want` is 3 and 3 get embedded, so `exhausted` is `3 >= 3`, true. On day d2, `want` is 3 but only 2 are pending, so 2 get embedded and `exhausted` is `2 >= 3`, false. That matches the test.

- [ ] **Step 4: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/vault/embed-backfill.test.ts`
Expected: PASS.

- [ ] **Step 5: Schedule it in `server.ts`.**

Add `import { runEmbedBackfill } from './vault/embed-backfill';`. In the startup `setTimeout` block from Task 5, after the rescan, add:

```ts
        this.scheduleEmbedBackfill();
```

Then add these fields and methods:

```ts
  private backfillTimer: NodeJS.Timeout | null = null;
  private backfillPausedDay = '';

  /** Embed the user's notes a batch at a time (every 2 min), within the daily cap.
   *  Her own notes are embedded right after each write instead. */
  private scheduleEmbedBackfill(): void {
    if (this.backfillTimer) return;
    const tick = async () => {
      const day = new Date().toISOString().slice(0, 10);
      if (this.backfillPausedDay === day || this.keyPool.keyCount === 0 || this.vault.roots().mode !== 'obsidian') return;
      try {
        const r = await runEmbedBackfill({ vault: this.vault, index: this.vaultIndex, cap: this.config.vaultEmbedDailyCap ?? 300, day, batch: 25 });
        if (r.exhausted) {
          this.backfillPausedDay = day;
          if (r.embedded === 0 && this.vaultIndex.pendingEmbeddings(1, 'user').length) {
            activityLog.record({ kind: 'system', status: 'info', title: 'memory vault · embedding paused', detail: 'Reached today\'s embedding budget for your notes — keyword search still finds them; more tomorrow.' });
          }
        }
      } catch (err) { console.error('[YURI:vault] backfill failed:', err); }
    };
    this.backfillTimer = setInterval(() => { void tick(); }, 120_000);
    void tick();
  }
```

Also embed Yuri's own notes after a write. In the `VaultService` `onChange` callback from Task 5, change it to:

```ts
       onChange: () => { this.memoryGraphChanged(); void this.vault?.embedPending(10, 'yuri').catch(() => 0); },
```

- [ ] **Step 6: Verify.**

Run: `pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon test`

---

# Phase 4 — Memory graph UI

### Task 16: `buildMemoryGraph` (pure)

**Files:**
- Create: `apps/daemon/src/memory-graph/graph.ts`
- Test: `apps/daemon/src/memory-graph/graph.test.ts`

**Interfaces:**
- Consumes: `VaultNoteRecord`, `MemoryEntry`, `Person`, `ProjectRecord`, `cosineSim` (memory-engine), and `resolveLinkTarget` (Task 2).
- Produces:
  - `type GraphNodeType = 'yuri' | 'project' | 'note' | 'user-note' | 'person' | 'conversation' | 'fact' | 'preference' | 'task'`
  - `interface GraphNode { id: string; type: GraphNodeType; label: string; project?: string; weight: number; updatedAt?: number }`
  - `interface GraphLink { source: string; target: string; kind: 'owns' | 'wikilink' | 'about' | 'similar' }`
  - **The sources type:**

    ```ts
    interface GraphSources {
      projects: ProjectRecord[]; notes: VaultNoteRecord[];
      links: Array<{ from: string; target: string }>;
      memories: MemoryEntry[];
      persons: Array<{ id: string; displayName: string | null; lastSeen: number }>;
      conversations: Array<{ id: string; summary: string | null; startedAt: number }>;
      conversationProjects: Array<{ conversationId: string; projectSlug: string }>;
      conversationPersons: Array<{ conversationId: string; personId: string }>;
      memoryVectors: Array<{ id: string; vec: Float32Array }>;
      noteVectors: Array<{ path: string; vec: Float32Array }>;
      includeWholeVault: boolean; now: number; maxNodes?: number;
    }
    ```
  - `buildMemoryGraph(s: GraphSources): { nodes: GraphNode[]; links: GraphLink[] }`
  - `noteNodeId(n: Pick<VaultNoteRecord, 'path' | 'owner'>): string`, which returns `note:<path>` or `vault:<path>`.

- [ ] **Step 1: Write the failing test.** Create `apps/daemon/src/memory-graph/graph.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { buildMemoryGraph, type GraphSources } from './graph';

const day = 86_400_000;
const now = 1000 * day;
const note = (path: string, owner: 'yuri' | 'user', projectSlug: string | null, updatedAt = now) =>
  ({ path, owner, projectSlug, title: path.split('/').pop()!.replace('.md', ''), kind: null, tags: [], updatedAt, hash: 'h', summary: '' });

const base = (): GraphSources => ({
  projects: [{ slug: 'app', rootPath: '/p/app', name: 'App', lastActiveAt: now }],
  notes: [
    note('Yuri/projects/app/app.md', 'yuri', 'app'),
    note('Yuri/projects/app/conventions.md', 'yuri', 'app'),
    note('Daily/today.md', 'user', null),
    note('Old/stale.md', 'user', null, now - 400 * day),
    note('Old/linked.md', 'user', null, now - 400 * day),
  ],
  links: [{ from: 'Yuri/projects/app/app.md', target: 'conventions' }, { from: 'Yuri/projects/app/conventions.md', target: 'linked' }],
  memories: [
    { id: 'm1', key: 'k', content: 'likes tea', timestamp: new Date(now).toISOString(), type: 'preference' },
    { id: 'm2', key: 'k', content: 'drinks tea daily', timestamp: new Date(now).toISOString(), type: 'fact' },
  ],
  persons: [{ id: 'p1', displayName: 'Ankur', lastSeen: now }],
  conversations: [{ id: 'c1', summary: 'Worked on app login', startedAt: now }],
  conversationProjects: [{ conversationId: 'c1', projectSlug: 'app' }],
  conversationPersons: [{ conversationId: 'c1', personId: 'p1' }],
  memoryVectors: [{ id: 'm1', vec: new Float32Array([1, 0]) }, { id: 'm2', vec: new Float32Array([0.95, 0.1]) }],
  noteVectors: [],
  includeWholeVault: false,
  now,
});

describe('buildMemoryGraph', () => {
  it('builds every node type with the right ids', () => {
    const g = buildMemoryGraph(base());
    const ids = g.nodes.map((n) => n.id);
    expect(ids).toEqual(expect.arrayContaining(['yuri', 'project:app', 'note:Yuri/projects/app/app.md', 'vault:Daily/today.md', 'person:p1', 'conv:c1', 'mem:m1', 'mem:m2']));
    expect(g.nodes.find((n) => n.id === 'mem:m1')?.type).toBe('preference');
    expect(g.nodes.find((n) => n.id === 'note:Yuri/projects/app/conventions.md')?.project).toBe('app');
  });

  it('links ownership, wikilinks, conversations and similar memories', () => {
    const g = buildMemoryGraph(base());
    const has = (s: string, t: string, kind: string) => g.links.some((l) => l.source === s && l.target === t && l.kind === kind);
    expect(has('yuri', 'project:app', 'owns')).toBe(true);
    expect(has('project:app', 'note:Yuri/projects/app/conventions.md', 'owns')).toBe(true);
    expect(has('note:Yuri/projects/app/app.md', 'note:Yuri/projects/app/conventions.md', 'wikilink')).toBe(true);
    expect(has('note:Yuri/projects/app/conventions.md', 'vault:Old/linked.md', 'wikilink')).toBe(true);
    expect(has('conv:c1', 'project:app', 'about')).toBe(true);
    expect(has('conv:c1', 'person:p1', 'about')).toBe(true);
    expect(g.links.some((l) => l.kind === 'similar' && [l.source, l.target].sort().join() === 'mem:m1,mem:m2')).toBe(true);
  });

  it('hides old unlinked user notes unless the whole vault is asked for, and caps the size', () => {
    expect(buildMemoryGraph(base()).nodes.some((n) => n.id === 'vault:Old/stale.md')).toBe(false);
    expect(buildMemoryGraph(base()).nodes.some((n) => n.id === 'vault:Old/linked.md')).toBe(true);
    expect(buildMemoryGraph({ ...base(), includeWholeVault: true }).nodes.some((n) => n.id === 'vault:Old/stale.md')).toBe(true);
    const capped = buildMemoryGraph({ ...base(), includeWholeVault: true, maxNodes: 9 });
    expect(capped.nodes.length).toBe(9);
    expect(capped.nodes.some((n) => n.id === 'yuri')).toBe(true);
    expect(capped.links.every((l) => capped.nodes.some((n) => n.id === l.source) && capped.nodes.some((n) => n.id === l.target))).toBe(true);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/memory-graph/graph.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement it.** Create `apps/daemon/src/memory-graph/graph.ts`:

```ts
// apps/daemon/src/memory-graph/graph.ts
//
// Everything Yuri remembers as one graph for the dashboard: her, the projects,
// notes (hers and the user's), people, conversations and memories, joined by
// ownership, [[wikilinks]], what a conversation was about, and similarity.

import { cosineSim, type MemoryEntry, type ProjectRecord, type VaultNoteRecord } from '@yuri/memory-engine';
import { resolveLinkTarget } from '../vault/note-format';

export type GraphNodeType = 'yuri' | 'project' | 'note' | 'user-note' | 'person' | 'conversation' | 'fact' | 'preference' | 'task';

export interface GraphNode { id: string; type: GraphNodeType; label: string; project?: string; weight: number; updatedAt?: number }
export interface GraphLink { source: string; target: string; kind: 'owns' | 'wikilink' | 'about' | 'similar' }

export interface GraphSources {
  projects: ProjectRecord[];
  notes: VaultNoteRecord[];
  links: Array<{ from: string; target: string }>;
  memories: MemoryEntry[];
  persons: Array<{ id: string; displayName: string | null; lastSeen: number }>;
  conversations: Array<{ id: string; summary: string | null; startedAt: number }>;
  conversationProjects: Array<{ conversationId: string; projectSlug: string }>;
  conversationPersons: Array<{ conversationId: string; personId: string }>;
  memoryVectors: Array<{ id: string; vec: Float32Array }>;
  noteVectors: Array<{ path: string; vec: Float32Array }>;
  includeWholeVault: boolean;
  now: number;
  maxNodes?: number;
}

const RECENT_USER_NOTE_MS = 30 * 86_400_000;
const SIMILAR_MIN = 0.8;
const SIMILAR_K = 2;

export function noteNodeId(n: Pick<VaultNoteRecord, 'path' | 'owner'>): string {
  return n.owner === 'yuri' ? `note:${n.path}` : `vault:${n.path}`;
}

const clip = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function buildMemoryGraph(s: GraphSources): { nodes: GraphNode[]; links: GraphLink[] } {
  const nodes = new Map<string, GraphNode>();
  const links: GraphLink[] = [];
  const add = (n: GraphNode) => { if (!nodes.has(n.id)) nodes.set(n.id, n); };
  const link = (source: string, target: string, kind: GraphLink['kind']) => { if (source !== target) links.push({ source, target, kind }); };

  add({ id: 'yuri', type: 'yuri', label: 'Yuri', weight: 1 });
  for (const p of s.projects) {
    add({ id: `project:${p.slug}`, type: 'project', label: p.name, project: p.slug, weight: 0, updatedAt: p.lastActiveAt });
    link('yuri', `project:${p.slug}`, 'owns');
  }

  // Wikilinks resolved over every note's path.
  const allPaths = s.notes.map((n) => n.path);
  const resolved: Array<{ from: string; to: string }> = [];
  for (const l of s.links) {
    const to = resolveLinkTarget(l.target, l.from, allPaths);
    if (to) resolved.push({ from: l.from, to });
  }
  const yuriPaths = new Set(s.notes.filter((n) => n.owner === 'yuri').map((n) => n.path));
  const touchesYuri = new Set<string>();
  for (const r of resolved) {
    if (yuriPaths.has(r.from)) touchesYuri.add(r.to);
    if (yuriPaths.has(r.to)) touchesYuri.add(r.from);
  }

  const included = new Set<string>();
  for (const n of s.notes) {
    if (n.owner === 'user' && !s.includeWholeVault && !touchesYuri.has(n.path) && s.now - n.updatedAt > RECENT_USER_NOTE_MS) continue;
    included.add(n.path);
    const id = noteNodeId(n);
    add({ id, type: n.owner === 'yuri' ? 'note' : 'user-note', label: clip(n.title), project: n.projectSlug ?? undefined, weight: 0, updatedAt: n.updatedAt });
    if (n.owner === 'yuri') link(n.projectSlug && nodes.has(`project:${n.projectSlug}`) ? `project:${n.projectSlug}` : 'yuri', id, 'owns');
  }
  const byPath = new Map(s.notes.map((n) => [n.path, n]));
  for (const r of resolved) {
    if (included.has(r.from) && included.has(r.to)) link(noteNodeId(byPath.get(r.from)!), noteNodeId(byPath.get(r.to)!), 'wikilink');
  }

  for (const p of s.persons) {
    add({ id: `person:${p.id}`, type: 'person', label: p.displayName || 'Someone', weight: 0, updatedAt: p.lastSeen });
    link('yuri', `person:${p.id}`, 'owns');
  }
  const convIds = new Set<string>();
  for (const c of s.conversations) {
    convIds.add(c.id);
    add({ id: `conv:${c.id}`, type: 'conversation', label: clip(c.summary || 'Conversation'), weight: 0, updatedAt: c.startedAt });
  }
  for (const cp of s.conversationProjects) if (convIds.has(cp.conversationId) && nodes.has(`project:${cp.projectSlug}`)) link(`conv:${cp.conversationId}`, `project:${cp.projectSlug}`, 'about');
  for (const cp of s.conversationPersons) if (convIds.has(cp.conversationId) && nodes.has(`person:${cp.personId}`)) link(`conv:${cp.conversationId}`, `person:${cp.personId}`, 'about');

  for (const m of s.memories) {
    const type: GraphNodeType = m.type === 'preference' ? 'preference' : m.type === 'fact' ? 'fact' : 'task';
    add({ id: `mem:${m.id}`, type, label: clip(m.content), weight: 0, updatedAt: Date.parse(m.timestamp) || undefined });
    link('yuri', `mem:${m.id}`, 'owns');
  }

  // Similarity among memories and HER notes only (O(n²) over a whole vault is too slow).
  const vecs = [
    ...s.memoryVectors.map((v) => ({ id: `mem:${v.id}`, vec: v.vec })),
    ...s.noteVectors.filter((v) => yuriPaths.has(v.path)).map((v) => ({ id: `note:${v.path}`, vec: v.vec })),
  ].filter((v) => nodes.has(v.id));
  const seen = new Set<string>();
  for (const a of vecs) {
    const near = vecs.filter((b) => b.id !== a.id && b.vec.length === a.vec.length)
      .map((b) => ({ id: b.id, score: cosineSim(a.vec, b.vec) }))
      .filter((b) => b.score >= SIMILAR_MIN).sort((x, y) => y.score - x.score).slice(0, SIMILAR_K);
    for (const b of near) {
      const key = [a.id, b.id].sort().join('|');
      if (!seen.has(key)) { seen.add(key); link(a.id, b.id, 'similar'); }
    }
  }

  // Weight: degree plus recency; drives node size and what survives the cap.
  const degree = new Map<string, number>();
  for (const l of links) for (const id of [l.source, l.target]) degree.set(id, (degree.get(id) ?? 0) + 1);
  for (const n of nodes.values()) {
    const recency = n.updatedAt ? Math.max(0, 1 - (s.now - n.updatedAt) / (90 * 86_400_000)) : 0;
    n.weight = n.type === 'yuri' ? 100 : (degree.get(n.id) ?? 0) + recency * 2 + (n.type === 'project' ? 10 : 0);
  }

  let out = [...nodes.values()];
  const max = s.maxNodes ?? 3000;
  if (out.length > max) {
    const rank = (n: GraphNode) => (n.type === 'yuri' ? 1e9 : n.type === 'user-note' ? n.weight : n.weight + 1e6);
    out = out.sort((a, b) => rank(b) - rank(a)).slice(0, max);
  }
  const keep = new Set(out.map((n) => n.id));
  return { nodes: out, links: links.filter((l) => keep.has(l.source) && keep.has(l.target)) };
}
```

- [ ] **Step 4: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/memory-graph/graph.test.ts`
Expected: PASS.

- [ ] **Step 5: Verify.** Run: `pnpm --filter @yuri/daemon typecheck`

---

### Task 17: The graph WS contract (daemon), and retiring `memory_sync` / `saveMemoryItem`

**Files:**
- Create: `apps/daemon/src/memory-graph/node-markdown.ts`
- Test: `apps/daemon/src/memory-graph/node-markdown.test.ts`
- Modify: `apps/daemon/src/server.ts`

**Interfaces:**
- Produces:
  - `conversationMarkdown(summary: string | null, messages: StoredMessage[]): string`
  - `memoryMarkdown(m: MemoryEntry): string`
  - `parseNodeId(id: string): { kind: 'yuri' | 'project' | 'note' | 'vault' | 'person' | 'conv' | 'mem'; ref: string } | null`
  - **WS** (see spec §5.3):
    - `get_memory_graph`, answered by `memory_graph`
    - `get_memory_node`, answered by `memory_node`
    - `forget_memory_node`
    - `memory_graph_changed`
    - `memory_stats { memories, notes }`
  - **`memory_node.meta`:** `{ type, project?, path?, updated?, sources?, obsidianUri?, editable, links: Record<string, string> }`, where `links` maps each normalized wikilink target to a node id.

- [ ] **Step 1: Write the failing test.** Create `apps/daemon/src/memory-graph/node-markdown.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { conversationMarkdown, memoryMarkdown, parseNodeId } from './node-markdown';

describe('parseNodeId', () => {
  it('splits on the first colon only', () => {
    expect(parseNodeId('note:Yuri/projects/a:b.md')).toEqual({ kind: 'note', ref: 'Yuri/projects/a:b.md' });
    expect(parseNodeId('yuri')).toEqual({ kind: 'yuri', ref: '' });
    expect(parseNodeId('bogus:x')).toBeNull();
  });
});

describe('markdown for non-file nodes', () => {
  it('renders a conversation summary and its last messages', () => {
    const md = conversationMarkdown('Talked about login', [
      { id: '1', conversationId: 'c', role: 'user', content: 'fix login', ts: Date.UTC(2026, 9, 15, 9, 0) },
      { id: '2', conversationId: 'c', role: 'tool', content: 'ignored', ts: 2 },
      { id: '3', conversationId: 'c', role: 'assistant', content: 'on it', ts: Date.UTC(2026, 9, 15, 9, 1) },
    ]);
    expect(md).toContain('## Summary\nTalked about login');
    expect(md).toContain('**You:** fix login');
    expect(md).toContain('**Yuri:** on it');
    expect(md).not.toContain('ignored');
  });
  it('renders a memory with its kind and status', () => {
    const md = memoryMarkdown({ id: 'm', key: 'k', content: 'likes tea', timestamp: '2026-10-15T00:00:00.000Z', type: 'task', status: 'pending' });
    expect(md).toContain('likes tea');
    expect(md).toContain('Kind: task · Status: pending');
  });
});
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/memory-graph/node-markdown.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement it.** Create `apps/daemon/src/memory-graph/node-markdown.ts`:

```ts
import type { MemoryEntry, StoredMessage } from '@yuri/memory-engine';

const KINDS = new Set(['yuri', 'project', 'note', 'vault', 'person', 'conv', 'mem']);

export function parseNodeId(id: string): { kind: 'yuri' | 'project' | 'note' | 'vault' | 'person' | 'conv' | 'mem'; ref: string } | null {
  if (id === 'yuri') return { kind: 'yuri', ref: '' };
  const i = id.indexOf(':');
  if (i === -1) return null;
  const kind = id.slice(0, i);
  return KINDS.has(kind) ? { kind: kind as any, ref: id.slice(i + 1) } : null;
}

export function conversationMarkdown(summary: string | null, messages: StoredMessage[]): string {
  const lines = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => `- **${m.role === 'user' ? 'You' : 'Yuri'}:** ${m.content.replace(/\s+/g, ' ').slice(0, 400)}`);
  return [`## Summary\n${summary?.trim() || '_Not summarized yet._'}`, lines.length ? `## Last messages\n${lines.join('\n')}` : ''].filter(Boolean).join('\n\n');
}

export function memoryMarkdown(m: MemoryEntry): string {
  return `${m.content}\n\n---\nKind: ${m.type}${m.status ? ` · Status: ${m.status}` : ''} · Saved: ${m.timestamp.slice(0, 10)}`;
}
```

- [ ] **Step 4: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/daemon exec vitest run src/memory-graph/node-markdown.test.ts`
Expected: PASS.

- [ ] **Step 5: Wire the WS handlers in `server.ts`.**

Add these imports:

```ts
import { buildMemoryGraph, noteNodeId } from './memory-graph/graph';
import { conversationMarkdown, memoryMarkdown, parseNodeId } from './memory-graph/node-markdown';
import { parseNote, resolveLinkTarget } from './vault/note-format';
import { obsidianUri, toWriteRel } from './vault/vault-roots';
```

Replace the Task 5 stub `memoryGraphChanged` with:

```ts
  private graphChangedTimer: NodeJS.Timeout | null = null;

  /** Tell every window the memory graph changed — debounced, since one extract writes many notes. */
  private memoryGraphChanged(): void {
    if (this.graphChangedTimer) clearTimeout(this.graphChangedTimer);
    this.graphChangedTimer = setTimeout(() => {
      this.graphChangedTimer = null;
      this.broadcast({ type: 'memory_graph_changed' });
      this.broadcast(this.memoryStatsMessage());
    }, 2_000);
  }

  private memoryStatsMessage() {
    return { type: 'memory_stats', memories: persistentMemory.getMemories().length, notes: this.vaultIndex.list({ owner: 'yuri' }).length };
  }

  private buildGraphPayload(includeWholeVault: boolean) {
    try { this.vault.rescan(); } catch (err) { this.reportVaultError(err); }
    const conversations = this.conversationStore.listConversations(50).filter((c) => c.summary);
    return buildMemoryGraph({
      projects: this.projectStore.list(200),
      notes: this.vaultIndex.list(),
      links: this.vaultIndex.links(),
      memories: persistentMemory.getMemories(),
      persons: this.personStore.list(200),
      conversations,
      conversationProjects: this.vaultIndex.conversationProjects(),
      conversationPersons: this.conversationStore.conversationPersons(conversations.map((c) => c.id)),
      memoryVectors: persistentMemory.embeddings(),
      noteVectors: this.vaultIndex.embeddings({ owner: 'yuri' }),
      includeWholeVault,
      now: Date.now(),
    });
  }

  private memoryNodeMessage(id: string) {
    const p = parseNodeId(id);
    const roots = this.vault.roots();
    const base = { type: 'memory_node', id };
    if (!p) return { ...base, title: 'Unknown', markdown: '', meta: { type: 'unknown', editable: false, links: {} } };
    if (p.kind === 'note' || p.kind === 'vault') {
      const md = this.vault.readIndexed(p.ref) ?? '';
      const parsed = parseNote(md, p.ref.split('/').pop()!.replace(/\.md$/, ''));
      const rec = this.vaultIndex.get(p.ref);
      const all = this.vaultIndex.list().map((n) => n.path);
      const links: Record<string, string> = {};
      for (const t of parsed.links) {
        const to = resolveLinkTarget(t, p.ref, all);
        const target = to ? this.vaultIndex.get(to) : undefined;
        if (target) links[t] = noteNodeId(target);
      }
      return {
        ...base, title: parsed.title, markdown: parsed.body,
        meta: {
          type: p.kind === 'note' ? 'note' : 'user-note', project: rec?.projectSlug ?? undefined, path: path.join(roots.readRoot, p.ref),
          updated: rec?.updatedAt, sources: parsed.frontmatter.sources, obsidianUri: obsidianUri(roots, p.ref),
          editable: p.kind === 'note' && toWriteRel(roots, p.ref) !== undefined, links,
        },
      };
    }
    if (p.kind === 'project') {
      const rec = this.projectStore.get(p.ref);
      const hub = rec ? this.projectMemory.hub(rec) : undefined;
      const hubPath = rec ? `${roots.yuriPrefix}${hubRel(rec.slug)}` : '';
      return rec && hub ? this.memoryNodeMessage(`note:${hubPath}`) && { ...this.memoryNodeMessage(`note:${hubPath}`), id, meta: { ...this.memoryNodeMessage(`note:${hubPath}`).meta, type: 'project', editable: false } }
        : { ...base, title: rec?.name ?? p.ref, markdown: rec ? `Root: ${rec.rootPath}` : '', meta: { type: 'project', editable: false, links: {} } };
    }
    if (p.kind === 'conv') {
      const meta = this.conversationStore.listConversations(200).find((c) => c.id === p.ref);
      return { ...base, title: 'Conversation', markdown: conversationMarkdown(meta?.summary ?? null, this.conversationStore.getRecentMessages(p.ref, 20)), meta: { type: 'conversation', updated: meta?.startedAt, editable: false, links: {} } };
    }
    if (p.kind === 'person') {
      const person = this.personStore.get(p.ref);
      return { ...base, title: person?.displayName || 'Someone', markdown: this.readPersonFile(p.ref) ?? person?.summary ?? '', meta: { type: 'person', updated: person?.lastSeen, editable: false, links: {} } };
    }
    if (p.kind === 'mem') {
      const m = persistentMemory.getMemories().find((x) => x.id === p.ref);
      return { ...base, title: m ? m.content.slice(0, 60) : 'Memory', markdown: m ? memoryMarkdown(m) : '', meta: { type: m?.type ?? 'fact', updated: m ? Date.parse(m.timestamp) : undefined, editable: !!m, links: {} } };
    }
    return { ...base, title: 'Yuri', markdown: this.readYuriFile('identity.md') ?? 'This is me.', meta: { type: 'yuri', editable: false, links: {} } };
  }

  private forgetMemoryNode(ws: WebSocket, id: string): void {
    const p = parseNodeId(id);
    let ok = false;
    if (p?.kind === 'mem') ok = persistentMemory.deleteMemory(p.ref);
    else if (p?.kind === 'note') {
      const rel = toWriteRel(this.vault.roots(), p.ref);
      ok = rel !== undefined && this.vault.remove(rel);
    }
    if (!ok) { this.send(ws, { type: 'error', message: 'That memory can\'t be forgotten from here.' }); return; }
    activityLog.record({ kind: 'system', status: 'ok', title: 'memory · forgotten', detail: id });
    this.memoryGraphChanged();
  }
```

**Simplify the `project` branch** when implementing: compute `const inner = this.memoryNodeMessage(`note:${hubPath}`)` once, then return `{ ...inner, id, meta: { ...inner.meta, type: 'project', editable: false } }`. The one-liner above is illustrative only; don't call it three times.

In `handleMessage`, add these cases:

```ts
      case 'get_memory_graph':
        this.send(ws, { type: 'memory_graph', ...this.buildGraphPayload(payload.includeWholeVault === true) });
        break;

      case 'get_memory_node':
        if (typeof payload.id === 'string') this.send(ws, this.memoryNodeMessage(payload.id));
        break;

      case 'forget_memory_node':
        if (typeof payload.id === 'string') this.forgetMemoryNode(ws, payload.id);
        break;
```

**Retire `memory_sync`:**
- Replace `persistentMemory.onChange = (memories) => { this.broadcast({ type: 'memory_sync', memories }); };` with `persistentMemory.onChange = () => this.memoryGraphChanged();`.
- In the connect snapshot, replace `{ type: 'memory_sync', memories: persistentMemory.getMemories() },` with `this.memoryStatsMessage(),`.

**Retire `saveMemoryItem`:** remove `'saveMemoryItem'` from `BROWSER_TOOLS`. Then find its declaration with `grep -n "saveMemoryItem" apps/daemon/src/server.ts` and remove the declaration entry too. The `save_memory` tool already covers it.

`readPersonFile` already exists in `server.ts`, where it's used by `updatePersonProfiles`. If its signature differs, adapt the call.

- [ ] **Step 6: Verify.**

Run: `pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon test && pnpm --filter @yuri/daemon build`
Expected: all PASS; the build writes `dist/index.cjs`.

---

### Task 18: Renderer graph store, socket handlers, and removing the localStorage memory store

**Files:**
- Create: `apps/desktop-ui/src/renderer/stores/memoryGraph.ts`
- Test: `apps/desktop-ui/src/renderer/stores/memoryGraph.test.ts`
- Delete: `apps/desktop-ui/src/renderer/stores/memory.ts`
- Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts`
- Modify: `apps/desktop-ui/src/renderer/components/shell/Home.tsx`
- Modify: `apps/desktop-ui/src/renderer/components/shell/Dock.tsx`, `Doing.tsx` (drop the `saveMemoryItem` label entries)

**Interfaces:**
- Produces, from `stores/memoryGraph.ts`:
  - `type GraphNodeType` (mirrors the daemon's)
  - `interface GraphNode { id; type; label; project?; weight; updatedAt? }`
  - `interface GraphLink { source: string; target: string; kind }`
  - `interface MemoryNodeDetail { id: string; title: string; markdown: string; meta: { type: string; project?: string; path?: string; updated?: number; sources?: string | string[]; obsidianUri?: string; editable: boolean; links: Record<string, string> } }`
  - **`useMemoryGraphStore` state:**

    ```ts
    {
      graph: { nodes: GraphNode[]; links: GraphLink[] } | null;
      stale: boolean; selectedId: string | null;
      details: Record<string, MemoryNodeDetail>;
      filters: { project: string | null; hidden: GraphNodeType[]; wholeVault: boolean; query: string };
      stats: { memories: number; notes: number };
      mode: 'graph' | 'list';
    }
    ```
  - **`useMemoryGraphStore` actions:** `setGraph`, `markStale`, `select`, `setDetail`, `setFilters`, `setStats`, `setMode`
  - `visibleGraph(graph, filters): { nodes; links }` (pure)
  - `searchNodes(nodes, query, limit?): GraphNode[]` (pure)

- [ ] **Step 1: Write the failing test.** Create `apps/desktop-ui/src/renderer/stores/memoryGraph.test.ts`:

```ts
import { beforeEach, describe, expect, it } from 'vitest'
import { searchNodes, useMemoryGraphStore, visibleGraph, type GraphNode } from './memoryGraph'

const n = (id: string, type: GraphNode['type'], label: string, project?: string): GraphNode => ({ id, type, label, project, weight: 1 })
const graph = {
  nodes: [n('yuri', 'yuri', 'Yuri'), n('project:a', 'project', 'App', 'a'), n('note:x', 'note', 'Conventions', 'a'), n('note:y', 'note', 'Other', 'b'), n('mem:1', 'fact', 'likes tea')],
  links: [
    { source: 'yuri', target: 'project:a', kind: 'owns' as const },
    { source: 'project:a', target: 'note:x', kind: 'owns' as const },
    { source: 'yuri', target: 'mem:1', kind: 'owns' as const },
  ],
}
const filters = { project: null, hidden: [], wholeVault: false, query: '' }

describe('visibleGraph', () => {
  it('focuses a project subgraph (plus yuri) and hides types', () => {
    const v = visibleGraph(graph, { ...filters, project: 'a' })
    expect(v.nodes.map((x) => x.id).sort()).toEqual(['note:x', 'project:a', 'yuri'])
    expect(v.links).toHaveLength(2)
    const h = visibleGraph(graph, { ...filters, hidden: ['fact'] })
    expect(h.nodes.some((x) => x.id === 'mem:1')).toBe(false)
    expect(h.links.some((l) => l.target === 'mem:1')).toBe(false)
  })
})

describe('searchNodes', () => {
  it('matches label words in order, prefix first', () => {
    expect(searchNodes(graph.nodes, 'conv').map((x) => x.id)).toEqual(['note:x'])
    expect(searchNodes(graph.nodes, 'tea').map((x) => x.id)).toEqual(['mem:1'])
    expect(searchNodes(graph.nodes, '')).toEqual([])
  })
})

describe('store', () => {
  beforeEach(() => useMemoryGraphStore.setState({ graph: null, stale: false, selectedId: null, details: {} }))
  it('clears stale on setGraph and drops cached details when the graph changes', () => {
    const s = useMemoryGraphStore.getState()
    s.setDetail({ id: 'note:x', title: 't', markdown: 'm', meta: { type: 'note', editable: true, links: {} } })
    s.markStale()
    expect(useMemoryGraphStore.getState().stale).toBe(true)
    expect(useMemoryGraphStore.getState().details).toEqual({})
    s.setGraph(graph)
    expect(useMemoryGraphStore.getState().stale).toBe(false)
  })
})
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/desktop-ui exec vitest run src/renderer/stores/memoryGraph.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement the store.** Create `apps/desktop-ui/src/renderer/stores/memoryGraph.ts`:

```ts
import { create } from 'zustand'

/** Mirrors apps/daemon/src/memory-graph/graph.ts (the renderer does not import daemon code). */
export type GraphNodeType = 'yuri' | 'project' | 'note' | 'user-note' | 'person' | 'conversation' | 'fact' | 'preference' | 'task'
export interface GraphNode { id: string; type: GraphNodeType; label: string; project?: string; weight: number; updatedAt?: number }
export interface GraphLink { source: string; target: string; kind: 'owns' | 'wikilink' | 'about' | 'similar' }
export interface MemoryGraph { nodes: GraphNode[]; links: GraphLink[] }

export interface MemoryNodeDetail {
  id: string
  title: string
  markdown: string
  meta: {
    type: string; project?: string; path?: string; updated?: number; sources?: string | string[]
    obsidianUri?: string; editable: boolean; links: Record<string, string>
  }
}

export interface GraphFilters { project: string | null; hidden: GraphNodeType[]; wholeVault: boolean; query: string }

interface MemoryGraphState {
  graph: MemoryGraph | null
  /** The daemon said something changed; refetch when the view is open. */
  stale: boolean
  selectedId: string | null
  details: Record<string, MemoryNodeDetail>
  filters: GraphFilters
  stats: { memories: number; notes: number }
  mode: 'graph' | 'list'
  setGraph: (g: MemoryGraph) => void
  markStale: () => void
  select: (id: string | null) => void
  setDetail: (d: MemoryNodeDetail) => void
  setFilters: (f: Partial<GraphFilters>) => void
  setStats: (s: { memories: number; notes: number }) => void
  setMode: (m: 'graph' | 'list') => void
}

export const useMemoryGraphStore = create<MemoryGraphState>((set) => ({
  graph: null,
  stale: true,
  selectedId: null,
  details: {},
  filters: { project: null, hidden: [], wholeVault: false, query: '' },
  stats: { memories: 0, notes: 0 },
  mode: 'graph',
  setGraph: (graph) => set({ graph, stale: false }),
  markStale: () => set({ stale: true, details: {} }),
  select: (selectedId) => set({ selectedId }),
  setDetail: (d) => set((s) => ({ details: { ...s.details, [d.id]: d } })),
  setFilters: (f) => set((s) => ({ filters: { ...s.filters, ...f } })),
  setStats: (stats) => set({ stats }),
  setMode: (mode) => set({ mode }),
}))

const endId = (e: string | { id: string }) => (typeof e === 'string' ? e : e.id)

/** The nodes/links to draw for the current filters. Links may hold node objects
 *  after 3d-force-graph mutates them, so ends are read either way. */
export function visibleGraph(g: MemoryGraph, f: GraphFilters): MemoryGraph {
  let nodes = g.nodes.filter((n) => !f.hidden.includes(n.type))
  if (f.project) {
    const inProject = new Set(nodes.filter((n) => n.project === f.project || n.id === `project:${f.project}`).map((n) => n.id))
    for (const l of g.links) {
      const s = endId(l.source as any), t = endId(l.target as any)
      if (inProject.has(s) && l.kind !== 'owns') inProject.add(t)
      if (inProject.has(t) && l.kind === 'about') inProject.add(s)
    }
    inProject.add('yuri')
    nodes = nodes.filter((n) => inProject.has(n.id))
  }
  const keep = new Set(nodes.map((n) => n.id))
  return { nodes, links: g.links.filter((l) => keep.has(endId(l.source as any)) && keep.has(endId(l.target as any))) }
}

export function searchNodes(nodes: GraphNode[], query: string, limit = 8): GraphNode[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  return nodes
    .map((n) => ({ n, i: n.label.toLowerCase().indexOf(q) }))
    .filter((x) => x.i !== -1)
    .sort((a, b) => a.i - b.i || b.n.weight - a.n.weight)
    .slice(0, limit)
    .map((x) => x.n)
}
```

- [ ] **Step 4: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/desktop-ui exec vitest run src/renderer/stores/memoryGraph.test.ts`
Expected: PASS.

- [ ] **Step 5: Update the socket hook and its callers.**
  1. **Imports and state.** In `useDaemonSocket.ts`:
     - Remove the `useMemoryStore` import and the `setMemories` / `addMemory` selectors (~line 86).
     - Add `import { useMemoryGraphStore } from '../stores/memoryGraph'`.
  2. **Inbound messages.** Replace the `case 'memory_sync':` block with:

     ```ts
               case 'memory_graph':
                 useMemoryGraphStore.getState().setGraph({ nodes: payload.nodes ?? [], links: payload.links ?? [] })
                 break
               case 'memory_graph_changed':
                 useMemoryGraphStore.getState().markStale()
                 break
               case 'memory_node':
                 useMemoryGraphStore.getState().setDetail({ id: payload.id, title: payload.title, markdown: payload.markdown, meta: payload.meta })
                 break
               case 'memory_stats':
                 useMemoryGraphStore.getState().setStats({ memories: payload.memories ?? 0, notes: payload.notes ?? 0 })
                 break
     ```
  3. **`saveMemoryItem`.** Delete the `case 'saveMemoryItem': {...}` tool branch.
  4. **`Home.tsx`.** Replace `const memories = useMemoryStore((s) => s.memories.length)` with:

     ```ts
     const memories = useMemoryGraphStore((s) => s.stats.memories + s.stats.notes)
     ```

     Fix the import to match.
  5. **`Dock.tsx` and `Doing.tsx`.** Remove the `saveMemoryItem` label entries there; find them with `grep -n saveMemoryItem`.
  6. **Delete the old store:** `git rm` is not needed — just delete `apps/desktop-ui/src/renderer/stores/memory.ts` from disk. The maintainer commits.
  7. **Old `MemoryView`.** It still imports `useMemoryStore`. Replace its body with a temporary `export default function MemoryView() { return null }`. Task 20 rewrites it.

- [ ] **Step 6: Verify.**

Run: `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test`
Expected: PASS; `grep -rn "stores/memory'" apps/desktop-ui/src` returns nothing.

---

### Task 19: The `Markdown` component, wikilink transform, `SidePanel`, and `PushedModal` markdown

**Files:**
- Modify: `apps/desktop-ui/package.json` (dependencies)
- Create: `apps/desktop-ui/src/renderer/lib/wikilinks.ts`
- Test: `apps/desktop-ui/src/renderer/lib/wikilinks.test.ts`
- Create: `apps/desktop-ui/src/renderer/components/ui/Markdown.tsx`, `apps/desktop-ui/src/renderer/components/ui/SidePanel.tsx`
- Modify: `apps/desktop-ui/src/renderer/components/ui/index.ts` (if it re-exports `Icon` / `Section`, add these)
- Modify: `apps/desktop-ui/src/renderer/components/PushedModal.tsx`
- Modify: `apps/desktop-ui/src/renderer/styles/views.css`

**Interfaces:**
- Produces:
  - `wikilinksToMarkdown(md: string): string`. Turns `[[target|alias]]` into `[alias](yuri-node:<encoded normalized target>)`, outside code.
  - `normalizeWikiTarget(raw: string): string`. Same rule as the daemon's `normalizeLinkTarget`.
  - `<Markdown source={string} onWikilink?={(target: string) => void} />`
  - `<SidePanel open title onClose badge? subtitle? actions? children />`

- [ ] **Step 1: Install the dependencies (pinned).**

Run:

```bash
pnpm --filter @yuri/desktop-ui add --save-exact react-markdown@10.1.0 remark-gfm@4.0.1 3d-force-graph@1.80.1 three@0.186.1 && pnpm --filter @yuri/desktop-ui add --save-exact -D @types/three@0.186.0
```

Expected: `package.json` lists these exact versions, with no `^`. If install complains about `ERR_PNPM_IGNORED_BUILDS`, check `pnpm-workspace.yaml` `allowBuilds` (CLAUDE.md §5). None of these packages have native builds.

- [ ] **Step 2: Write the failing test.** Create `apps/desktop-ui/src/renderer/lib/wikilinks.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { normalizeWikiTarget, wikilinksToMarkdown } from './wikilinks'

describe('wikilinksToMarkdown', () => {
  it('turns wikilinks into yuri-node links, keeping aliases and skipping code', () => {
    expect(wikilinksToMarkdown('see [[Decisions]] and [[Auth Flow#Tokens|auth]]'))
      .toBe('see [Decisions](yuri-node:decisions) and [auth](yuri-node:auth%20flow)')
    expect(wikilinksToMarkdown('`[[x]]` and\n```\n[[y]]\n```\n[[z]]')).toBe('`[[x]]` and\n```\n[[y]]\n```\n[z](yuri-node:z)')
    expect(wikilinksToMarkdown('![[image.png]]')).toBe('[image.png](yuri-node:image.png)')
  })
  it('normalizes like the daemon', () => {
    expect(normalizeWikiTarget(' Projects/A.md#h|alias ')).toBe('projects/a')
  })
})
```

- [ ] **Step 3: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/desktop-ui exec vitest run src/renderer/lib/wikilinks.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 4: Implement it.** Create `apps/desktop-ui/src/renderer/lib/wikilinks.ts`:

```ts
/** Same rule as the daemon's normalizeLinkTarget (vault/note-format.ts). */
export function normalizeWikiTarget(raw: string): string {
  return raw.split('|')[0].split('#')[0].split('^')[0].trim().replace(/\.md$/i, '').toLowerCase()
}

/** Obsidian [[wikilinks]] → markdown links with a yuri-node: href, so the Markdown
 *  component can route a click to the graph. Code spans and fences are left alone. */
export function wikilinksToMarkdown(md: string): string {
  return md
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/!?\[\[([^\]\n]+)\]\]/g, (_m, inner: string) => {
      const label = (inner.split('|')[1] ?? inner.split('|')[0].split('#')[0]).trim()
      return `[${label}](yuri-node:${encodeURIComponent(normalizeWikiTarget(inner))})`
    })))
    .join('')
}
```

- [ ] **Step 5: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/desktop-ui exec vitest run src/renderer/lib/wikilinks.test.ts`
Expected: PASS.

- [ ] **Step 6: Create `Markdown.tsx`.**

```tsx
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { wikilinksToMarkdown } from '../../lib/wikilinks'

/**
 * Rendered markdown for her notes and pushed modals. Raw HTML is never rendered
 * (react-markdown's default) — notes can come from model output or a user's vault.
 * [[wikilinks]] become in-app links handed to onWikilink.
 */
export default function Markdown({ source, onWikilink }: { source: string; onWikilink?: (target: string) => void }) {
  return (
    <div className="md selectable">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => (url.startsWith('yuri-node:') ? url : defaultUrlTransform(url))}
        components={{
          a: ({ href, children }) => {
            if (href?.startsWith('yuri-node:')) {
              const target = decodeURIComponent(href.slice('yuri-node:'.length))
              return <button type="button" className="md-wikilink" onClick={() => onWikilink?.(target)}>{children}</button>
            }
            return <a href={href} target="_blank" rel="noreferrer">{children}</a>
          },
        }}
      >
        {wikilinksToMarkdown(source)}
      </ReactMarkdown>
    </div>
  )
}
```

- [ ] **Step 7: Create `SidePanel.tsx`.**

```tsx
import { useEffect, type ReactNode } from 'react'
import { Icon } from '.'

/** A panel that slides in from the right over the stage — reading something
 *  without leaving the view behind it. Escape or ✕ closes it. */
export default function SidePanel({ open, title, subtitle, badge, actions, onClose, children }: {
  open: boolean; title: string; subtitle?: string; badge?: string; actions?: ReactNode; onClose: () => void; children: ReactNode
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  return (
    <aside className="sidepanel" data-open={open} aria-hidden={!open} aria-label={title}>
      <header className="sidepanel-head">
        <div>
          {badge && <span className="sidepanel-badge">{badge}</span>}
          <h3>{title}</h3>
          {subtitle && <p className="sidepanel-sub">{subtitle}</p>}
        </div>
        <button type="button" className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="close" size={14} /></button>
      </header>
      {actions && <div className="sidepanel-actions">{actions}</div>}
      <div className="sidepanel-body scrollarea">{children}</div>
    </aside>
  )
}
```

`import { Icon } from '.'` assumes `components/ui/index.ts` re-exports `Icon`. If it doesn't, import from `./Icon`.

- [ ] **Step 8: Render markdown in `PushedModal`.**
  1. Import `Markdown from './ui/Markdown'`.
  2. Replace the body's conditional with:

     ```tsx
               {modal.type === 'markdown'
                 ? <Markdown source={modal.content} />
                 : modal.type === 'text'
                   ? <div style={{ whiteSpace: 'pre-wrap' }}>{modal.content}</div>
                   : <pre>{modal.content}</pre>}
     ```
  3. Update the comment above it: markdown is now rendered, but with raw HTML disabled, so model output can't inject markup.

- [ ] **Step 9: Add the styles to `views.css`.** Use the existing tokens only:

```css
/* ---- rendered markdown (notes, pushed modals) ---- */
.md { color: var(--ink); line-height: 1.55; font-size: 14px; }
.md h1, .md h2, .md h3 { font-family: var(--body); margin: 1.1em 0 .4em; }
.md h1 { font-size: 20px; } .md h2 { font-size: 16px; } .md h3 { font-size: 14px; color: var(--mut); }
.md ul, .md ol { padding-left: 1.2em; } .md li { margin: .2em 0; }
.md code { font-family: var(--mono); font-size: 12.5px; background: var(--panel2); padding: 1px 4px; border-radius: 4px; }
.md pre { background: var(--panel2); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; overflow: auto; }
.md pre code { background: none; padding: 0; }
.md a { color: var(--acc); }
.md table { border-collapse: collapse; } .md th, .md td { border: 1px solid var(--line2); padding: 4px 8px; }
.md hr { border: 0; border-top: 1px solid var(--line); }
.md-wikilink { background: none; border: 0; padding: 0; color: var(--acc); cursor: pointer; font: inherit; text-decoration: underline dotted; }

/* ---- side panel ---- */
.sidepanel {
   position: absolute; top: 0; right: 0; bottom: 0; width: min(440px, 92%);
   background: var(--panel); border-left: 1px solid var(--line2);
   display: flex; flex-direction: column; z-index: 6;
   transform: translateX(104%); transition: transform .22s ease; pointer-events: none;
}
.sidepanel[data-open="true"] { transform: none; pointer-events: auto; }
.sidepanel-head { display: flex; justify-content: space-between; gap: 12px; padding: 16px 18px 8px; }
.sidepanel-head h3 { margin: 4px 0 0; font-size: 17px; }
.sidepanel-sub { margin: 2px 0 0; color: var(--mut); font-size: 12px; }
.sidepanel-badge { font-family: var(--mono); font-size: 11px; color: var(--acc); text-transform: uppercase; letter-spacing: .06em; }
.sidepanel-actions { display: flex; flex-wrap: wrap; gap: 8px; padding: 0 18px 10px; }
.sidepanel-body { padding: 4px 18px 18px; overflow-y: auto; flex: 1; }
@media (max-width: 720px) { .sidepanel { width: 100%; } }
```

- [ ] **Step 10: Verify.**

Run: `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test`
Expected: PASS.

---

### Task 20: `MemoryView` (3D graph + list) and the `open-memory-path` IPC

**Files:**
- Create: `apps/desktop-ui/src/main/memory-paths.ts`
- Test: `apps/desktop-ui/src/main/memory-paths.test.ts`
- Modify: `apps/desktop-ui/src/main/index.ts`, `apps/desktop-ui/src/preload/index.ts`
- Create: `apps/desktop-ui/src/renderer/components/views/MemoryGraphCanvas.tsx`
- Rewrite: `apps/desktop-ui/src/renderer/components/views/MemoryView.tsx`
- Modify: `apps/desktop-ui/src/renderer/components/shell/Stage.tsx` (`MemoryView` gets `onSend`; vpanel `data-view`)
- Modify: `apps/desktop-ui/src/renderer/styles/shell.css`, `views.css`

**Interfaces:**
- Consumes:
  - `useMemoryGraphStore`, `visibleGraph`, `searchNodes` (Task 18)
  - `Markdown`, `SidePanel` (Task 19)
  - WS `get_memory_graph`, `get_memory_node`, `forget_memory_node` (Task 17)
- Produces:
  - `allowedMemoryRoots(home: string, configJson: string | null): string[]`
  - `isAllowedMemoryPath(target: string, roots: string[]): boolean`
  - **IPC:** `open-memory-path`, exposed as `window.yuri.openMemoryPath(path: string): Promise<boolean>`

- [ ] **Step 1: Write the failing test.** Create `apps/desktop-ui/src/main/memory-paths.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { allowedMemoryRoots, isAllowedMemoryPath } from './memory-paths'

describe('memory path allow-list', () => {
  it('allows the app vault, and the obsidian vault when configured', () => {
    expect(allowedMemoryRoots('/h', null)).toEqual(['/h/.yuri/vault'])
    expect(allowedMemoryRoots('/h', JSON.stringify({ memoryVault: { kind: 'obsidian', vaultPath: '/v/Brain', subfolder: 'Yuri' } }))).toEqual(['/h/.yuri/vault', '/v/Brain'])
    expect(allowedMemoryRoots('/h', '{broken')).toEqual(['/h/.yuri/vault'])
  })
  it('accepts only paths inside a root', () => {
    const roots = ['/h/.yuri/vault', '/v/Brain']
    expect(isAllowedMemoryPath('/v/Brain/Yuri/a.md', roots)).toBe(true)
    expect(isAllowedMemoryPath('/v/Brain/../secret.md', roots)).toBe(false)
    expect(isAllowedMemoryPath('/v/BrainX/a.md', roots)).toBe(false)
    expect(isAllowedMemoryPath('/etc/hosts', roots)).toBe(false)
  })
})
```

- [ ] **Step 2: Run it and confirm it fails.**

Run: `pnpm --filter @yuri/desktop-ui exec vitest run src/main/memory-paths.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement it.** Create `apps/desktop-ui/src/main/memory-paths.ts`:

```ts
import { join, resolve, sep } from 'path'

/** Folders the renderer may ask main to open: the app vault, plus the user's Obsidian
 *  vault when one is connected (read from config.json — main does not trust the page). */
export function allowedMemoryRoots(home: string, configJson: string | null): string[] {
  const roots = [join(home, '.yuri', 'vault')]
  try {
    const v = configJson ? JSON.parse(configJson)?.memoryVault : undefined
    if (v?.kind === 'obsidian' && typeof v.vaultPath === 'string' && v.vaultPath.trim()) roots.push(resolve(v.vaultPath.trim()))
  } catch { /* unreadable config — app vault only */ }
  return roots
}

export function isAllowedMemoryPath(target: string, roots: string[]): boolean {
  const t = resolve(target)
  return roots.some((r) => t === resolve(r) || t.startsWith(resolve(r) + sep))
}
```

- [ ] **Step 4: Run the test and confirm it passes.**

Run: `pnpm --filter @yuri/desktop-ui exec vitest run src/main/memory-paths.test.ts`
Expected: PASS.

- [ ] **Step 5: Add the IPC.**

In `main/index.ts`, import `allowedMemoryRoots` and `isAllowedMemoryPath` from `./memory-paths`, and `readFileSync` if it isn't already imported. Then add next to `reveal-log`:

```ts
    /** "Open in editor" for a memory note: only inside the vault folders. */
    ipcMain.handle('open-memory-path', async (_e, p: unknown) => {
        if (typeof p !== 'string') return false
        let cfg: string | null = null
        try { cfg = readFileSync(join(homedir(), '.yuri', 'config.json'), 'utf8') } catch { /* none yet */ }
        if (!isAllowedMemoryPath(p, allowedMemoryRoots(homedir(), cfg)) || !existsSync(p)) return false
        return (await shell.openPath(resolve(p))) === ''
    })
```

In `preload/index.ts`, add:

```ts
  /** Open a memory note in the default editor. Main refuses anything outside the vault folders. */
  openMemoryPath: (path: string): Promise<boolean> => ipcRenderer.invoke('open-memory-path', path),
```

- [ ] **Step 6: Create `MemoryGraphCanvas.tsx`.**

```tsx
import { useEffect, useRef, useState } from 'react'
import type { GraphLink, GraphNode, MemoryGraph } from '../../stores/memoryGraph'

const TYPE_TOKEN: Record<GraphNode['type'], string> = {
  yuri: '--acc', project: '--plan', note: '--good', 'user-note': '--mut', person: '--warn',
  conversation: '--dim', fact: '--ink', preference: '--danger', task: '--warn',
}
const TYPE_SIZE: Partial<Record<GraphNode['type'], number>> = { yuri: 14, project: 6 }

export function webglAvailable(): boolean {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')) } catch { return false }
}

const endId = (e: unknown) => (typeof e === 'object' && e ? (e as { id: string }).id : String(e))

/**
 * The 3D graph. 3d-force-graph (three.js) is imported on first mount so it never
 * weighs on startup; the instance is destroyed on unmount so leaving the view
 * frees its WebGL context. Colours come from the design tokens, so the graph
 * follows the theme.
 */
export default function MemoryGraphCanvas({ graph, focusId, onSelect }: {
  graph: MemoryGraph; focusId: string | null; onSelect: (id: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const fg = useRef<any>(null)
  const hover = useRef<{ node: string | null; near: Set<string> }>({ node: null, near: new Set() })
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let disposed = false
    let ro: ResizeObserver | null = null
    void import('3d-force-graph').then(({ default: ForceGraph3D }) => {
      if (disposed || !host.current) return
      const css = getComputedStyle(document.documentElement)
      const color = (n: GraphNode) => css.getPropertyValue(TYPE_TOKEN[n.type]).trim() || '#999'
      const line = css.getPropertyValue('--line2').trim() || '#444'
      const g = new (ForceGraph3D as any)(host.current, { controlType: 'orbit' })
        .backgroundColor('rgba(0,0,0,0)')
        .showNavInfo(false)
        .nodeId('id')
        .nodeLabel((n: GraphNode) => n.label)
        .nodeVal((n: GraphNode) => TYPE_SIZE[n.type] ?? 1 + Math.min(4, n.weight / 4))
        .nodeColor((n: GraphNode) => {
          const h = hover.current
          return !h.node || h.near.has(n.id) ? color(n) : line
        })
        .nodeOpacity(0.92)
        .linkColor(() => line)
        .linkOpacity(0.35)
        .linkWidth((l: GraphLink) => (hover.current.node && (endId(l.source) === hover.current.node || endId(l.target) === hover.current.node) ? 1.2 : 0))
        .linkDirectionalParticles((l: GraphLink) => (l.kind === 'wikilink' ? 2 : 0))
        .linkDirectionalParticleWidth(1.2)
        .cooldownTicks(200)
        .onNodeClick((n: GraphNode) => onSelect(n.id))
        .onNodeHover((n: GraphNode | null) => {
          const near = new Set<string>()
          if (n) {
            near.add(n.id)
            for (const l of g.graphData().links) {
              const s = endId(l.source), t = endId(l.target)
              if (s === n.id) near.add(t)
              if (t === n.id) near.add(s)
            }
          }
          hover.current = { node: n?.id ?? null, near }
          host.current!.style.cursor = n ? 'pointer' : 'grab'
          g.nodeColor(g.nodeColor()).linkWidth(g.linkWidth())
        })
      fg.current = g
      const fit = () => { if (host.current) g.width(host.current.clientWidth).height(host.current.clientHeight) }
      fit()
      ro = new ResizeObserver(fit)
      ro.observe(host.current)
      g.graphData({ nodes: graph.nodes.map((n) => ({ ...n })), links: graph.links.map((l) => ({ ...l })) })
    }).catch((err) => { console.error('[memory graph] failed to load:', err); setFailed(true) })
    return () => {
      disposed = true
      ro?.disconnect()
      try { fg.current?._destructor?.() } catch { /* already gone */ }
      fg.current = null
    }
  }, [])

  // New data: keep positions of nodes that already exist so the layout does not jump.
  useEffect(() => {
    const g = fg.current
    if (!g) return
    const prev = new Map<string, any>(g.graphData().nodes.map((n: any) => [n.id, n]))
    g.graphData({
      nodes: graph.nodes.map((n) => ({ ...(prev.get(n.id) ?? {}), ...n })),
      links: graph.links.map((l) => ({ ...l })),
    })
  }, [graph])

  // Fly to the focused node.
  useEffect(() => {
    const g = fg.current
    if (!g || !focusId) return
    const n = g.graphData().nodes.find((x: any) => x.id === focusId)
    if (!n || n.x === undefined) return
    const d = 70
    const r = 1 + d / Math.max(1, Math.hypot(n.x, n.y, n.z))
    g.cameraPosition({ x: n.x * r, y: n.y * r, z: n.z * r }, n, 900)
  }, [focusId])

  // Pause rendering while the window is hidden.
  useEffect(() => {
    const yuri = (window as any).yuri
    return yuri?.onWindowVisibility?.((visible: boolean) => {
      const g = fg.current
      if (!g) return
      if (visible) g.resumeAnimation(); else g.pauseAnimation()
    })
  }, [])

  if (failed) return <p className="viewsub">The 3D view could not start here — use the list.</p>
  return <div ref={host} className="memgraph" />
}
```

**Version check:** if `3d-force-graph@1.80.1`'s default export is a factory (`ForceGraph3D()(el)`) rather than a class, construct with `ForceGraph3D({ controlType: 'orbit' })(host.current)`. Confirm by reading `node_modules/3d-force-graph/dist/3d-force-graph.d.ts`.

- [ ] **Step 7: Rewrite `MemoryView.tsx`.**

```tsx
import { useCallback, useEffect, useMemo, useState } from 'react'
import { searchNodes, useMemoryGraphStore, visibleGraph, type GraphNodeType } from '../../stores/memoryGraph'
import { useVaultStore } from '../../stores/vault'
import Markdown from '../ui/Markdown'
import SidePanel from '../ui/SidePanel'
import MemoryGraphCanvas, { webglAvailable } from './MemoryGraphCanvas'

const TYPE_LABEL: Record<GraphNodeType, string> = {
  yuri: 'Yuri', project: 'Projects', note: 'Her notes', 'user-note': 'Your notes', person: 'People',
  conversation: 'Conversations', fact: 'Facts', preference: 'Preferences', task: 'Tasks',
}

/** Everything Yuri remembers, as a graph you can fly through (or a list). Click
 *  anything to read it; her own notes and memories can be forgotten from here. */
export default function MemoryView({ onSend }: { onSend: (msg: Record<string, unknown>) => void }) {
  const { graph, stale, selectedId, details, filters, mode } = useMemoryGraphStore()
  const { select, setFilters, setMode } = useMemoryGraphStore.getState()
  const obsidian = useVaultStore((s) => s.settings?.roots.mode === 'obsidian')
  const [focusId, setFocusId] = useState<string | null>(null)
  const [confirmForget, setConfirmForget] = useState(false)
  const canWebgl = useMemo(webglAvailable, [])

  useEffect(() => {
    if (stale) onSend({ type: 'get_memory_graph', includeWholeVault: filters.wholeVault })
  }, [stale, filters.wholeVault, onSend])
  useEffect(() => { useMemoryGraphStore.getState().markStale() }, [filters.wholeVault])
  useEffect(() => {
    if (selectedId && !details[selectedId]) onSend({ type: 'get_memory_node', id: selectedId })
  }, [selectedId, details, onSend])

  const open = useCallback((id: string) => { select(id); setFocusId(id); setConfirmForget(false) }, [select])
  const shown = useMemo(() => (graph ? visibleGraph(graph, filters) : null), [graph, filters])
  const projects = useMemo(() => graph?.nodes.filter((n) => n.type === 'project') ?? [], [graph])
  const matches = useMemo(() => (graph ? searchNodes(graph.nodes, filters.query) : []), [graph, filters.query])
  const detail = selectedId ? details[selectedId] : undefined
  const yuri = (window as any).yuri
  const effectiveMode = canWebgl ? mode : 'list'

  return (
    <div className="memview">
      <div className="memtools">
        <h2 className="viewtitle">Memory</h2>
        <div className="memsearch">
          <input type="search" placeholder="Find a memory…" value={filters.query} onChange={(e) => setFilters({ query: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter' && matches[0]) open(matches[0].id) }} />
          {matches.length > 0 && (
            <ul className="memsearch-results">
              {matches.map((m) => <li key={m.id}><button type="button" onClick={() => open(m.id)}>{m.label} <span>{TYPE_LABEL[m.type]}</span></button></li>)}
            </ul>
          )}
        </div>
        <div className="chips">
          <button type="button" className="chip" data-on={!filters.project} onClick={() => setFilters({ project: null })}>All</button>
          {projects.map((p) => (
            <button key={p.id} type="button" className="chip" data-on={filters.project === p.project} onClick={() => setFilters({ project: p.project ?? null })}>{p.label}</button>
          ))}
        </div>
        <div className="chips">
          {(Object.keys(TYPE_LABEL) as GraphNodeType[]).filter((t) => t !== 'yuri' && (t !== 'user-note' || obsidian)).map((t) => (
            <button key={t} type="button" className="chip" data-on={!filters.hidden.includes(t)}
              onClick={() => setFilters({ hidden: filters.hidden.includes(t) ? filters.hidden.filter((x) => x !== t) : [...filters.hidden, t] })}>{TYPE_LABEL[t]}</button>
          ))}
          {obsidian && <button type="button" className="chip" data-on={filters.wholeVault} onClick={() => setFilters({ wholeVault: !filters.wholeVault })}>Whole vault</button>}
          {canWebgl && <button type="button" className="chip" onClick={() => setMode(mode === 'graph' ? 'list' : 'graph')}>{mode === 'graph' ? 'List' : 'Graph'}</button>}
        </div>
      </div>

      {!shown ? <p className="viewsub">Loading her memory…</p>
        : effectiveMode === 'graph' ? <MemoryGraphCanvas graph={shown} focusId={focusId} onSelect={open} />
          : (
            <ul className="memlist scrollarea">
              {[...shown.nodes].filter((n) => n.type !== 'yuri').sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).map((n) => (
                <li key={n.id}><button type="button" onClick={() => open(n.id)}><span className="memlist-type">{TYPE_LABEL[n.type]}</span>{n.label}</button></li>
              ))}
            </ul>
          )}

      <SidePanel
        open={!!selectedId}
        onClose={() => select(null)}
        title={detail?.title ?? 'Loading…'}
        badge={detail ? TYPE_LABEL[detail.meta.type as GraphNodeType] ?? detail.meta.type : undefined}
        subtitle={detail?.meta.updated ? `Updated ${new Date(detail.meta.updated).toLocaleString()}${detail.meta.project ? ` · ${detail.meta.project}` : ''}` : detail?.meta.project}
        actions={detail && (
          <>
            {detail.meta.obsidianUri && <button type="button" className="chip" onClick={() => yuri?.openExternalUri?.(detail.meta.obsidianUri)}>Open in Obsidian</button>}
            {detail.meta.path && <button type="button" className="chip" onClick={() => yuri?.openMemoryPath?.(detail.meta.path)}>Open in editor</button>}
            {detail.meta.editable && !confirmForget && <button type="button" className="chip danger" onClick={() => setConfirmForget(true)}>Forget</button>}
            {confirmForget && (
              <>
                <span className="viewsub">Forget this for good?</span>
                <button type="button" className="chip danger" onClick={() => { onSend({ type: 'forget_memory_node', id: detail.id }); select(null); setConfirmForget(false) }}>Forget</button>
                <button type="button" className="chip" onClick={() => setConfirmForget(false)}>Keep</button>
              </>
            )}
          </>
        )}
      >
        {detail ? <Markdown source={detail.markdown || '_Empty._'} onWikilink={(t) => { const id = detail.meta.links[t]; if (id) open(id) }} /> : null}
      </SidePanel>
    </div>
  )
}
```

**Class names:** `chip` and `danger` may not exist yet. Check with `grep -n "\.chip" apps/desktop-ui/src/renderer/styles/*.css`. If they're missing, add the CSS in Step 9 rather than inventing new tokens.

- [ ] **Step 8: Wire `MemoryView` into `Stage.tsx`.**
  1. Change `{view === 'memory' && <MemoryView />}` to `{view === 'memory' && <MemoryView onSend={props.onSend} />}`.
  2. Add `data-view={view}` to the `<section className="vpanel ...">` element.

- [ ] **Step 9: Add the styles.**

In `shell.css`, after `.vpanel[data-open="true"]`, add:

```css
/* Memory needs the whole stage for its graph; she stays visible in the corner. */
.vpanel[data-view="memory"] { width: calc(100% - 52px); padding: 0; overflow: hidden; }
```

In `views.css`, add:

```css
/* ---- memory graph ---- */
.memview { position: relative; height: 100%; display: flex; flex-direction: column; }
.memtools { padding: 18px 22px 8px; display: flex; flex-direction: column; gap: 8px; z-index: 2; }
.memgraph { flex: 1; min-height: 0; }
.memsearch { position: relative; max-width: 360px; }
.memsearch input { width: 100%; }
.memsearch-results { position: absolute; top: 100%; left: 0; right: 0; margin: 4px 0 0; padding: 4px; list-style: none; background: var(--panel); border: 1px solid var(--line2); border-radius: 8px; z-index: 3; }
.memsearch-results button { width: 100%; text-align: left; background: none; border: 0; color: var(--ink); padding: 6px 8px; border-radius: 6px; cursor: pointer; }
.memsearch-results button:hover { background: var(--panel2); }
.memsearch-results span { color: var(--dim); font-size: 11px; margin-left: 6px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { border: 1px solid var(--line2); background: none; color: var(--mut); border-radius: 999px; padding: 3px 10px; font-size: 12px; cursor: pointer; }
.chip[data-on="true"] { color: var(--ink); border-color: var(--acc); }
.chip.danger { color: var(--danger); border-color: var(--danger); }
.memlist { list-style: none; margin: 0; padding: 0 22px 22px; overflow-y: auto; flex: 1; }
.memlist button { width: 100%; text-align: left; background: none; border: 0; border-bottom: 1px solid var(--line); color: var(--ink); padding: 8px 0; cursor: pointer; }
.memlist-type { display: inline-block; width: 110px; color: var(--dim); font-size: 11px; font-family: var(--mono); }
```

If a `.chip` rule already exists, keep the existing one and add only the missing attribute selectors.

- [ ] **Step 10: Verify.**

Run:

```bash
pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui build
```

Expected: PASS. The build output has a separate chunk for `3d-force-graph`/three: check `ls apps/desktop-ui/out/renderer/assets` for a large chunk that is not the entry.

---

### Task 21: End-to-end verification

**Files:**
- Modify: `docs/superpowers/specs/2026-10-15-project-memory-graph-design.md` (record the five plan deviations)
- Modify: `CLAUDE.md`, §3 "Where things live" table: add rows for the vault (`apps/daemon/src/vault/*`), `projects/project-memory.ts` and `memory-graph/*`

- [ ] **Step 1: Run the full verification.**

Run:

```bash
pnpm build && pnpm typecheck && pnpm --filter @yuri/memory-engine test && pnpm --filter @yuri/daemon test && pnpm --filter @yuri/desktop-ui test
```

Expected: every command succeeds. Paste the output.

- [ ] **Step 2: Do the manual end-to-end check** with `pnpm dev`. Record pass/fail for each item.
  1. Say "let's work on project-yuri", or ask her to diff it. Expected:
     - The activity log shows "project · active", then "project · studied" within a few minutes (if opencode is installed).
     - `~/.yuri/vault/projects/project-yuri-*/architecture.md` exists.
  2. Ask her to dispatch a small claude job in this repo. Expected:
     - JobPanel → "Context sent to the agent" shows the brief.
     - Afterwards, `log.md` has a new entry.
  3. Say "remember that in this repo we never mock the database". Expected: `conventions.md` gains the bullet.
  4. End the session, restart `pnpm dev`, and ask "what do you know about this project?". Expected: she answers from the vault (architecture, conventions, last work).
  5. Settings → Memory vault → choose the `Yuri-brain` vault → Move notes. Expected:
     - The files appear under `<vault>/Yuri/` in Obsidian.
     - Obsidian's graph shows the project hub linked to its notes.
     - Asking "search my notes for <something in a personal note>" returns it via `search_notes`.
  6. Open the Memory view. Expected:
     - The graph renders.
     - Hover highlights neighbours; click flies to the node and opens the side panel with rendered markdown.
     - A wikilink in the panel jumps to that note.
     - "Open in Obsidian" and "Open in editor" work.
     - "Forget" on a fact removes it after about 2 s.
     - The List toggle works.
  7. Rename the Obsidian vault folder in Finder, then restart. Expected: one error toast naming the path; the app keeps working; Memory → Settings shows "vault folder is missing".
- [ ] **Step 3: Check the packaged app** (CLAUDE.md §5). Run `pnpm package`, copy `Yuri.app` to `/tmp`, launch it, open the Memory view, and confirm the graph chunk loads. Then confirm the daemon starts from `/tmp` (better-sqlite3 resolves, `vault_notes` tables are created in `~/.yuri/yuri.db`).
- [ ] **Step 4: Update the docs.**
  1. Add the five "Deviations from the spec" items from this plan's header to the spec under a new `## Amendments (2026-10-15, from planning)` section.
  2. Add the three rows to CLAUDE.md §3:
     - `Memory vault (files, index, Obsidian) | apps/daemon/src/vault/*`
     - `Per-project memory (hub, notes, log, brief, bootstrap) | apps/daemon/src/projects/{project-memory,agent-brief,bootstrap}.ts`
     - `Memory graph | apps/daemon/src/memory-graph/*, renderer components/views/{MemoryView,MemoryGraphCanvas}.tsx`
- [ ] **Step 5: Report.** List which manual checks passed and which failed or were skipped, with reasons. Don't claim anything is done that wasn't run.
