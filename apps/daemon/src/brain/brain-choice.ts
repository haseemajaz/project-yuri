// apps/daemon/src/brain/brain-choice.ts
//
// Turns `ai.brain` (several hand-writable shapes) into the one list of choices the
// router walks: the primary brain, then up to 3 fallbacks, each with its tiers.
// Pure; validation for the Settings page lives here too so both agree.

import type {
  AiConfig, BrainId, RawBrainChoice, ReasoningEffort, TierModel, YuriConfig,
} from '@yuri/shared-types';

export type { BrainId, ReasoningEffort, TierModel };

export interface BrainChoice {
  agent: BrainId;
  tiers: { fast?: TierModel; deep?: TierModel; max?: TierModel };
}

export const BRAIN_IDS: readonly BrainId[] = ['opencode', 'claude', 'agy', 'codex'];
export const REASONING_EFFORTS: readonly ReasoningEffort[] = ['default', 'low', 'medium', 'high', 'xhigh', 'max'];
/** The primary plus 3 fallbacks. */
export const MAX_BRAINS = 4;

/**
 * Per-agent defaults. agy has no effort fields: its model id carries the effort
 * (`--effort` is never passed to it).
 */
export const BRAIN_DEFAULTS: Record<'claude' | 'agy' | 'codex', { fast: TierModel; deep: TierModel; max: TierModel }> = {
  claude: {
    fast: { model: 'haiku', effort: 'low' },
    deep: { model: 'sonnet' },
    max: { model: 'opus', effort: 'high' },
  },
  agy: {
    fast: { model: 'gemini-3.8-flash-low' },
    deep: { model: 'gemini-3.8-flash-high' },
    max: { model: 'claude-opus-4-6-thinking' },
  },
  codex: {
    fast: { model: 'gpt-4o-mini', effort: 'low' },
    deep: { model: 'gpt-4o', effort: 'medium' },
    max: { model: 'o3', effort: 'high' },
  },
};

// Same shape rule as the Settings page's model ids; a leading '-' would read as a CLI flag.
const MODEL_RE = /^[A-Za-z0-9~][A-Za-z0-9._:/@~\-\[\]#]{0,99}$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const isEffort = (v: unknown): v is ReasoningEffort => typeof v === 'string' && (REASONING_EFFORTS as readonly string[]).includes(v);
const isBrainId = (v: unknown): v is BrainId => typeof v === 'string' && (BRAIN_IDS as readonly string[]).includes(v);

function tierOf(v: unknown): TierModel | undefined {
  if (!isObj(v)) return undefined;
  const model = str(v.model);
  if (!model) return undefined;
  return isEffort(v.effort) ? { model, effort: v.effort } : { model };
}

function pairOf(v: unknown): TierModel | undefined {
  if (!isObj(v)) return undefined;
  const p = str(v.providerID);
  const m = str(v.modelID);
  return p && m ? { model: `${p}/${m}` } : undefined;
}

function normalise(raw: RawBrainChoice, thinker: AiConfig['thinker']): BrainChoice | null {
  if (!isObj(raw) || !isBrainId(raw.agent)) return null;
  const agent = raw.agent;
  const t = isObj(raw.tiers) ? raw.tiers : undefined;
  const tiers: BrainChoice['tiers'] = {};

  if (agent === 'opencode') {
    const flat = pairOf(raw) ?? pairOf(thinker);
    const deep = tierOf(t?.deep) ?? flat;
    const fast = tierOf(t?.fast) ?? pairOf(raw.fast);
    const max = t?.max === null ? undefined : tierOf(t?.max) ?? pairOf(raw.max);
    if (fast) tiers.fast = fast;
    if (deep) tiers.deep = deep;
    if (max) tiers.max = max;
    return { agent, tiers };
  }

  const defaults = BRAIN_DEFAULTS[agent];
  const flat = (m: unknown): TierModel | undefined => { const model = str(m); return model ? { model } : undefined; };
  tiers.fast = tierOf(t?.fast) ?? flat(raw.fastModel) ?? { ...defaults.fast };
  tiers.deep = tierOf(t?.deep) ?? flat(raw.model) ?? { ...defaults.deep };
  // `tiers.max: null` is an explicit "no max tier": it is not refilled from the defaults.
  if (t?.max !== null) tiers.max = tierOf(t?.max) ?? flat(raw.maxModel) ?? { ...defaults.max };
  return { agent, tiers };
}

/** Without `ai.brain` this is today's opencode path, pinned by `ai.thinker` when set. */
export function resolveBrainChoices(config: YuriConfig): { choices: BrainChoice[]; smartTiers: boolean } {
  const brain = config.ai.brain;
  if (!brain) {
    const pin = pairOf(config.ai.thinker);
    return { choices: [{ agent: 'opencode', tiers: pin ? { deep: pin } : {} }], smartTiers: false };
  }
  const raws = [brain.primary, ...(Array.isArray(brain.fallbacks) ? brain.fallbacks : [])].slice(0, MAX_BRAINS);
  const choices = raws.map((r) => normalise(r, config.ai.thinker)).filter((c): c is BrainChoice => c !== null);
  return { choices, smartTiers: brain.smartTiers ?? true };
}

function checkTier(v: unknown, where: string): string | null {
  if (v === undefined || (v === null && where.includes('max'))) return null;
  if (!isObj(v)) return `${where} must be an object with a model.`;
  const m = str(v.model);
  if (!m || !MODEL_RE.test(m)) return `${where} has an invalid model id.`;
  if (v.effort !== undefined && !isEffort(v.effort)) return `${where} effort must be one of ${REASONING_EFFORTS.join(', ')}.`;
  return null;
}

function checkId(v: unknown, where: string): string | null {
  if (v === undefined) return null;
  const s = str(v);
  return s && MODEL_RE.test(s) ? null : `${where} is not a valid model id.`;
}

function checkPair(v: unknown, where: string): string | null {
  if (v === undefined) return null;
  if (!isObj(v)) return `${where} must have a providerID and modelID.`;
  return checkId(v.providerID, `${where} provider`) ?? checkId(v.modelID, `${where} model`);
}

function checkChoice(v: unknown, where: string): string | null {
  if (!isObj(v)) return `${where} must be an object.`;
  if (!isBrainId(v.agent)) return `${where} has an unknown agent "${String(v.agent)}" (use ${BRAIN_IDS.join(', ')}).`;
  for (const k of ['model', 'fastModel', 'maxModel', 'providerID', 'modelID'] as const) {
    const e = checkId(v[k], `${where} ${k}`);
    if (e) return e;
  }
  const e = checkPair(v.fast, `${where} fast`) ?? checkPair(v.max, `${where} max`);
  if (e) return e;
  if (v.tiers !== undefined) {
    if (!isObj(v.tiers)) return `${where} tiers must be an object.`;
    for (const k of ['fast', 'deep', 'max'] as const) {
      const te = checkTier(v.tiers[k], `${where} ${k} tier`);
      if (te) return te;
    }
  }
  return null;
}

/** Validate an `update_settings.brain` value. `null` (or `''`) clears `ai.brain`. */
export function parseBrainSetting(v: unknown): { ok: true; brain: AiConfig['brain'] | null } | { ok: false; error: string } {
  if (v === null || v === '') return { ok: true, brain: null };
  if (!isObj(v)) return { ok: false, error: 'brain must be an object or null.' };
  const primaryErr = checkChoice(v.primary, 'primary brain');
  if (primaryErr) return { ok: false, error: primaryErr };
  const out: NonNullable<AiConfig['brain']> = { primary: v.primary as RawBrainChoice };
  if (v.fallbacks !== undefined) {
    if (!Array.isArray(v.fallbacks)) return { ok: false, error: 'fallbacks must be a list.' };
    if (v.fallbacks.length > MAX_BRAINS - 1) return { ok: false, error: `At most ${MAX_BRAINS - 1} fallback brains.` };
    for (let i = 0; i < v.fallbacks.length; i++) {
      const e = checkChoice(v.fallbacks[i], `fallback ${i + 1}`);
      if (e) return { ok: false, error: e };
    }
    out.fallbacks = v.fallbacks as RawBrainChoice[];
  }
  if (v.smartTiers !== undefined) {
    if (typeof v.smartTiers !== 'boolean') return { ok: false, error: 'smartTiers must be true or false.' };
    out.smartTiers = v.smartTiers;
  }
  return { ok: true, brain: out };
}
