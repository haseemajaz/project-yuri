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
 *    only place a chain can be expressed.
 * 2. No pin → [] (opencode picks its own default model).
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

  // 2. Let opencode choose.
  return [];
}

/**
 * Split thinker candidates into those opencode can actually run and those it
 * cannot, from the `config.providers()` response.
 *
 * A pin to a provider opencode doesn't have (one since removed from the user's
 * opencode config, say) is rejected with a bare "Unexpected server error"
 * — not a model-level error a retry could fix — so every think burned one failed
 * attempt per such candidate before reaching a model that works. Dropping them up
 * front is what keeps a stale pin from making every think slow.
 *
 * A model id is only checked when the provider lists its models; a provider with
 * no model list is trusted. An unreadable response keeps everything, so a hiccup
 * here never strands the thinker on fewer models than it was given.
 */
export function runnableModels(
  models: BrainModel[],
  providersResponse: any,
): { keep: BrainModel[]; dropped: BrainModel[] } {
  const root = providersResponse?.data ?? providersResponse;
  const providers = root?.providers;
  if (!Array.isArray(providers)) return { keep: models, dropped: [] };
  const keep: BrainModel[] = [];
  const dropped: BrainModel[] = [];
  for (const m of models) {
    const p = providers.find((x: any) => x?.id === m.providerID);
    const listed = p?.models && typeof p.models === 'object' ? Object.keys(p.models) : null;
    if (p && (!listed || listed.length === 0 || listed.includes(m.modelID))) keep.push(m);
    else dropped.push(m);
  }
  return { keep, dropped };
}

export interface ThinkerProviderModels {
  id: string;
  name: string;
  models: Array<{ id: string; name: string }>;
}

/** Every provider/model the user's opencode can run (from `config.providers()`), for
 *  Settings → Her thinker. Sorted for a stable dropdown; providers with no listed
 *  models are left out — nothing could be picked from them. */
export function listProviderModels(providersResponse: any): ThinkerProviderModels[] {
  const root = providersResponse?.data ?? providersResponse;
  const providers = root?.providers;
  if (!Array.isArray(providers)) return [];
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return providers
    .filter((p: any) => typeof p?.id === 'string' && p.id && p.models && typeof p.models === 'object')
    .map((p: any) => ({
      id: p.id,
      name: typeof p.name === 'string' && p.name ? p.name : p.id,
      models: Object.entries(p.models as Record<string, any>)
        .map(([id, m]) => ({ id, name: typeof m?.name === 'string' && m.name ? m.name : id }))
        .sort(byName),
    }))
    .filter((p: ThinkerProviderModels) => p.models.length > 0)
    .sort(byName);
}
