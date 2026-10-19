import { accessSync, constants, readdirSync, readFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * PATH for third-party CLIs the daemon shells out to (opencode, and whatever
 * `dispatch_subagent` is pointed at).
 *
 * A process launched from Finder — which is every packaged build — inherits a
 * minimal PATH (`/usr/bin:/bin:/usr/sbin:/sbin`). None of the places these tools
 * actually install to are on it, so `opencode` resolves in your terminal and
 * ENOENTs in the app. Append the well-known install locations.
 *
 * This lived in three places (job-manager, opencode-brain's CLI fallback, and
 * nowhere at all for the SDK) and had drifted between them, which is how the
 * packaged app ended up with a thinker that could never start: the SDK spawns
 * opencode itself and takes no env, so an augmented PATH passed to *our* spawns
 * did nothing for it. `installSystemPath()` fixes the daemon's own environment
 * once at startup so every child inherits it, however it is launched.
 */

/** `v24.16.0` → [24, 16, 0]; anything else → null. */
function semver(v: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * The `bin` dir of nvm's default Node, or null without nvm. nvm only puts Node on the
 * PATH of an interactive shell, so a Finder-launched app never sees `node` / `npx` —
 * and every `npx` MCP server died at spawn. The default alias may be an exact version
 * (`v22.1.0`), a prefix (`24`, `24.16`) or a name (`node`, `lts/*`); prefixes resolve to
 * the newest matching install, names (and no alias) to the newest install overall.
 */
export function nvmNodeBin(nvmDir: string): string | null {
  const versionsDir = path.join(nvmDir, 'versions', 'node');
  let installed: Array<{ name: string; v: number[] }>;
  try {
    installed = readdirSync(versionsDir)
      .map((name) => ({ name, v: semver(name) }))
      .filter((x): x is { name: string; v: number[] } => x.v !== null)
      .sort((a, b) => b.v[0]! - a.v[0]! || b.v[1]! - a.v[1]! || b.v[2]! - a.v[2]!);
  } catch {
    return null;
  }
  if (installed.length === 0) return null;
  let alias = '';
  try { alias = readFileSync(path.join(nvmDir, 'alias', 'default'), 'utf8').trim().replace(/^v/, ''); } catch { /* no default */ }
  const wanted = /^\d+(\.\d+){0,2}$/.test(alias) ? alias.split('.').map(Number) : null;
  const pick = (wanted && installed.find((x) => wanted.every((n, i) => x.v[i] === n))) || installed[0]!;
  return path.join(versionsDir, pick.name, 'bin');
}

/** Where CLIs are commonly installed, beyond the system defaults. */
function extraBinDirs(): string[] {
  const home = os.homedir();
  const nvmBin = nvmNodeBin(process.env.NVM_DIR || path.join(home, '.nvm'));
  return [
    ...(nvmBin ? [nvmBin] : []),
    // Other Node version managers' shims (each is a no-op when the manager isn't installed).
    path.join(home, '.local', 'share', 'mise', 'shims'),
    path.join(home, '.asdf', 'shims'),
    path.join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'),
    path.join(home, 'Library', 'Application Support', 'fnm', 'aliases', 'default', 'bin'),
    '/opt/homebrew/bin',        // Homebrew, Apple silicon
    '/usr/local/bin',           // Homebrew, Intel + most installers
    path.join(home, '.local', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.opencode', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, 'go', 'bin'),         // `go install` (e.g. whatsapp-mcp)
  ];
}

/** The current PATH plus the well-known install dirs, without duplicates. */
export function expandedPath(): string {
  const parts = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of extraBinDirs()) if (!parts.includes(dir)) parts.push(dir);
  return parts.join(path.delimiter);
}

/**
 * Widen the daemon's OWN PATH. Call once at startup, before anything spawns.
 *
 * Needed because a dependency that spawns on our behalf (the opencode SDK) has
 * no way to be handed an environment — it inherits ours.
 */
export function installSystemPath(): void {
  process.env.PATH = expandedPath();
}

/**
 * Why a stdio MCP server's command can't start, or null when it can be found. Without
 * this a missing command surfaced as "write EPIPE" — the client wrote to a process that
 * had already died — which says nothing about the fix.
 */
export function missingCommand(command: string): string | null {
  if (path.isAbsolute(command)) {
    try { accessSync(command, constants.X_OK); return null; } catch {
      return `"${command}" doesn't exist or isn't executable.`;
    }
  }
  if (findExecutable(command)) return null;
  return `"${command}" isn't on Yuri's PATH (an app opened from Finder doesn't get your shell's PATH). ` +
    `Install it somewhere standard, or use its full path (run \`which ${command}\` in a terminal), then reconnect.`;
}

/**
 * Absolute path to `name` on the expanded PATH, or null.
 *
 * Used to tell "the tool is not installed" apart from "the tool failed", which
 * are very different things to show a user: one is a one-time install, the other
 * is a bug worth reporting.
 */
export function findExecutable(name: string): string | null {
  for (const dir of expandedPath().split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not here, or not executable
    }
  }
  return null;
}
