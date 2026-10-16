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
let changes = 0;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-'));
  repo = path.join(tmp, 'My App');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), '{"devDependencies":{"vitest":"1"}}');
  changes = 0;
  const db = openDb(':memory:');
  const index = new VaultIndex(db);
  projects = new ProjectStore(db);
  vault = new VaultService({ index, roots: () => resolveVaultRoots(undefined, tmp), onChange: () => { changes++; } });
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

  it('does not rewrite the hub when only the updated stamp would change', async () => {
    const rec = projects.touch(repo);
    pm.refreshHub(rec);
    const before = changes;
    await new Promise((r) => setTimeout(r, 5));
    pm.refreshHub(rec);
    expect(changes).toBe(before);
    fs.writeFileSync(path.join(repo, 'package.json'), '{"devDependencies":{"vitest":"1"},"dependencies":{"react":"1"}}');
    expect(pm.refreshHub(rec)).toContain('React');
    expect(changes).toBeGreaterThan(before);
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

describe('ProjectMemory note updates', () => {
  it('compares against at most the last 30 active bullets, embedding each text once across calls', async () => {
    const rec = projects.touch(repo);
    const existing = Array.from({ length: 100 }, (_, i) => `- existing bullet number ${i}`).join('\n');
    vault.write(`projects/${rec.slug}/conventions.md`, `---\ntitle: Conventions\nkind: conventions\n---\n# Conventions\n\n${existing}\n\n## Archive\n- archived thing\n`);
    const embedded: string[] = [];
    const embed = async (t: string) => { embedded.push(t); return new Float32Array([t.length % 7, 1]); };
    await pm.applyNoteUpdates([{ project: rec.slug, note: 'conventions', bullets: ['brand new idea', 'another'] }], 'conv:1', embed);
    expect(embedded.length).toBeLessThanOrEqual(30 + 2);
    expect(embedded).not.toContain('archived thing');
    const first = embedded.length;
    await pm.applyNoteUpdates([{ project: rec.slug, note: 'conventions', bullets: ['brand new idea'] }], 'conv:2', embed);
    // Only bullets the first call added are new to the cache.
    expect(embedded.length - first).toBeLessThanOrEqual(2);
  });

  it('never merges extracted bullets into the work log', async () => {
    const rec = projects.touch(repo);
    expect(await pm.applyNoteUpdates([{ project: rec.slug, note: ' Log ', bullets: ['x'] }], 'conv:1')).toBe(0);
    expect(vault.exists(`projects/${rec.slug}/log.md`)).toBe(false);
  });
});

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
    // The log is machine-written; a voice edit must not merge bullets into it.
    expect(pm.editNote(rec, 'log', 'sneaky', 'add')).toMatch(/^Error:/);
  });
});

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

  it('a conventions-only answer is a failure (kept, but retried) so it does not re-study daily forever as done', async () => {
    const rec = projects.touch(repo);
    pm.refreshHub(rec);
    expect(await pm.maybeBootstrap(rec, async () => '## Overview\n- a demo\n## Conventions\n- vitest for tests')).toBe('failed');
    expect(vault.read(`projects/${rec.slug}/conventions.md`)).toContain('vitest for tests');
    expect(pm.hub(rec)).toContain('- a demo');
  });
});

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
