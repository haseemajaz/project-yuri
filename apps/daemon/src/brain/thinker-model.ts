import type { YuriConfig } from '@yuri/shared-types';
import type { BrainModel } from './opencode-brain';

/**
 * Resolve which opencode provider/model the "thinker" should use, driven by the global
 * provider switch (config.models):
 * - provider=omniroute (with a gateway URL) → opencode's `omniroute` provider + the primary model
 *   (the user's opencode.json exposes OmniRoute models like `groq/llama-3.3-70b-versatile`).
 * - provider=gemini → an explicit opencode pin (config.brain.opencode) if set, else undefined
 *   (let opencode use its own default — we don't guess a Gemini→opencode provider mapping).
 */
export function resolveThinkerModel(config: YuriConfig): BrainModel | undefined {
  const models = config.models;
  if (models?.provider === 'omniroute' && config.usage?.omniRouteUrl) {
    return { providerID: 'omniroute', modelID: models.primaryModel };
  }
  const pin = config.brain?.opencode;
  if (pin?.providerID && pin?.modelID) {
    return { providerID: pin.providerID, modelID: pin.modelID };
  }
  return undefined;
}

/**
 * Extract the model ids a given opencode provider actually has configured, from the
 * `config.providers()` response (handles the SDK's `{data}` envelope). Used to constrain
 * the model-switch dropdown to models the thinker can really use — opencode 500s on
 * models that aren't in its provider config.
 */
export function extractProviderModels(providersResponse: any, providerID: string): string[] {
  const root = providersResponse?.data ?? providersResponse;
  const providers = root?.providers;
  if (!Array.isArray(providers)) return [];
  const p = providers.find((x: any) => x?.id === providerID);
  if (!p || !p.models || typeof p.models !== 'object') return [];
  return Object.keys(p.models);
}
