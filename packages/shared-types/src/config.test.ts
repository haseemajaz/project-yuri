import { describe, expect, it } from 'vitest';
import { enabledAgentIds, migrateAgentsConfig, resolveAgents } from './config';

describe('migrateAgentsConfig', () => {
  it('moves gemini.enabled to antigravity and drops the model and the gemini key', () => {
    expect(migrateAgentsConfig({ gemini: { enabled: false, model: 'x' } })).toEqual({ antigravity: { enabled: false } });
  });

  it('is idempotent', () => {
    const once = migrateAgentsConfig({ gemini: { enabled: false, model: 'x' }, claude: { enabled: true } });
    expect(migrateAgentsConfig(once)).toEqual(once);
  });

  it('keeps an existing antigravity entry and still drops gemini', () => {
    expect(migrateAgentsConfig({ gemini: { enabled: false }, antigravity: { enabled: true } })).toEqual({ antigravity: { enabled: true } });
  });

  it('tolerates junk', () => {
    expect(migrateAgentsConfig(undefined)).toEqual({});
    expect(migrateAgentsConfig('x')).toEqual({});
  });

  it('is applied by resolveAgents', () => {
    expect(resolveAgents({ gemini: { enabled: false } } as never).antigravity).toEqual({ enabled: false });
  });
});

describe('enabledAgentIds', () => {
  it('lists antigravity, not gemini, by default', () => {
    expect(enabledAgentIds(undefined)).toEqual(['opencode', 'claude', 'antigravity', 'codex']);
  });
});
