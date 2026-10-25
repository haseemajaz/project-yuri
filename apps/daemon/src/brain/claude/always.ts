// apps/daemon/src/brain/claude/always.ts
//
// "Always" answers for Claude brain runs, kept in a Yuri-owned settings file (passed with `--settings`
// on every run; Claude merges its permissions.allow with the user's own). The path is injected: this
// module never touches ~/.claude/settings.json. A rule is only ever as wide as the call that was approved.

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const MAX_COMMAND = 300;
const MCP_RE = /^mcp__[\w-]+__[\w-]+$/;

/** The allow rule for one approved call, or null (→ the answer stays "once"). */
export function claudeAllowRule(toolName: string, input: unknown): string | null {
  if (MCP_RE.test(toolName)) return toolName;
  const obj = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  if (toolName === 'Bash') {
    const cmd = obj.command;
    if (typeof cmd !== 'string' || !cmd.trim() || cmd.length > MAX_COMMAND || /[\r\n]/.test(cmd)) return null;
    return `Bash(${cmd})`;
  }
  if (toolName === 'Edit' || toolName === 'Write') {
    const p = obj.file_path;
    if (typeof p !== 'string' || !p || /[()\r\n]/.test(p)) return null;
    // `//abs/path` is an absolute filesystem path; a single slash would mean project-relative.
    return `${toolName}(${p.startsWith('/') ? `/${p}` : p})`;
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
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  };
}
