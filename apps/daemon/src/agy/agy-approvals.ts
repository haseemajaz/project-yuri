// Decisions for Antigravity's PreToolUse hook (see approval-hook.ts). Pure + one small stateful set;
// the on-screen card itself is asked by server.ts through the injected `ask`.

export type AgyReply = 'once' | 'always' | 'reject' | 'timeout' | 'unavailable' | 'no_window';
export type AgyDecision = { decision: 'auto_approve' } | { decision: 'deny'; reason: string };

/** What the hook prints. `{decision:'allow'}` would NOT approve in agy, so only these two exist. */
export function decisionFor(reply: AgyReply): AgyDecision {
  switch (reply) {
    case 'once':
    case 'always':
      return { decision: 'auto_approve' };
    case 'timeout':
      return { decision: 'deny', reason: "Yuri didn't get an answer in time." };
    case 'unavailable':
      return { decision: 'deny', reason: "Yuri isn't running." };
    case 'no_window':
      return { decision: 'deny', reason: 'No Yuri window was open to ask.' };
    case 'reject':
    default:
      return { decision: 'deny', reason: 'Denied from Yuri.' };
  }
}

/** "Always" for an agy job: the identical command line, for that job only, until it ends. */
export class AgyAlways {
  private readonly byJob = new Map<string, Set<string>>();
  /** Jobs where the user themselves answered a raised card with a no (or let it time out). */
  private readonly answeredDeny = new Set<string>();

  noteUserDeny(job: string): void {
    this.answeredDeny.add(job);
  }

  userDenied(job: string): boolean {
    return this.answeredDeny.has(job);
  }

  allow(job: string, cmd: string): void {
    let s = this.byJob.get(job);
    if (!s) this.byJob.set(job, (s = new Set()));
    s.add(cmd);
  }

  has(job: string, cmd: string): boolean {
    return this.byJob.get(job)?.has(cmd) ?? false;
  }

  endJob(job: string): void {
    this.byJob.delete(job);
    this.answeredDeny.delete(job);
  }
}

export interface AgyApproveDeps {
  always: AgyAlways;
  /** Shows the card and resolves with the user's answer (or timeout / unavailable). */
  ask(job: string, commandLine: string): Promise<AgyReply>;
}

/** `{}` = no decision, so agy's own policy applies. `signal` aborts when the bridge hangs up. */
export type AgyApproveHandler = (job: string, body: unknown, signal?: AbortSignal) => Promise<Record<string, unknown>>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function createAgyApproveHandler(deps: AgyApproveDeps): AgyApproveHandler {
  return async (job, body) => {
    const call = isObj(body) && isObj(body.toolCall) ? body.toolCall : null;
    if (!call || call.name !== 'run_command') return {};
    const args = isObj(call.args) ? call.args : {};
    const cmd = typeof args.CommandLine === 'string' ? args.CommandLine : '';
    if (!cmd) return {};
    if (job && deps.always.has(job, cmd)) return decisionFor('once');
    const reply = await deps.ask(job, cmd);
    if (reply === 'always' && job) deps.always.allow(job, cmd);
    // Only a raised card counts: reject / timeout came from the user's click or an unanswered card.
    if ((reply === 'reject' || reply === 'timeout') && job) deps.always.noteUserDeny(job);
    return decisionFor(reply);
  };
}

/**
 * The permission request the card shows: the broker's request plus the job and folder, in the same
 * shape opencode / Claude approvals carry (`job` {id, agent, task}, `directory`).
 */
export function withAgyJob<T extends { directory: string }>(
  req: T,
  job: { id: string; task: string; cwd?: string } | undefined,
): T & { job?: { id: string; agent: string; task: string } } {
  if (!job) return req;
  return { ...req, directory: job.cwd ?? req.directory, job: { id: job.id, agent: 'antigravity', task: job.task } };
}
