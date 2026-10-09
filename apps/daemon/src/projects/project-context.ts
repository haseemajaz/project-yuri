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

export interface ProjectFacts {
  stack: string[];
  packageManager?: string;
  branch?: string;
}

export type NoteSection = 'rules' | 'tasks' | 'notes';

const SECTION_HEADINGS: Record<NoteSection, string> = {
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
 * run "nowhere in particular" does not become a project.
 */
export function findProjectRoot(dir: string, home = os.homedir()): string | null {
  const cur = path.resolve(dir);
  const notProjects = new Set([home, path.parse(cur).root, path.join(home, '.yuri', 'workspace')]);
  if (notProjects.has(cur) || !fs.existsSync(cur)) return null;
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

/** Prompt cap for one project file — her context is shared with everything else. */
const PROJECT_BLOCK_CAP = 4000;

/** The ACTIVE PROJECT section of her prompt (or the mid-session injection). */
export function buildProjectBlock(record: ProjectRecord, md: string | undefined): string {
  const body = (md ?? '').replace(FACTS_START, '').replace(FACTS_END, '').trim();
  const clipped = body.length > PROJECT_BLOCK_CAP ? `${body.slice(0, PROJECT_BLOCK_CAP)}\n… (file continues)` : body;
  return [
    `--- ACTIVE PROJECT: ${record.name} ---`,
    'The code project the user is working on with you right now. Use its rules when you dispatch or review work there; when they tell you a lasting rule or a to-do for it, save it with update_project_notes.',
    clipped || `Root: ${record.rootPath}`,
  ].join('\n');
}
