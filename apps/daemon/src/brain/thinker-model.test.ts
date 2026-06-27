import { describe, it, expect } from 'vitest';
import type { YuriConfig } from '@yuri/shared-types';
import { resolveThinkerModel, extractProviderModels } from './thinker-model';

describe('extractProviderModels', () => {
  const resp = {
    providers: [
      { id: 'omniroute', models: { 'groq/llama-3.3-70b-versatile': {}, 'gemini/gemini-2.5-flash': {} } },
      { id: 'google', models: { 'gemini-2.5-pro': {} } },
    ],
  };
  it('returns the configured model ids for a provider', () => {
    expect(extractProviderModels(resp, 'omniroute')).toEqual(['groq/llama-3.3-70b-versatile', 'gemini/gemini-2.5-flash']);
  });
  it('returns [] for an unknown provider', () => {
    expect(extractProviderModels(resp, 'nope')).toEqual([]);
  });
  it('unwraps an SDK {data:{providers}} envelope', () => {
    expect(extractProviderModels({ data: resp }, 'google')).toEqual(['gemini-2.5-pro']);
  });
  it('is safe on malformed input', () => {
    expect(extractProviderModels(null, 'x')).toEqual([]);
    expect(extractProviderModels({ providers: 'bad' }, 'x')).toEqual([]);
  });
});

const base = {
  provider: { active: 'gemini' },
  voice: { systemPrompt: '' },
  server: { port: 0, host: '' },
} as unknown as YuriConfig;

describe('resolveThinkerModel', () => {
  it('routes the thinker to OmniRoute when provider=omniroute and a gateway URL is set', () => {
    const cfg = {
      ...base,
      models: { provider: 'omniroute', primaryModel: 'groq/llama-3.3-70b-versatile' },
      usage: { omniRouteUrl: 'http://localhost:20128' },
    } as YuriConfig;
    expect(resolveThinkerModel(cfg)).toEqual({ providerID: 'omniroute', modelID: 'groq/llama-3.3-70b-versatile' });
  });

  it('does NOT route to OmniRoute when no gateway URL is configured', () => {
    const cfg = { ...base, models: { provider: 'omniroute', primaryModel: 'groq/x' } } as YuriConfig;
    expect(resolveThinkerModel(cfg)).toBeUndefined();
  });

  it('honors an explicit opencode brain pin under the gemini provider', () => {
    const cfg = {
      ...base,
      models: { provider: 'gemini', primaryModel: 'gemini-2.5-flash' },
      brain: { opencode: { providerID: 'google', modelID: 'gemini-2.5-pro' } },
    } as YuriConfig;
    expect(resolveThinkerModel(cfg)).toEqual({ providerID: 'google', modelID: 'gemini-2.5-pro' });
  });

  it('falls back to the opencode default (undefined) for gemini with no pin', () => {
    const cfg = { ...base, models: { provider: 'gemini', primaryModel: 'gemini-2.5-flash' } } as YuriConfig;
    expect(resolveThinkerModel(cfg)).toBeUndefined();
  });
});
