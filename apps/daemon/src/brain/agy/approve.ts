// apps/daemon/src/brain/agy/approve.ts
//
// An agy brain run's shell commands reach the user's on-screen card through the EXISTING
// `yuri-approvals` PreToolUse hook (agy/approval-hook.ts): the run is spawned with
// YURI_AGY_JOB=brain_<runId>, the bridge POSTs the hook body to /agy/approve, and that handler hands
// `brain_` ids to the function built here. The run id is BrainRun.id (never its bearer); a forged,
// unknown or ended id is denied. The card is asked through the agy lane's RunApprovals, whose
// shellTools include run_command, so a routine grant never auto-approves it.
//
// Timing: the card answers within APPROVAL_TIMEOUT_MS (2 min) of the ask, the bridge's curl gives
// up at 145 s and agy's hook at AGY_HOOK_TIMEOUT_S (150 s), so the user's answer always lands first.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { AGY_HOOK_NAME } from '../../agy/approval-hook';
import type { RunApprovals } from '../run-approvals';
import type { BrainRuns } from '../runs';

/** agy tools that run or feed a shell command (or code with the agent's env): always asked on screen (R28). */
export const AGY_SHELL_TOOLS: readonly string[] = ['run_command', 'send_command_input', 'notebook_execution'];
/** agy tools that start or steer a sub-agent (which runs with its own permissions): always asked. */
export const AGY_SUBAGENT_TOOLS: readonly string[] = ['invoke_subagent', 'define_subagent', 'manage_subagents', 'browser_subagent'];

const BRAIN_PREFIX = 'brain_';
const ENDED = 'This Yuri run has ended.';
const MALFORMED = "Yuri couldn't read that request.";

export type AgyBrainDecision = { decision: 'auto_approve' | 'deny'; reason?: string };
export type AgyBrainApprove = (jobId: string, hookInput: unknown, signal?: AbortSignal) => Promise<AgyBrainDecision>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function isBrainJob(jobId: string): boolean {
  return typeof jobId === 'string' && jobId.startsWith(BRAIN_PREFIX);
}

/**
 * What the card shows for a hook body, or null when it cannot be read. For run_command it is the
 * command line, plus "(in <Cwd>)" when the command's own folder is not the run's (RA2): agy's
 * decision carries no input, so the text shown never changes what runs; it only has to be all of it.
 */
function cardInput(hookInput: unknown, runCwd: string): { toolName: string; input: Record<string, unknown> } | null {
  const call = isObj(hookInput) && isObj(hookInput.toolCall) ? hookInput.toolCall : null;
  if (!call || typeof call.name !== 'string' || !call.name) return null;
  const args = call.args === undefined ? {} : call.args;
  if (!isObj(args)) return null;
  if (call.name !== 'run_command') return { toolName: call.name, input: args };

  const command = args.CommandLine;
  if (typeof command !== 'string' || !command.trim()) return null;
  // A Cwd we cannot show is a request we cannot ask about honestly.
  if (args.Cwd !== undefined && (typeof args.Cwd !== 'string' || !args.Cwd)) return null;
  const where = typeof args.Cwd === 'string' ? path.resolve(runCwd, args.Cwd) : null;
  const shown = where && where !== path.resolve(runCwd) ? `${command} (in ${where})` : command;
  return { toolName: 'run_command', input: { command: shown } };
}

export function agyBrainApprove(d: {
  runs: Pick<BrainRuns, 'byId' | 'bindSession'>;
  approvals: Pick<RunApprovals, 'ask'>;
}): AgyBrainApprove {
  return async (jobId, hookInput, signal) => {
    const run = isBrainJob(jobId) ? d.runs.byId(jobId.slice(BRAIN_PREFIX.length)) : undefined;
    if (!run || run.agent !== 'agy' || run.state !== 'running' || !run.token) return { decision: 'deny', reason: ENDED };
    const card = cardInput(hookInput, run.cwd);
    if (!card) return { decision: 'deny', reason: MALFORMED };
    // The body names agy's conversation, so the card need not wait for the stream to report it.
    const conv = isObj(hookInput) ? hookInput.conversationId : undefined;
    if (!run.sessionId && typeof conv === 'string' && conv) d.runs.bindSession(run.token, conv);

    const answer = await d.approvals.ask(run, card.toolName, card.input, signal ?? new AbortController().signal);
    return answer.allow ? { decision: 'auto_approve' } : { decision: 'deny', reason: answer.message ?? 'Denied from Yuri.' };
  };
}

/**
 * Whether the user's `yuri-approvals` hook is in agy's hooks file, enabled and matching run_command.
 * Read only: Yuri never writes this file from the brain. Never throws: any error is "not installed".
 */
export function agyApprovalsInstalled(hooksFile: string): boolean {
  try {
    const file: unknown = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
    const entry = isObj(file) ? file[AGY_HOOK_NAME] : undefined;
    if (!isObj(entry) || entry.enabled !== true || !Array.isArray(entry.PreToolUse)) return false;
    return entry.PreToolUse.some((g) => isObj(g) && g.matcher === 'run_command' && Array.isArray(g.hooks)
      && g.hooks.some((h) => isObj(h) && h.type === 'command' && typeof h.command === 'string' && h.command !== ''));
  } catch {
    return false;
  }
}
