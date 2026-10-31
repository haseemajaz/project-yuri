import { KNOWN_AGENTS, enabledAgentIds, resolveAgents, type AgentsConfig } from '@yuri/shared-types';

/**
 * Which background agents Yuri may dispatch to, as decided in Settings →
 * Background agents. Pure — the daemon passes the current config in — so the
 * three places that must agree (the tool's guard, its description, and her
 * prompt) are all derived from one function of the same input.
 */

export type DispatchCheck =
  | { ok: true; agent: string; model?: string }
  | { ok: false; error: string };

/** Can she run `agent` right now, and with which model? */
export function checkDispatch(agent: unknown, cfg: AgentsConfig | undefined): DispatchCheck {
  const id = typeof agent === 'string' ? agent.trim().toLowerCase() : '';
  const enabled = enabledAgentIds(cfg);
  const known = KNOWN_AGENTS.find((a) => a.id === id);
  const choices = enabled.length ? `Enabled agents: ${enabled.join(', ')}.` : 'No background agents are enabled.';
  if (!known) {
    return { ok: false, error: `Unknown agent "${String(agent)}". ${choices}` };
  }
  if (!enabled.includes(known.id)) {
    return {
      ok: false,
      error: `The ${known.label} agent is turned off in Settings → Background agents. ${choices} ` +
        'Tell the user it is disabled; do not retry with it.',
    };
  }
  const model = resolveAgents(cfg)[known.id].model;
  return { ok: true, agent: known.id, ...(known.takesModel && model ? { model } : {}) };
}

/** The `dispatch_subagent` description and `agent` parameter text for the current settings. */
export function dispatchToolText(cfg: AgentsConfig | undefined): { description: string; agentParam: string } {
  const enabled = enabledAgentIds(cfg);
  if (enabled.length === 0) {
    return {
      description: 'Background agents are ALL turned off in Settings. Do not call this tool — tell the user that background agents are disabled and offer to do the work with `think` or your other tools instead.',
      agentParam: 'No agent is enabled.',
    };
  }
  return {
    description:
      `Dispatch a LARGE, long-running coding/build task to a background sub-agent (${enabled.join(' or ')}) that runs asynchronously while you keep talking. ` +
      'Use ONLY for heavy multi-file builds or jobs that take minutes. For quick reasoning/answers, use the `think` tool instead (it returns immediately).',
    agentParam: `The agent to use — one of: ${enabled.map((id) => `"${id}"`).join(', ')}. Others are turned off by the user.`,
  };
}

/** The block of her system prompt that tells her which agents she has. */
export function agentsPromptBlock(cfg: AgentsConfig | undefined): string {
  const r = resolveAgents(cfg);
  const lines = KNOWN_AGENTS.map((a) => {
    const s = r[a.id];
    if (!s.enabled) return `- ${a.id} (${a.label}): DISABLED by the user — never dispatch to it.`;
    return `- ${a.id} (${a.label}): enabled${s.model ? `, model ${s.model}` : ''}.`;
  });
  const none = enabledAgentIds(cfg).length === 0;
  return [
    '--- BACKGROUND AGENTS (dispatch_subagent) ---',
    ...lines,
    none
      ? 'No background agent is available. If the user asks for one, say they are turned off in Settings → Background agents.'
      : 'Only dispatch to an enabled agent. If the user asks for a disabled one, say it is turned off in Settings and offer an enabled one.',
  ].join('\n');
}

/** A model value is passed to the agent CLI as its own argv element (`--model
 *  <value>`), never through a shell — but one starting with `-` would still be
 *  read as a FLAG, so only model-like values are accepted. */
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@\-\[\]]{0,99}$/;

/**
 * Apply a settings change from the UI to the current settings. Unknown agents
 * and malformed fields are ignored rather than saved; returns the result and
 * any rejected model so the UI can say why it reverted.
 */
export function applyAgentsUpdate(
  current: AgentsConfig | undefined,
  incoming: unknown,
): { agents: AgentsConfig; rejected: string[] } {
  const next = resolveAgents(current) as AgentsConfig;
  const rejected: string[] = [];
  if (!incoming || typeof incoming !== 'object') return { agents: next, rejected };
  for (const a of KNOWN_AGENTS) {
    const patch = (incoming as Record<string, any>)[a.id];
    if (!patch || typeof patch !== 'object') continue;
    const cur = next[a.id]!;
    if (typeof patch.enabled === 'boolean') cur.enabled = patch.enabled;
    if (a.takesModel && typeof patch.model === 'string') {
      const m = patch.model.trim();
      if (m === '') delete cur.model;
      else if (MODEL_RE.test(m)) cur.model = m;
      else rejected.push(`${a.id}: "${m.slice(0, 40)}"`);
    }
  }
  return { agents: resolveAgents(next), rejected };
}

/** A past job as the work log remembers it — just what continuing one needs. */
export interface PastJob {
  id: string;
  /** What continuing it dispatches as: 'opencode' for her own job, whichever brain ran it. */
  agent: string;
  /** Her own job that ran on a CLI brain: that brain (it resumes there, never as a worker process). */
  brain?: 'claude' | 'agy';
  sessionId?: string;
  directory?: string;
  /** The specialist that ran it: continuing it runs under that specialist again, never as a plain job. */
  specialistId?: string;
}

/** What the model may call her CLI brain's job when continuing it: the brain's id, its worker alias, or her own. */
const BRAIN_ALIASES: Record<'claude' | 'agy', { names: string[]; label: string }> = {
  claude: { names: ['claude', 'opencode'], label: 'her Claude Code brain' },
  agy: { names: ['agy', 'antigravity', 'opencode'], label: 'her Antigravity brain' },
};

export type ContinuationCheck =
  | { ok: true; agent: string; sessionId: string; cwd: string }
  | { ok: false; error: string };

/**
 * Can `continueJob` be resumed, and as what? The new job runs in the SAME
 * session (so it keeps the old one's full context) and the same directory (an
 * agent's session is tied to where it ran). A session belongs to one agent, so
 * asking another agent to continue it is refused rather than silently switched.
 */
export function resolveContinuation(
  continueJob: unknown,
  past: PastJob | undefined,
  requestedAgent: unknown,
  cfg: AgentsConfig | undefined,
): ContinuationCheck {
  const id = typeof continueJob === 'string' ? continueJob.trim() : '';
  if (!id) return { ok: false, error: 'continueJob needs the id of a past job (from RECENT AGENT WORK).' };
  if (!past) return { ok: false, error: `No past job ${id} — use an id from RECENT AGENT WORK, or start a new job.` };
  if (!past.sessionId || !past.directory) {
    return { ok: false, error: `Job ${id} has no saved session to continue (it may have failed to start). Start a new job instead.` };
  }
  const asked = typeof requestedAgent === 'string' && requestedAgent.trim() ? requestedAgent.trim().toLowerCase() : past.agent;
  const viaBrain = past.brain ? BRAIN_ALIASES[past.brain] : undefined;
  if (viaBrain && !viaBrain.names.includes(asked)) {
    return { ok: false, error: `Job ${id} ran on ${viaBrain.label}; it can only be continued there, not by ${asked}.` };
  }
  if (!viaBrain && asked !== past.agent) {
    return { ok: false, error: `Job ${id} ran on ${past.agent}; it can only be continued by ${past.agent}, not ${asked}.` };
  }
  const allowed = checkDispatch(past.agent, cfg);
  if (!allowed.ok) return allowed;
  return { ok: true, agent: past.agent, sessionId: past.sessionId, cwd: past.directory };
}
