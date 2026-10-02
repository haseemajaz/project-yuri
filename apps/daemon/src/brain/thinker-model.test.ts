import { describe, it, expect } from 'vitest';
import type { YuriConfig } from '@yuri/shared-types';
import { resolveThinkerModel, resolveThinkerModels, extractProviderModels, runnableModels } from './thinker-model';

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

describe('resolveThinkerModels (candidate chain)', () => {
  it('expands a pin + fallbacks into an ordered same-provider chain', () => {
    expect(resolveThinkerModels(cfg({
      primary: 'gemini',
      gemini: { keys: [], models: {} },
      thinker: { providerID: 'omniroute', modelID: 'a/one', fallbacks: ['b/two', 'c/three'] },
    }))).toEqual([
      { providerID: 'omniroute', modelID: 'a/one' },
      { providerID: 'omniroute', modelID: 'b/two' },
      { providerID: 'omniroute', modelID: 'c/three' },
    ]);
  });

  // Regression: an explicit pin used to be SHADOWED when primary=omniroute also had a
  // model set, silently discarding the user's whole fallback chain.
  it('prefers an explicit thinker pin over the primary=omniroute derived model', () => {
    expect(resolveThinkerModels(cfg({
      primary: 'omniroute',
      gemini: { keys: [], models: {} },
      omniroute: { url: 'http://localhost:20128', model: 'gemini-3.1-flash-lite' },
      thinker: { providerID: 'omniroute', modelID: 'pinned/primary', fallbacks: ['pinned/backup'] },
    }))).toEqual([
      { providerID: 'omniroute', modelID: 'pinned/primary' },
      { providerID: 'omniroute', modelID: 'pinned/backup' },
    ]);
  });

  it('uses the primary=omniroute model when there is no explicit pin', () => {
    expect(resolveThinkerModels(cfg({
      primary: 'omniroute',
      gemini: { keys: [], models: {} },
      omniroute: { url: 'http://localhost:20128', model: 'derived/model' },
    }))).toEqual([{ providerID: 'omniroute', modelID: 'derived/model' }]);
  });

  it('ignores malformed fallback entries', () => {
    expect(resolveThinkerModels(cfg({
      primary: 'gemini',
      gemini: { keys: [], models: {} },
      thinker: { providerID: 'omniroute', modelID: 'a/one', fallbacks: ['', '  ', 42, null, 'b/two'] },
    }))).toEqual([
      { providerID: 'omniroute', modelID: 'a/one' },
      { providerID: 'omniroute', modelID: 'b/two' },
    ]);
  });

  it('returns [] when nothing is configured (opencode picks)', () => {
    expect(resolveThinkerModels(cfg({ primary: 'gemini', gemini: { keys: [], models: {} } }))).toEqual([]);
  });
});

describe('runnableModels', () => {
  const providers = {
    data: {
      providers: [
        { id: 'opencode', models: { 'nemotron-3-ultra-free': {}, 'big-pickle': {} } },
        { id: 'google', models: {} },
      ],
    },
  };

  it('drops a pin to a provider opencode does not have', () => {
    const r = runnableModels(
      [{ providerID: 'omniroute', modelID: 'opencode/nemotron-3-ultra-free' }, { providerID: 'opencode', modelID: 'big-pickle' }],
      providers,
    );
    expect(r.keep).toEqual([{ providerID: 'opencode', modelID: 'big-pickle' }]);
    expect(r.dropped).toEqual([{ providerID: 'omniroute', modelID: 'opencode/nemotron-3-ultra-free' }]);
  });

  it('drops a model the provider does not list', () => {
    const r = runnableModels([{ providerID: 'opencode', modelID: 'no-such-model' }], providers);
    expect(r.keep).toEqual([]);
    expect(r.dropped).toHaveLength(1);
  });

  it('trusts a provider that lists no models', () => {
    const r = runnableModels([{ providerID: 'google', modelID: 'anything' }], providers);
    expect(r.keep).toHaveLength(1);
  });

  it('keeps everything when the response is unreadable', () => {
    const models = [{ providerID: 'omniroute', modelID: 'x' }];
    expect(runnableModels(models, null).keep).toEqual(models);
    expect(runnableModels(models, { data: {} }).keep).toEqual(models);
  });
});
