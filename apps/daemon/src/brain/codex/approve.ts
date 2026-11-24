// apps/daemon/src/brain/codex/approve.ts
//
// Codex approval handling. Codex doesn't have a hook system like agy,
// so we handle approvals through the `--approve-for-me` flag for routine-allow
// and explicit cards for other profiles.

export const CODEX_SHELL_TOOLS = ['shell', 'bash', 'command', 'run_command'];
export const CODEX_SUBAGENT_TOOLS = ['agent', 'task', 'subagent'];

/** Checks if the user's Codex config has approval hooks installed (not applicable, always false). */
export function codexApprovalsInstalled(): boolean {
  // Codex doesn't have a hook system like agy
  return false;
}