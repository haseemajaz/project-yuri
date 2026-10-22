import * as fs from 'fs';
import * as path from 'path';

/**
 * Antigravity (agy 1.4.3) PreToolUse hook that routes Yuri's agy runs through her on-screen
 * approval card. Format verified against a real agy: hooks.json is keyed by hook name, the hook
 * runs via `sh -c`, `{"decision":"auto_approve"}` runs the command and `deny` blocks it.
 * This module only edits OUR named entry, so the user's other hooks are never touched.
 */
export const AGY_HOOK_NAME = 'yuri-approvals';
export const AGY_HOOK_TIMEOUT_S = 150; // covers the 2-minute approval wait
const MATCHER = 'run_command';

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The bridge. With no YURI_AGY_JOB (the user's own agy session) it prints nothing and exits at
 * once. The job id is hex-percent-encoded so any id is URL-safe; every expansion is quoted; the
 * token is only ever passed to curl, never printed.
 */
export function bridgeScript(): string {
  return `#!/bin/sh
# Yuri <-> Antigravity approval bridge. Installed by Yuri; safe to delete.
[ -n "$YURI_AGY_JOB" ] || exit 0
JOB=$(printf %s "$YURI_AGY_JOB" | od -An -tx1 | tr -d ' \\n' | sed 's/../%&/g')
/usr/bin/curl -sf --max-time 145 \\
  -H "Authorization: Bearer $YURI_AGY_TOKEN" \\
  -H 'Content-Type: application/json' \\
  --data-binary @- "$YURI_AGY_URL/agy/approve?job=$JOB" \\
  && exit 0
printf '%s\\n' '{"decision":"deny","reason":"Yuri isn'"'"'t running."}'
exit 0
`;
}

export function hookEntry(bridgePath: string, timeoutS: number): Json {
  return {
    enabled: true,
    PreToolUse: [{ matcher: MATCHER, hooks: [{ type: 'command', command: bridgePath, timeout: timeoutS }] }],
  };
}

const asFile = (current: unknown): Json => (isObj(current) ? current : {});

export function planInstall(current: unknown): { summary: string[]; alreadyInstalled: boolean } {
  const f = asFile(current);
  const alreadyInstalled = AGY_HOOK_NAME in f;
  return {
    alreadyInstalled,
    summary: [
      `Add a "${AGY_HOOK_NAME}" PreToolUse hook (run_command) to ~/.gemini/config/hooks.json`,
      'Write the bridge script to ~/.yuri/bin/yuri-agy-approve',
      'Back up the existing hooks file first; other hooks are left untouched',
      'Only Yuri-launched Antigravity runs are affected; your own agy sessions are not',
    ],
  };
}

export function applyInstall(current: unknown, bridgePath: string, timeoutS: number): { next: Json; createdFile: boolean } {
  const createdFile = !isObj(current);
  return { next: { ...asFile(current), [AGY_HOOK_NAME]: hookEntry(bridgePath, timeoutS) }, createdFile };
}

/** Null means "delete the file" (we created it and nothing else is left). */
export function applyRemove(current: unknown, record: { createdFile: boolean } | null): Json | null {
  if (!isObj(current)) return null;
  const { [AGY_HOOK_NAME]: _ours, ...rest } = current;
  if (Object.keys(rest).length === 0 && record?.createdFile) return null;
  return rest;
}

export function status(current: unknown, bridgePath: string): 'installed' | 'not_installed' | 'outdated' {
  const e = asFile(current)[AGY_HOOK_NAME];
  if (e === undefined) return 'not_installed';
  if (!isObj(e) || e.enabled !== true || !Array.isArray(e.PreToolUse)) return 'outdated';
  const g = e.PreToolUse[0];
  const h = isObj(g) && Array.isArray(g.hooks) ? g.hooks[0] : undefined;
  return isObj(g) && g.matcher === MATCHER && isObj(h) && h.type === 'command' && h.command === bridgePath
    ? 'installed' : 'outdated';
}

// ---- disk -----------------------------------------------------------------

export const hooksPath = (home: string) => path.join(home, '.gemini', 'config', 'hooks.json');
export const bridgePathOf = (home: string) => path.join(home, '.yuri', 'bin', 'yuri-agy-approve');
const recordPath = (home: string) => path.join(home, '.yuri', 'agy-hooks-installed.json');

function atomicWrite(file: string, data: string, mode: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

function readJson(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Where to write: a symlinked hooks file is written THROUGH to its target, never replaced by a regular file. */
function writeTarget(file: string): string {
  try { return fs.realpathSync(file); } catch { return file; }
}

export function install(home: string): void {
  const bridge = bridgePathOf(home);
  atomicWrite(bridge, bridgeScript(), 0o755);

  const file = hooksPath(home);
  const existed = fs.existsSync(file);
  const current = existed ? readJson(file) : null;
  if (existed) {
    // The file is unparseable: refuse rather than overwrite what the user has.
    if (!isObj(current)) throw new Error(`${file} is not a JSON object; not touching it`);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    atomicWrite(path.join(home, '.yuri', 'backups', `agy-hooks-${stamp}.json`), fs.readFileSync(file, 'utf8'), 0o600);
  }
  const prior = readJson(recordPath(home));
  const priorCreated = isObj(prior) && typeof prior.createdFile === 'boolean' ? prior.createdFile : null;
  const { next, createdFile } = applyInstall(existed ? current : null, bridge, AGY_HOOK_TIMEOUT_S);
  atomicWrite(writeTarget(file), JSON.stringify(next, null, 2) + '\n', 0o644);
  // A reinstall must not forget that we created the file in the first place.
  atomicWrite(recordPath(home), JSON.stringify({ createdFile: priorCreated ?? createdFile, bridge, installedAt: new Date().toISOString() }), 0o600);
}

export function remove(home: string): void {
  const file = hooksPath(home);
  const rec = readJson(recordPath(home));
  const record = isObj(rec) && typeof rec.createdFile === 'boolean' ? { createdFile: rec.createdFile } : null;
  if (fs.existsSync(file)) {
    const current = readJson(file);
    if (isObj(current)) {
      const next = applyRemove(current, record);
      if (next === null) fs.rmSync(file, { force: true });
      else atomicWrite(writeTarget(file), JSON.stringify(next, null, 2) + '\n', 0o644);
    }
  }
  fs.rmSync(bridgePathOf(home), { force: true });
  fs.rmSync(recordPath(home), { force: true });
}

/** Whether our hook is installed and current on disk. Never throws: any error is "not installed". */
export function isInstalled(home: string): boolean {
  try { return status(readJson(hooksPath(home)), bridgePathOf(home)) === 'installed'; } catch { return false; }
}
