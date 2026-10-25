import { describe, it, expect } from 'vitest';
import { DEFAULT_CONFIG, type YuriConfig } from '@yuri/shared-types';
import { BRAIN_DEFAULTS, parseBrainSetting, resolveBrainChoices } from './brain-choice';

const cfg = (ai: Partial<YuriConfig['ai']> = {}): YuriConfig => structuredClone({ ...DEFAULT_CONFIG, ai: { ...DEFAULT_CONFIG.ai, ...ai } });

describe('resolveBrainChoices', () => {
  it('no ai.brain → opencode from ai.thinker, smartTiers false', () => {
    const r = resolveBrainChoices(cfg({ thinker: { providerID: 'openai', modelID: 'gpt-5' } }));
    expect(r).toEqual({ choices: [{ agent: 'opencode', tiers: { deep: { model: 'openai/gpt-5' } } }], smartTiers: false });
  });
  it('no ai.brain and no thinker → deep absent', () => {
    expect(resolveBrainChoices(cfg()).choices).toEqual([{ agent: 'opencode', tiers: {} }]);
  });
  it('claude with no models → defaults', () => {
    const { choices } = resolveBrainChoices(cfg({ brain: { primary: { agent: 'claude' } } }));
    expect(choices[0].tiers).toEqual(BRAIN_DEFAULTS.claude);
    expect(BRAIN_DEFAULTS.claude).toEqual({
      fast: { model: 'haiku', effort: 'low' }, deep: { model: 'sonnet' }, max: { model: 'opus', effort: 'high' },
    });
  });
  it('agy defaults carry no effort fields', () => {
    const { choices } = resolveBrainChoices(cfg({ brain: { primary: { agent: 'agy' } } }));
    expect(choices[0].tiers).toEqual({
      fast: { model: 'gemini-3.8-flash-low' }, deep: { model: 'gemini-3.8-flash-high' }, max: { model: 'claude-opus-4-6-thinking' },
    });
    for (const t of Object.values(BRAIN_DEFAULTS.agy)) expect(t).not.toHaveProperty('effort');
  });
  it('flat claude fields become tiers', () => {
    const { choices } = resolveBrainChoices(cfg({ brain: { primary: { agent: 'claude', model: 'opus', fastModel: 'haiku' } } }));
    expect(choices[0].tiers.deep).toEqual({ model: 'opus' });
    expect(choices[0].tiers.fast).toEqual({ model: 'haiku' });
    expect(choices[0].tiers.max).toEqual(BRAIN_DEFAULTS.claude.max);
  });
  it('tiers form wins over flat, keeps effort', () => {
    const { choices } = resolveBrainChoices(cfg({ brain: { primary: { agent: 'claude', model: 'opus', tiers: { deep: { model: 'sonnet', effort: 'high' } } } } }));
    expect(choices[0].tiers.deep).toEqual({ model: 'sonnet', effort: 'high' });
  });
  it('flat opencode fields', () => {
    const { choices } = resolveBrainChoices(cfg({ brain: { primary: {
      agent: 'opencode', providerID: 'a', modelID: 'b', fast: { providerID: 'c', modelID: 'd' }, max: { providerID: 'e', modelID: 'f' },
    } } }));
    expect(choices[0].tiers).toEqual({ fast: { model: 'c/d' }, deep: { model: 'a/b' }, max: { model: 'e/f' } });
  });
  it('opencode with no model falls back to the thinker pin', () => {
    const { choices } = resolveBrainChoices(cfg({ thinker: { providerID: 'x', modelID: 'y' }, brain: { primary: { agent: 'opencode' } } }));
    expect(choices[0].tiers).toEqual({ deep: { model: 'x/y' } });
  });
  it('drops unknown agents, caps at 4, smartTiers defaults true', () => {
    const r = resolveBrainChoices(cfg({ brain: { primary: { agent: 'claude' }, fallbacks: [
      { agent: 'gemini' }, { agent: 'agy' }, { agent: 'opencode' }, { agent: 'claude' }, { agent: 'agy' },
    ] } }));
    expect(r.choices.map((c) => c.agent)).toEqual(['claude', 'agy', 'opencode']);
    expect(r.smartTiers).toBe(true);
    expect(resolveBrainChoices(cfg({ brain: { primary: { agent: 'claude' }, smartTiers: false } })).smartTiers).toBe(false);
  });
});

describe('max: null (no max tier)', () => {
  it('is kept instead of refilled from the defaults, for every agent', () => {
    for (const agent of ['claude', 'agy', 'opencode']) {
      const { choices } = resolveBrainChoices(cfg({ brain: { primary: { agent, tiers: { max: null } } } }));
      expect(choices[0].tiers.max).toBeUndefined();
    }
    const { choices } = resolveBrainChoices(cfg({ brain: { primary: { agent: 'claude', tiers: { max: null } } } }));
    expect(choices[0].tiers.fast).toEqual(BRAIN_DEFAULTS.claude.fast);
  });
  it('is accepted by the validator and round-trips', () => {
    const v = { primary: { agent: 'claude', tiers: { deep: { model: 'sonnet' }, max: null } } };
    expect(parseBrainSetting(v)).toEqual({ ok: true, brain: v });
  });
});

describe('parseBrainSetting', () => {
  it('null clears', () => expect(parseBrainSetting(null)).toEqual({ ok: true, brain: null }));
  it('accepts a valid choice', () => {
    const v = { primary: { agent: 'claude', tiers: { fast: { model: 'haiku', effort: 'low' } } }, fallbacks: [{ agent: 'agy' }], smartTiers: true };
    expect(parseBrainSetting(v)).toEqual({ ok: true, brain: v });
  });
  it('rejects an unknown agent', () => expect(parseBrainSetting({ primary: { agent: 'gemini' } }).ok).toBe(false));
  it('rejects a bad effort', () => {
    expect(parseBrainSetting({ primary: { agent: 'claude', tiers: { deep: { model: 'sonnet', effort: 'turbo' } } } }).ok).toBe(false);
  });
  it('rejects flag-like models, too many fallbacks, non-object', () => {
    expect(parseBrainSetting({ primary: { agent: 'claude', model: '--evil' } }).ok).toBe(false);
    expect(parseBrainSetting({ primary: { agent: 'claude' }, fallbacks: Array(4).fill({ agent: 'agy' }) }).ok).toBe(false);
    expect(parseBrainSetting('x').ok).toBe(false);
  });
});
