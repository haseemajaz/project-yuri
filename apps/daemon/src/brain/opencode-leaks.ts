import { execFile } from 'child_process';

/**
 * One-off sweep of `opencode serve` processes Yuri leaked: those the OLD per-run
 * design orphaned (the daemon spawned a private server via the SDK and left it on
 * exit), and shared servers of an instance that is no longer the recorded one (left
 * behind when the record moved on without being able to stop them). The heuristic
 * is deliberately strict — it must never touch a server the user started
 * themselves — so every clause of a branch below has to hold.
 */

export interface ProcInfo {
  pid: number;
  ppid: number;
  argv: string;
  cwd: string | null;
  hasConfigContentEnv: boolean;
  hasYuriMarker: boolean;
  /** Carries YURI_OPENCODE_INSTANCE, and it is not the recorded (current) instance. */
  isOtherYuriInstance: boolean;
}

// Exactly the argv the SDK used; a user's `opencode serve --port 4096` has no --hostname=.
const SDK_ARGV = /^\S*opencode serve --hostname=127\.0\.0\.1 --port=\d+$/;
// How the shared server is spawned (opencode-server.ts). A wrapper may run it as
// `node …/opencode serve …`, so a prefix is allowed; the instance env decides.
const SHARED_ARGV = /(^|[\s/])opencode\S* serve --hostname 127\.0\.0\.1 --port \d+$/;

/** macOS aliases: /tmp, /var and /etc live under /private. */
function canon(p: string): string {
  const stripped = p.length > 1 ? p.replace(/\/+$/, '') : p;
  return /^\/(tmp|var|etc)(\/|$)/.test(stripped) ? `/private${stripped}` : stripped;
}

/** A real path-prefix check: `/a/b` contains `/a/b` and `/a/b/c`, not `/a/b-other`. */
function isUnder(cwd: string, root: string): boolean {
  const c = canon(cwd);
  const r = canon(root);
  return c === r || c.startsWith(r === '/' ? '/' : `${r}/`);
}

export function isLeakedYuriServer(p: ProcInfo, roots: string[], keepPid: number | null): boolean {
  if (keepPid !== null && p.pid === keepPid) return false;
  if (p.ppid !== 1) return false;
  // A shared server of a previous instance: Yuri's own env marker with an instance id
  // that is not the recorded one. Its cwd is the home dir, so no root check applies.
  if (SHARED_ARGV.test(p.argv)) return p.hasYuriMarker && p.isOtherYuriInstance;
  if (!SDK_ARGV.test(p.argv)) return false;
  if (!p.hasConfigContentEnv && !p.hasYuriMarker) return false;
  if (!p.cwd) return false;
  return roots.some((r) => isUnder(p.cwd as string, r));
}

/** Returns how many leaked servers were killed. A failing kill is skipped, not fatal. */
export async function sweepLeakedServers(
  list: () => Promise<ProcInfo[]>,
  kill: (pid: number) => Promise<void>,
  roots: string[],
  keepPid: number | null,
): Promise<number> {
  let procs: ProcInfo[];
  try {
    procs = await list();
  } catch {
    return 0;
  }
  let n = 0;
  for (const p of procs) {
    if (!isLeakedYuriServer(p, roots, keepPid)) continue;
    try {
      await kill(p.pid);
      n++;
    } catch {
      /* already gone, or not ours to kill */
    }
  }
  return n;
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? '' : stdout);
    });
  });
}

/**
 * Candidates are found by argv FIRST; only those get the env/cwd probes. The
 * `ps eww` output holds the server password, so it is reduced to booleans here
 * (the instance id is compared in memory against `currentInstance`, the recorded
 * one) and never returned or logged.
 */
export async function realProcList(currentInstance: string | null): Promise<ProcInfo[]> {
  const out = await run('ps', ['-axo', 'pid=,ppid=,command=']);
  const candidates: Array<{ pid: number; ppid: number; argv: string }> = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const argv = m[3].trim();
    if (SDK_ARGV.test(argv) || SHARED_ARGV.test(argv)) candidates.push({ pid: Number(m[1]), ppid: Number(m[2]), argv });
  }
  const result: ProcInfo[] = [];
  for (const c of candidates) {
    const env = await run('ps', ['eww', '-o', 'command=', '-p', String(c.pid)]);
    const lsof = await run('lsof', ['-a', '-p', String(c.pid), '-d', 'cwd', '-Fn']);
    const cwdLine = lsof.split('\n').find((l) => l.startsWith('n'));
    const hasYuriMarker = /(^|\s)YURI_OPENCODE_OWNER=yuri(\s|$)/.test(env);
    const instance = /(?:^|\s)YURI_OPENCODE_INSTANCE=(\S+)/.exec(env)?.[1] ?? null;
    result.push({
      ...c,
      cwd: cwdLine ? cwdLine.slice(1) : null,
      hasConfigContentEnv: env.includes('OPENCODE_CONFIG_CONTENT='),
      hasYuriMarker,
      isOtherYuriInstance: hasYuriMarker && instance !== null && instance !== currentInstance,
    });
  }
  return result;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** SIGTERM, then SIGKILL after 3 s if it is still there. */
export async function realKill(pid: number): Promise<void> {
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (!alive(pid)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* gone */
  }
}
