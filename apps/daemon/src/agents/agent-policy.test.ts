import { describe, expect, it } from 'vitest';
import { resolveAgents, enabledAgentIds } from '@yuri/shared-types';
import { agentsPromptBlock, applyAgentsUpdate, checkDispatch, dispatchToolText, resolveContinuation } from './agent-policy';

describe('resolveAgents', () => {
  it('fills every known agent from defaults when nothing is configured', () => {
    const r = resolveAgents(undefined);
    expect(r.opencode).toEqual({ enabled: true });
    expect(r.claude).toEqual({ enabled: true, model: 'sonnet' });
  });

  it('overlays config, ignoring bad values and a blank model', () => {
    const r = resolveAgents({ claude: { enabled: false, model: '  ' }, opencode: { enabled: 'yes' as any } });
    expect(r.claude).toEqual({ enabled: false, model: 'sonnet' });
    expect(r.opencode.enabled).toBe(true);
  });

  it('only gives a model to agents that take one', () => {
    expect(resolveAgents({ opencode: { enabled: true, model: 'x' } }).opencode).toEqual({ enabled: true });
  });

  it('lists enabled agents in registry order', () => {
    expect(enabledAgentIds({ opencode: { enabled: false } })).toEqual(['claude', 'antigravity', 'codex']);
  });
});

describe('checkDispatch', () => {
  it('knows the Antigravity CLI agent, with no model pinned by default', () => {
    expect(checkDispatch('antigravity', undefined)).toEqual({ ok: true, agent: 'antigravity' });
    expect(checkDispatch('antigravity', { antigravity: { enabled: true, model: 'some-model' } })).toEqual({ ok: true, agent: 'antigravity', model: 'some-model' });
  });

  it('no longer knows gemini as an agent', () => {
    expect(checkDispatch('gemini', undefined).ok).toBe(false);
  });

  it('allows an enabled agent and hands claude its model', () => {
    expect(checkDispatch('claude', { claude: { enabled: true, model: 'opus' } })).toEqual({ ok: true, agent: 'claude', model: 'opus' });
    expect(checkDispatch(' OpenCode ', undefined)).toEqual({ ok: true, agent: 'opencode' });
  });

  it('refuses a disabled agent and names the ones she can use', () => {
    const r = checkDispatch('claude', { claude: { enabled: false } });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('turned off');
      expect(r.error).toContain('Enabled agents: opencode');
    }
  });

  it('refuses an unknown agent', () => {
    const r = checkDispatch('gpt', undefined);
    expect(r.ok).toBe(false);
  });
});

describe('dispatchToolText / agentsPromptBlock', () => {
  it('only offers enabled agents', () => {
    const t = dispatchToolText({ claude: { enabled: false } });
    expect(t.agentParam).toContain('"opencode"');
    expect(t.agentParam).not.toContain('"claude"');
    expect(agentsPromptBlock({ claude: { enabled: false } })).toContain('claude (Claude Code): DISABLED');
  });

  it('tells her not to call the tool when every agent is off', () => {
    const off = { claude: { enabled: false }, opencode: { enabled: false }, antigravity: { enabled: false }, codex: { enabled: false } };
    expect(dispatchToolText(off).description).toContain('Do not call this tool');
    expect(agentsPromptBlock(off)).toContain('No background agent is available');
  });
});

describe('applyAgentsUpdate', () => {
  it('toggles an agent and sets a model', () => {
    const { agents, rejected } = applyAgentsUpdate(undefined, { claude: { enabled: false, model: 'claude-opus-5-5' } });
    expect(agents.claude).toEqual({ enabled: false, model: 'claude-opus-5-5' });
    expect(agents.opencode).toEqual({ enabled: true });
    expect(rejected).toEqual([]);
  });

  it('rejects a model that would be read as a flag, keeping the old one', () => {
    const { agents, rejected } = applyAgentsUpdate({ claude: { enabled: true, model: 'opus' } }, { claude: { model: '--dangerously-skip-permissions' } });
    expect(agents.claude?.model).toBe('opus');
    expect(rejected).toHaveLength(1);
    expect(applyAgentsUpdate(undefined, { claude: { model: 'a b' } }).rejected).toHaveLength(1);
  });

  it('clears to the default model on an empty value, and ignores unknown agents', () => {
    const { agents } = applyAgentsUpdate({ claude: { enabled: true, model: 'opus' } }, { claude: { model: '' }, gpt: { enabled: true } });
    expect(agents.claude?.model).toBe('sonnet');
    expect('gpt' in agents).toBe(false);
  });
});

describe('resolveContinuation', () => {
  const past = { id: 'job_1', agent: 'opencode', sessionId: 'ses_1', directory: '/repo' };
  it('resumes in the same session and directory, defaulting to the job\'s agent', () => {
    expect(resolveContinuation('job_1', past, undefined, undefined)).toEqual({ ok: true, agent: 'opencode', sessionId: 'ses_1', cwd: '/repo' });
    expect(resolveContinuation(' job_1 ', past, 'OpenCode', undefined).ok).toBe(true);
  });
  it('refuses a missing job, a job without a session, or the wrong agent', () => {
    expect(resolveContinuation('job_x', undefined, undefined, undefined).ok).toBe(false);
    expect(resolveContinuation('job_1', { ...past, sessionId: undefined }, undefined, undefined).ok).toBe(false);
    const wrong = resolveContinuation('job_1', past, 'claude', undefined);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error).toContain('only be continued by opencode');
    expect(resolveContinuation('', past, undefined, undefined).ok).toBe(false);
  });
  it("her own job that ran on a CLI brain continues as her own job, by the brain's id, its worker alias or opencode", () => {
    const onClaude = { id: 'job_c', agent: 'opencode', brain: 'claude', sessionId: 'c-1', directory: '/repo' };
    for (const asked of [undefined, 'claude', 'Claude', 'opencode']) {
      expect(resolveContinuation('job_c', onClaude, asked, undefined), String(asked)).toEqual({ ok: true, agent: 'opencode', sessionId: 'c-1', cwd: '/repo' });
    }
    const onAgy = { id: 'job_a', agent: 'opencode', brain: 'agy', sessionId: 'a-1', directory: '/repo' };
    for (const asked of [undefined, 'agy', 'antigravity', 'opencode']) {
      expect(resolveContinuation('job_a', onAgy, asked, undefined), String(asked)).toMatchObject({ ok: true, agent: 'opencode' });
    }
    const wrong = resolveContinuation('job_c', onClaude, 'antigravity', undefined);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error).toBe('Job job_c ran on her Claude Code brain; it can only be continued there, not by antigravity.');
    const wrongAgy = resolveContinuation('job_a', onAgy, 'claude', undefined);
    if (!wrongAgy.ok) expect(wrongAgy.error).toContain('her Antigravity brain');
    expect(wrongAgy.ok).toBe(false);
  });
  it('respects a disabled agent', () => {
    const r = resolveContinuation('job_1', past, undefined, { opencode: { enabled: false } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('turned off');
  });
});
