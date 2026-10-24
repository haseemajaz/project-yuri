// apps/daemon/src/projects/project-context.ts
//
// Per-project context: ~/.yuri/projects/<slug>.md, one file per code project the
// user works on with her. The top of the file is facts she detects (stack,
// package manager, branch) and refreshes every time; below it are sections she
// and the user fill in — key rules and open tasks — which are never overwritten.
//
// Detection reads files only (no git process): it runs on every job dispatch and
// diff, and the daemon's event loop is the one carrying her voice.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ProjectRecord } from '@yuri/memory-engine';
import { parseNote, renderNote } from '../vault/note-format';

export interface ProjectFacts {
  stack: string[];
  packageManager?: string;
  branch?: string;
}

export type NoteSection = 'overview' | 'rules' | 'tasks' | 'notes';

const SECTION_HEADINGS: Record<NoteSection, string> = {
  overview: '## Overview',
  rules: '## Key rules',
  tasks: '## Open tasks',
  notes: '## Notes',
};

const FACTS_START = '<!-- facts: refreshed by Yuri on each visit; edit the sections below instead -->';
const FACTS_END = '<!-- /facts -->';

/**
 * The project a folder belongs to: the nearest ancestor with a `.git`, else the
 * folder itself. Null for folders that are not a project at all — the home
 * directory, the filesystem root, and Yuri's own scratch workspace — so a job
 * run "nowhere in particular" does not become a project. A file is never a
 * project: it is looked up from the folder that holds it (she was handed
 * `brain-test/notes.md` once, and `notes-md` became a project).
 */
export function findProjectRoot(dir: string, home = os.homedir()): string | null {
  let cur = path.resolve(dir);
  let stat: fs.Stats;
  try { stat = fs.statSync(cur); } catch { return null; }
  // A symlinked file belongs with what it points to, not with the folder holding the link.
  if (!stat.isDirectory()) {
    try { cur = fs.realpathSync(cur); } catch { /* keep the link's own path */ }
    cur = path.dirname(cur);
  }
  const workspace = path.join(home, '.yuri', 'workspace');
  // Her scratch space: nothing in it is the user's project, however deep or even if it is a checkout.
  const rel = path.relative(workspace, cur);
  if (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) return null;
  const notProjects = new Set([home, path.parse(cur).root, workspace]);
  if (notProjects.has(cur)) return null;
  for (let p = cur; !notProjects.has(p); p = path.dirname(p)) {
    if (fs.existsSync(path.join(p, '.git'))) return p;
    if (path.dirname(p) === p) break;
  }
  return cur;
}

/** The checked-out branch, read from .git/HEAD (following a worktree's `gitdir:`). */
function readBranch(root: string): string | undefined {
  try {
    let gitDir = path.join(root, '.git');
    if (fs.statSync(gitDir).isFile()) {
      const m = fs.readFileSync(gitDir, 'utf8').match(/^gitdir:\s*(.+)$/m);
      if (!m) return undefined;
      gitDir = path.resolve(root, m[1].trim());
    }
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = head.match(/^ref:\s*refs\/heads\/(.+)$/);
    return ref ? ref[1] : `detached at ${head.slice(0, 8)}`;
  } catch {
    return undefined;
  }
}

/** What the project is built with, from its manifest files. */
export function detectProjectFacts(root: string): ProjectFacts {
  const has = (f: string) => fs.existsSync(path.join(root, f));
  const stack: string[] = [];
  let packageManager: string | undefined;

  if (has('package.json')) {
    let deps: Record<string, unknown> = {};
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      deps = { ...pkg.dependencies, ...pkg.devDependencies };
    } catch { /* unreadable — still a Node project */ }
    stack.push(has('tsconfig.json') || 'typescript' in deps ? 'TypeScript' : 'JavaScript');
    for (const [dep, label] of [
      ['react', 'React'], ['next', 'Next.js'], ['vue', 'Vue'], ['svelte', 'Svelte'], ['electron', 'Electron'],
      ['express', 'Express'], ['fastify', 'Fastify'], ['vitest', 'Vitest'], ['jest', 'Jest'], ['turbo', 'Turborepo'],
    ] as const) {
      if (dep in deps) stack.push(label);
    }
    packageManager = has('pnpm-lock.yaml') || has('pnpm-workspace.yaml') ? 'pnpm'
      : has('yarn.lock') ? 'yarn'
        : has('bun.lockb') || has('bun.lock') ? 'bun'
          : 'npm';
  }
  if (has('go.mod')) { stack.push('Go'); packageManager ??= 'go modules'; }
  if (has('Cargo.toml')) { stack.push('Rust'); packageManager ??= 'cargo'; }
  if (has('pyproject.toml') || has('requirements.txt')) {
    stack.push('Python');
    packageManager ??= has('uv.lock') ? 'uv' : has('poetry.lock') ? 'poetry' : 'pip';
  }
  if (has('pom.xml')) { stack.push('Java'); packageManager ??= 'maven'; }
  if (has('build.gradle') || has('build.gradle.kts')) { stack.push('JVM (Gradle)'); packageManager ??= 'gradle'; }

  return { stack, packageManager, branch: readBranch(root) };
}

function factsBlock(record: ProjectRecord, facts: ProjectFacts): string {
  return [
    FACTS_START,
    `Root: ${record.rootPath}`,
    `Stack: ${facts.stack.length ? facts.stack.join(', ') : 'unknown'}`,
    ...(facts.packageManager ? [`Package manager: ${facts.packageManager}`] : []),
    ...(facts.branch ? [`Branch: ${facts.branch}`] : []),
    FACTS_END,
  ].join('\n');
}

/**
 * The project's file with its facts block refreshed. Everything outside the
 * block — the user's and her own notes — is kept exactly as it was. A missing
 * file gets the skeleton.
 */
export function renderProjectFile(existing: string | undefined, record: ProjectRecord, facts: ProjectFacts): string {
  const block = factsBlock(record, facts);
  if (!existing?.trim()) {
    return [`# ${record.name}`, '', block, '', SECTION_HEADINGS.rules, '', SECTION_HEADINGS.tasks, '', SECTION_HEADINGS.notes, ''].join('\n');
  }
  const start = existing.indexOf(FACTS_START);
  const end = existing.indexOf(FACTS_END);
  if (start !== -1 && end > start) {
    return existing.slice(0, start) + block + existing.slice(end + FACTS_END.length);
  }
  // Hand-written file without a block: put the facts under its title.
  const lines = existing.split('\n');
  const at = lines[0]?.startsWith('# ') ? 1 : 0;
  return [...lines.slice(0, at), '', block, ...lines.slice(at)].join('\n');
}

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

/**
 * Add a bullet to a section (creating the section if the user deleted it), or
 * remove the bullets that contain `text`. Returns the file unchanged, and
 * `changed: false`, when there was nothing to do.
 */
export function editSection(
  md: string,
  section: NoteSection,
  text: string,
  action: 'add' | 'remove' = 'add',
): { md: string; changed: boolean } {
  const note = text.replace(/\s+/g, ' ').trim();
  if (!note) return { md, changed: false };
  const heading = SECTION_HEADINGS[section];
  const lines = md.split('\n');
  let h = lines.findIndex((l) => l.trim() === heading);
  if (h === -1) {
    if (action === 'remove') return { md, changed: false };
    lines.push('', heading, '');
    h = lines.length - 2;
  }
  let end = h + 1;
  while (end < lines.length && !lines[end].startsWith('## ')) end++;

  if (action === 'remove') {
    const needle = note.toLowerCase();
    const kept = lines.filter((l, i) => !(i > h && i < end && l.trim().startsWith('- ') && l.toLowerCase().includes(needle)));
    return { md: kept.join('\n'), changed: kept.length !== lines.length };
  }
  const bullet = `- ${note}`;
  if (lines.slice(h + 1, end).some((l) => l.trim() === bullet)) return { md, changed: false };
  // After the section's last bullet (or right under the heading), before its trailing blank lines.
  let insertAt = end;
  while (insertAt > h + 1 && !lines[insertAt - 1].trim()) insertAt--;
  lines.splice(insertAt, 0, bullet);
  return { md: lines.join('\n'), changed: true };
}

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
