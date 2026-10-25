// apps/daemon/src/connectors/claude-approval.ts
//
// Yuri's own Claude Code jobs ask through `approval_prompt` (their --permission-prompt-tool, see
// endpoint.ts): what the card shows, and what the user's answer becomes for Claude Code. Pure;
// server.ts asks the card through the connector broker, as it does for agy.

import type { ApprovalNeed } from '../approvals';
import type { PermissionReply } from '../brain/permissions';
import type { ClaudeApproveResult } from './endpoint';

/** Longer than this and the card would have to cut it: such a request is refused, never shown cut. */
const MAX_TARGET = 2000;
export const TOO_LONG = 'That request is too long to show for approval.';
const FILE_ACTIONS: Record<string, string> = {
  Write: 'wants to write a file',
  Edit: 'wants to edit a file',
  MultiEdit: 'wants to edit a file',
  NotebookEdit: 'wants to edit a notebook',
};

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * What the card shows. The user allows exactly what they see: an allow sends the full input back as
 * `updatedInput`, so a target too long to show in full is refused instead of shown cut. Once-only:
 * "Always" counts as yes for this one prompt and is never remembered.
 */
export function claudeApprovalNeed(
  toolName: string, input: Record<string, unknown>,
): { ok: true; need: ApprovalNeed } | { ok: false; message: string } {
  return toolApprovalNeed(toolName, input, ['Bash']);
}

/**
 * The same card for any agent's tool request (CLI brains too, brain/run-approvals.ts): `shellTools`
 * names the agent's shell tools (Claude's `Bash`, agy's `run_command`, whose command is `CommandLine`).
 */
export function toolApprovalNeed(
  toolName: string, input: Record<string, unknown>, shellTools: readonly string[],
): { ok: true; need: ApprovalNeed } | { ok: false; message: string } {
  const command = shellTools.includes(toolName) ? str(input.command) || str(input.CommandLine) : '';
  const file = FILE_ACTIONS[toolName] ? str(input.file_path) || str(input.notebook_path) : '';
  const need: ApprovalNeed = command
    ? { kind: 'agent_shell', action: 'wants to run a command', target: command, once: true }
    : file
      ? { kind: 'agent_write', action: FILE_ACTIONS[toolName], target: file, once: true }
      // Anything else (WebFetch, the user's MCP tools): the whole input, so the URL / recipient / body shows.
      : { kind: 'agent_tool', action: `wants to use ${toolName}`, target: JSON.stringify(input) ?? '{}', once: true };
  return need.target.length > MAX_TARGET ? { ok: false, message: TOO_LONG } : { ok: true, need };
}

/** The broker cannot say why it rejected, so a reject at the full wait is reported as a timeout. */
export function claudeApprovalOutcome(reply: PermissionReply | 'no_window', timedOut: boolean): ClaudeApproveResult {
  if (reply === 'once' || reply === 'always') return { allow: true };
  if (reply === 'no_window') return { allow: false, message: 'No Yuri window was open to ask.' };
  return { allow: false, message: timedOut ? 'No answer on screen in time.' : 'The user declined.' };
}

/** The card's job and folder, in the shape opencode / agy cards carry (`job` {id, agent, task}). */
export function withClaudeJob<T extends { directory: string }>(
  req: T,
  job: { id: string; task: string; cwd?: string } | undefined,
): T & { job?: { id: string; agent: string; task: string } } {
  if (!job) return req;
  return { ...req, directory: job.cwd ?? req.directory, job: { id: job.id, agent: 'claude', task: job.task } };
}

/**
 * The X-Yuri-Job hint names a card only when it is a RUNNING Claude Code worker job; anything else is
 * ignored — her own Claude-brain jobs too (they run by their own bearer, never the shared one's hint).
 */
export function claudeJobForHint<J extends { id: string; agent: string; status: string; viaBrain?: boolean }>(hint: string | undefined, jobs: J[]): J | undefined {
  if (!hint) return undefined;
  return jobs.find((j) => j.id === hint && j.agent === 'claude' && j.status === 'running' && !j.viaBrain);
}
