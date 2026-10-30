import { describe, expect, it } from 'vitest';
import type { Specialist } from '@yuri/shared-types';
import type { AgentFacts } from './validate';
import { checkAgainstAgent, levelSupport, runRefusal } from './validate';

const good = { name: 'Code reviewer', goodAt: 'Reviews a diff', instructions: 'Review it.', agent: 'claude' as const, model: 'sonnet', effort: 'high' as const, permission: 'ask' as const, folders: ['/projects/app'], connectors: [], skills: [] };
const claudeFacts: AgentFacts = { agent: 'claude', state: 'ready', capabilities: { toolFreeRuns: true, approvals: 'cards', yuriTools: true, chooseSessionId: true, reportsCost: true, persistsAlways: true, enforcedReadonly: true, auditedEdits: true }, models: [{ id: 'sonnet', efforts: ['default', 'high'] }] };
const agyFacts: AgentFacts = { ...claudeFacts, agent: 'agy', capabilities: { ...claudeFacts.capabilities, enforcedReadonly: false, auditedEdits: false }, models: [{ id: 'gemini', efforts: [] }] };
const dirs = ['/projects'];
const specialist: Specialist = { ...good, id: 'sp_1', initials: 'CR', color: 'teal', enabled: true, source: null, createdAt: 1, updatedAt: 1, changedBy: 'user' };

describe('checkAgainstAgent', () => {
  it('refuses readonly on an agent without enforcedReadonly', () => { expect(checkAgainstAgent({ ...good, agent: 'agy', model: 'gemini', permission: 'readonly' }, agyFacts, dirs, []).permission).toMatch(/read-only/); });
  it('refuses a model the agent does not offer', () => { expect(checkAgainstAgent({ ...good, model: 'missing' }, claudeFacts, dirs, []).model).toMatch(/not offered/); });
  it('refuses an effort the model does not offer', () => { expect(checkAgainstAgent({ ...good, effort: 'max' }, claudeFacts, dirs, []).effort).toMatch(/not offered/); });
  it('accepts Default on a model that lists only variants (opencode)', () => {
    const opencodeFacts: AgentFacts = { ...claudeFacts, agent: 'opencode', models: [{ id: 'antigravity/claude-sonnet-4-6-thinking', efforts: ['low', 'high'] }] };
    expect(checkAgainstAgent({ ...good, agent: 'opencode', model: 'antigravity/claude-sonnet-4-6-thinking', effort: 'default' }, opencodeFacts, dirs, [])).not.toHaveProperty('effort');
  });
  it('ignores effort for agy', () => { expect(checkAgainstAgent({ ...good, agent: 'agy', model: 'gemini', effort: 'max' }, agyFacts, dirs, [])).not.toHaveProperty('effort'); });
  it('requires audited edits and approvals for edits', () => { expect(levelSupport(agyFacts).edits).toMatchObject({ ok: false }); });
  it('requires approvals for ask', () => { expect(levelSupport({ ...agyFacts, capabilities: { ...agyFacts.capabilities, approvals: 'none' } }).ask.ok).toBe(false); });
  it('refuses a folder outside projectDirs', () => { expect(checkAgainstAgent({ ...good, folders: ['/outside'] }, claudeFacts, dirs, []).folders).toBeTruthy(); });
  it('refuses a connector that is not connected', () => { expect(checkAgainstAgent({ ...good, connectors: ['mail'] }, claudeFacts, dirs, []).connectors).toBeTruthy(); });
});

describe('runRefusal', () => {
  it('names the agent when failed', () => { expect(runRefusal(specialist, { ...claudeFacts, state: 'failed', detail: "isn't signed in" })).toBe("The Code reviewer runs on Claude Code, which isn't signed in"); });
  it('names a missing agent', () => { expect(runRefusal(specialist, undefined)).toMatch(/Claude Code/); });
  it('refuses an unsupported permission level', () => { expect(runRefusal({ ...specialist, permission: 'readonly' }, agyFacts)).toMatch(/read-only/); });
});
