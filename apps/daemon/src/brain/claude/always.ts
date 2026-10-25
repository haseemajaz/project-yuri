// apps/daemon/src/brain/claude/always.ts
//
// "Always" answers for Claude brain runs, kept in a Yuri-owned settings file (passed with `--settings`
// on every run; Claude merges its permissions.allow with the user's own). The path is injected: this
// module never touches ~/.claude/settings.json. A rule is only ever as wide as the call that was approved:
// an MCP tool has no exact form (a rule names the whole tool, every future call), so its "Always" stays once.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const MAX_COMMAND = 300;

/** The allow rule for one approved call, or null (→ the answer stays "once"). */
export function claudeAllowRule(toolName: string, input: unknown): string | null {
  const obj = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  if (toolName === 'Bash') {
    const cmd = obj.command;
    // Rules treat * ? [ ] { } and `:*` as patterns: only a command with none of them is an exact rule.
    if (typeof cmd !== 'string' || !cmd || cmd !== cmd.trim() || cmd.length > MAX_COMMAND || /[*?[\]{}()`$\r\n]/.test(cmd)) return null;
    return `Bash(${cmd})`;
  }
  if (toolName === 'Edit' || toolName === 'Write') {
    const p = obj.file_path;
    // Absolute, glob-free paths only (gitignore-style patterns would widen the rule): no escapes,
    // no trailing whitespace, and no trailing `/` (a directory pattern would cover everything in it).
    if (typeof p !== 'string' || !p.startsWith('/') || p !== p.trimEnd() || p.endsWith('/') || /[*?[\]{}()!~\\\r\n]/.test(p)) return null;
    // `//abs/path` is an absolute filesystem path; a single slash would mean project-relative.
    return `${toolName}(/${p})`;
  }
  return null;
}

/**
 * What persisting one "Always" did. Only `saved` and `exists` mean the rule is in force; the caller
 * answers anything else as "once".
 */
export type PersistOutcome = 'saved' | 'exists' | 'not_exact' | 'failed';

/** For RunApprovals.persistAlways: append the rule (deduped) to `file`'s permissions.allow. Never throws. */
export function persistClaudeAlways(file: string): (toolName: string, input: unknown) => PersistOutcome {
  return (toolName, input) => {
    const rule = claudeAllowRule(toolName, input);
    if (!rule) return 'not_exact';
    let doc: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'failed';
      doc = parsed as Record<string, unknown>;
    } catch (err) {
      // A missing file starts fresh; a corrupt one is left alone rather than overwritten.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return 'failed';
    }
    const perms = doc.permissions && typeof doc.permissions === 'object' && !Array.isArray(doc.permissions)
      ? (doc.permissions as Record<string, unknown>)
      : {};
    const allow = Array.isArray(perms.allow) ? (perms.allow as unknown[]) : [];
    if (allow.includes(rule)) return 'exists';
    doc.permissions = { ...perms, allow: [...allow, rule] };
    const dir = dirname(file);
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, file);
      return 'saved';
    } catch {
      // Never throw into the approval path: the answer simply stays "once".
      try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
      return 'failed';
    }
  };
}

/**
 * `--settings <file>` must name a file that exists (Claude Code 2.1.310 exits 1 with "Settings file not
 * found" before any output), so an empty one is created (dir 0700, file 0600) before a run. Throws when
 * it cannot be: the run cannot start without it.
 */
export function ensureClaudeSettings(file: string): void {
  if (existsSync(file)) return;
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  try {
    writeFileSync(file, '{}\n', { mode: 0o600, flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; // another run made it first
  }
  chmodSync(file, 0o600);
}
