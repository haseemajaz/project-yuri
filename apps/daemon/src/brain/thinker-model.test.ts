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

function cfg(ai: any): YuriConfig {
  return { server: { port: 0, host: '' }, voice: { systemPrompt: '' }, engagement: {} as any, ai } as YuriConfig;
}

describe('resolveThinkerModel', () => {
  it('routes the thinker to OmniRoute when primary=omniroute with a gateway URL + model', () => {
    expect(resolveThinkerModel(cfg({ primary: 'omniroute', gemini: { keys: [], models: {} }, omniroute: { url: 'http://localhost:20128', model: 'groq/llama-3.3-70b-versatile' } })))
      .toEqual({ providerID: 'omniroute', modelID: 'groq/llama-3.3-70b-versatile' });
  });

  it('does NOT route to OmniRoute when no gateway URL is configured', () => {
    expect(resolveThinkerModel(cfg({ primary: 'omniroute', gemini: { keys: [], models: {} }, omniroute: { model: 'groq/x' } }))).toBeUndefined();
  });

  it('honors an explicit opencode thinker pin under the gemini provider', () => {
    expect(resolveThinkerModel(cfg({ primary: 'gemini', gemini: { keys: [], models: {} }, thinker: { providerID: 'google', modelID: 'gemini-2.5-pro' } })))
      .toEqual({ providerID: 'google', modelID: 'gemini-2.5-pro' });
  });

  it('falls back to the opencode default (undefined) for gemini with no pin', () => {
    expect(resolveThinkerModel(cfg({ primary: 'gemini', gemini: { keys: [], models: {} } }))).toBeUndefined();
  });
});
