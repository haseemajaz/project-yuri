import fs from 'fs';
import path from 'path';

export type JobCwdReason = 'given' | 'path_in_task' | 'project_named' | 'none';

export interface JobCwdInput {
  cwd?: string;
  task: string;
  projectDirs: string[];
  home: string;
  exists: (p: string) => boolean;
  listDir: (p: string) => string[];
  /** Resolves symlinks; defaults to fs.realpathSync. Throwing means the path is unusable. */
  realpath?: (p: string) => string;
}

// Too generic to mean a project: a task saying "notes" or "the app" must not pick a folder by accident.
const GENERIC = new Set(['app', 'apps', 'api', 'web', 'docs', 'doc', 'notes', 'test', 'tests', 'tmp', 'temp', 'src', 'lib', 'data', 'build', 'dist', 'code', 'misc', 'work', 'demo', 'old', 'new', 'backup']);
const usableName = (n: string) => n.length >= 4 && !n.startsWith('.') && n !== 'node_modules' && !GENERIC.has(n.toLowerCase());

const within = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function insideHome(p: string, home: string): boolean {
  const rel = path.relative(home, p);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** The deepest existing directory named by an absolute path in the task, inside home. */
function pathInTask(task: string, home: string, exists: (p: string) => boolean, realpath: (p: string) => string): string | null {
  let realHome = home;
  try { realHome = realpath(home); } catch { /* keep the given home */ }
  let best: string | null = null;
  for (const m of task.matchAll(/(?:^|[\s"'`(])(\/[^\s"'`)<>,;]*)/g)) {
    let p = path.normalize(m[1].replace(/[.:!?]+$/, ''));
    while (p.length > 1) {
      if (insideHome(p, home) && exists(p)) {
        // A symlink inside home may lead out of it: judge the real location.
        let real: string | null = null;
        try { real = realpath(p); } catch { /* unresolvable: unusable */ }
        if (real && insideHome(real, realHome) && (!best || p.length > best.length)) best = p;
        break;
      }
      p = path.dirname(p);
    }
  }
  return best;
}

/**
 * Where a job should run when the caller gave no (valid) folder. Never guesses: an unknown name or a path
 * outside the home folder yields null, and the caller keeps its default workspace.
 */
export function resolveJobCwd(input: JobCwdInput): { cwd: string | null; reason: JobCwdReason } {
  const { cwd, task, projectDirs, home, exists, listDir } = input;
  const realpath = input.realpath ?? ((p: string) => fs.realpathSync(p));
  if (cwd && exists(cwd)) return { cwd, reason: 'given' };

  // A project named in the task beats a bare path: "the X project in ~/Projects/" means X, not its parent.
  let named: string | null = null;
  let namedLen = 0;
  for (const dir of projectDirs) {
    let children: string[] = [];
    try { children = listDir(dir); } catch { /* unreadable dir: no candidates */ }
    for (const name of children) {
      if (!usableName(name) || name.length <= namedLen) continue;
      const re = new RegExp(`(?<![A-Za-z0-9_-])${escapeRe(name)}(?![A-Za-z0-9_-])`, 'i');
      const full = path.join(dir, name);
      if (re.test(task) && exists(full)) { named = full; namedLen = name.length; }
    }
  }
  const p = pathInTask(task, home, exists, realpath);
  // An explicit path wins over a name match that is not inside it.
  if (named && (!p || within(named, p))) return { cwd: named, reason: 'project_named' };
  if (p) return { cwd: p, reason: 'path_in_task' };
  return { cwd: null, reason: 'none' };
}

export const isDirectory = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/**
 * Where a job an opencode session delegates should run: the folder the model gave when it exists
 * (the same check the voice path makes), else the session's own folder, else whatever the task
 * names; undefined means the default workspace.
 */
export function delegateCwd(input: JobCwdInput & { directory?: string; sessionDir?: string }): string | undefined {
  const { directory, sessionDir, ...rest } = input;
  const found = resolveJobCwd({ ...rest, cwd: directory });
  if (found.reason === 'given') return found.cwd ?? undefined;
  if (sessionDir && rest.exists(sessionDir)) return sessionDir;
  return found.cwd ?? undefined;
}
