import { describe, it, expect } from 'vitest';
import type { YuriConfig } from '@yuri/shared-types';
import { listProviderModels, resolveThinkerModel, resolveThinkerModels, runnableModels } from './thinker-model';

function cfg(ai: any): YuriConfig {
  return { server: { port: 0, host: '' }, voice: { systemPrompt: '' }, engagement: {} as any, ai } as YuriConfig;
}

describe('resolveThinkerModel', () => {
  // Regression: a removed provider in an old config.json must not resurrect itself.
  it('ignores a stale primary/omniroute block left over from a removed gateway', () => {
    expect(resolveThinkerModel(cfg({ primary: 'omniroute', gemini: { keys: [], models: {} }, omniroute: { url: 'http://localhost:20128', model: 'groq/x' } }))).toBeUndefined();
  });

  it('honors an explicit opencode thinker pin', () => {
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
      thinker: { providerID: 'groq', modelID: 'a/one', fallbacks: ['b/two', 'c/three'] },
    }))).toEqual([
      { providerID: 'groq', modelID: 'a/one' },
      { providerID: 'groq', modelID: 'b/two' },
      { providerID: 'groq', modelID: 'c/three' },
    ]);
  });

  it('ignores malformed fallback entries', () => {
    expect(resolveThinkerModels(cfg({
      primary: 'gemini',
      gemini: { keys: [], models: {} },
      thinker: { providerID: 'groq', modelID: 'a/one', fallbacks: ['', '  ', 42, null, 'b/two'] },
    }))).toEqual([
      { providerID: 'groq', modelID: 'a/one' },
      { providerID: 'groq', modelID: 'b/two' },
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
      [{ providerID: 'gone', modelID: 'opencode/nemotron-3-ultra-free' }, { providerID: 'opencode', modelID: 'big-pickle' }],
      providers,
    );
    expect(r.keep).toEqual([{ providerID: 'opencode', modelID: 'big-pickle' }]);
    expect(r.dropped).toEqual([{ providerID: 'gone', modelID: 'opencode/nemotron-3-ultra-free' }]);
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
    const models = [{ providerID: 'gone', modelID: 'x' }];
    expect(runnableModels(models, null).keep).toEqual(models);
    expect(runnableModels(models, { data: {} }).keep).toEqual(models);
  });
});

describe('listProviderModels', () => {
  it('lists providers and their models from opencode config.providers(), sorted, with names', () => {
    const res = { data: { providers: [
      { id: 'opencode', name: 'OpenCode Zen', models: { 'nemotron-3.5-lightning-free': { name: 'Nemotron Lightning' }, 'a-model': {} } },
      { id: 'anthropic', name: 'Anthropic', models: { 'claude-sonnet-5-5': { name: 'Claude Sonnet 5.5' } } },
    ] } };
    expect(listProviderModels(res)).toEqual([
      { id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }] },
      { id: 'opencode', name: 'OpenCode Zen', models: [{ id: 'a-model', name: 'a-model' }, { id: 'nemotron-3.5-lightning-free', name: 'Nemotron Lightning' }] },
    ]);
  });

  it('accepts the unwrapped shape and drops providers with no models or no id', () => {
    expect(listProviderModels({ providers: [{ id: 'x', models: {} }, { name: 'no id', models: { m: {} } }, { id: 'y', models: { m: {} } }] }))
      .toEqual([{ id: 'y', name: 'y', models: [{ id: 'm', name: 'm' }] }]);
    expect(listProviderModels(null)).toEqual([]);
  });
});
