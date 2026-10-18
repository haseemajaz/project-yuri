import { accessSync, constants } from 'fs';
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

/** Where CLIs are commonly installed, beyond the system defaults. */
function extraBinDirs(): string[] {
  const home = os.homedir();
  return [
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
