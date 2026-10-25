// apps/daemon/src/brain/claude/always.ts
//
// "Always" answers for Claude brain runs, kept in a Yuri-owned settings file (passed with `--settings`
// on every run; Claude merges its permissions.allow with the user's own). The path is injected: this
// module never touches ~/.claude/settings.json. A rule is only ever as wide as the call that was approved.

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const MAX_COMMAND = 300;
const MCP_RE = /^mcp__[\w-]+__[\w-]+$/;

/** The allow rule for one approved call, or null (→ the answer stays "once"). */
export function claudeAllowRule(toolName: string, input: unknown): string | null {
  if (MCP_RE.test(toolName)) return toolName;
  const obj = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  if (toolName === 'Bash') {
    const cmd = obj.command;
    // Rules treat * ? [ ] { } and `:*` as patterns: only a command with none of them is an exact rule.
    if (typeof cmd !== 'string' || !cmd || cmd !== cmd.trim() || cmd.length > MAX_COMMAND || /[*?[\]{}()`$\r\n]/.test(cmd)) return null;
    return `Bash(${cmd})`;
  }
  if (toolName === 'Edit' || toolName === 'Write') {
    const p = obj.file_path;
    // Absolute, glob-free paths only (gitignore-style patterns would widen the rule).
    if (typeof p !== 'string' || !p.startsWith('/') || /[*?[\]{}()!~\r\n]/.test(p)) return null;
    // `//abs/path` is an absolute filesystem path; a single slash would mean project-relative.
    return `${toolName}(/${p})`;
  }
  return null;
}

/** For RunApprovals.persistAlways: append the rule (deduped) to `file`'s permissions.allow. */
export function persistClaudeAlways(file: string): (toolName: string, input: unknown) => void {
  return (toolName, input) => {
    const rule = claudeAllowRule(toolName, input);
    if (!rule) return;
    let doc: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      doc = parsed as Record<string, unknown>;
    } catch (err) {
      // A missing file starts fresh; a corrupt one is left alone rather than overwritten.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return;
    }
    const perms = doc.permissions && typeof doc.permissions === 'object' && !Array.isArray(doc.permissions)
      ? (doc.permissions as Record<string, unknown>)
      : {};
    const allow = Array.isArray(perms.allow) ? (perms.allow as unknown[]) : [];
    if (allow.includes(rule)) return;
    doc.permissions = { ...perms, allow: [...allow, rule] };
    const dir = dirname(file);
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, file);
    } catch {
      // Never throw into the approval path: the answer simply stays "once".
      try { rmSync(tmp, { force: true }); } catch { /* nothing to clean */ }
    }
  };
}
