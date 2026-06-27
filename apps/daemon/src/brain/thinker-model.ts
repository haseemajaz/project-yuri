import type { YuriConfig } from '@yuri/shared-types';
import type { BrainModel } from './opencode-brain';

/**
 * Resolve which opencode provider/model the "thinker" should use, driven by config.ai:
 * - ai.primary=omniroute (with a gateway URL) → opencode's `omniroute` provider + the OmniRoute
 *   model (the user's opencode.json exposes models like `groq/llama-3.3-70b-versatile`).
 * - ai.primary=gemini → an explicit opencode pin (ai.thinker) if set, else undefined (let opencode
 *   use its own default — we don't guess a Gemini→opencode provider mapping).
 */
export function resolveThinkerModel(config: YuriConfig): BrainModel | undefined {
  const ai = config.ai;
  if (ai?.primary === 'omniroute' && ai.omniroute?.url && ai.omniroute?.model) {
    return { providerID: 'omniroute', modelID: ai.omniroute.model };
  }
  const pin = ai?.thinker;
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
