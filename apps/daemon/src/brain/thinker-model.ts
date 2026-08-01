import type { YuriConfig } from '@yuri/shared-types';
import type { BrainModel } from './opencode-brain';

/**
 * Resolve which opencode provider/model the "thinker" should use. See
 * resolveThinkerModels for the precedence rules; this returns just the primary.
 */
export function resolveThinkerModel(config: YuriConfig): BrainModel | undefined {
  return resolveThinkerModels(config)[0];
}

/**
 * The ordered thinker candidate list — primary first, then fallbacks tried in order
 * when a model errors or hangs (see OpencodeBrain.consultViaSdk).
 *
 * Precedence:
 * 1. `ai.thinker` — an EXPLICIT pin always wins, including its `fallbacks`. It's the
 *    only place a chain can be expressed, so a user who sets it means it regardless
 *    of which provider is globally primary.
 * 2. `ai.primary === 'omniroute'` + `ai.omniroute.model` — derived default: reasoning
 *    follows the global provider switch when no explicit pin exists.
 * 3. Neither → [] (opencode picks its own default model).
 *
 * `fallbacks` is read loosely from config.json — an optional extension not yet in
 * the AiConfig type.
 */
export function resolveThinkerModels(config: YuriConfig): BrainModel[] {
  const ai = config.ai;

  // 1. Explicit pin wins — it's the only way to express a fallback chain.
  const pin = ai?.thinker as (NonNullable<typeof ai.thinker> & { fallbacks?: unknown }) | undefined;
  const providerID = pin?.providerID;
  const modelID = pin?.modelID;
  if (providerID && modelID) {
    // Fallbacks are model ids on the SAME provider, tried in order after the primary.
    const fallbacks = Array.isArray(pin?.fallbacks)
      ? pin.fallbacks
          .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
          .map((m) => ({ providerID, modelID: m.trim() }))
      : [];
    return [{ providerID, modelID }, ...fallbacks];
  }

  // 2. No pin → follow the global provider switch when it's OmniRoute.
  if (ai?.primary === 'omniroute' && ai.omniroute?.url && ai.omniroute?.model) {
    return [{ providerID: 'omniroute', modelID: ai.omniroute.model }];
  }

  // 3. Let opencode choose.
  return [];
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
