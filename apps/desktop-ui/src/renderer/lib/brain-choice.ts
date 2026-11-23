import { agentLabel } from './brain-progress'

/**
 * Pure model behind Settings → Her brain: what the daemon says each agent can do
 * (`thinker_models.agents`), the editable form, and the `brain` value `update_settings`
 * takes. The daemon validates again (brain-choice.ts there); this only shapes the form.
 */

export type AgentId = 'opencode' | 'claude' | 'agy'
export type Effort = 'default' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export type Tier = 'fast' | 'deep' | 'max'

export const AGENT_IDS: readonly AgentId[] = ['opencode', 'claude', 'agy']
/** The primary plus 3 fallbacks (daemon MAX_BRAINS = 4). */
export const MAX_FALLBACKS = 3

export interface ModelOption { model: string; label: string; efforts: Effort[] }
export interface TierModelValue { model: string; effort?: Effort }

export interface AgentInfo {
  agent: AgentId
  status: { state: string; detail?: string }
  capabilities: {
    toolFreeRuns: boolean
    approvals: 'cards' | 'shell-only' | 'none'
    /** Sent by the daemon (BrainCapabilities); optional so an older daemon's message still reads. */
    enforcedReadonly?: boolean
    auditedEdits?: boolean
  }
  models: ModelOption[]
  defaults: { fast?: TierModelValue; deep?: TierModelValue; max?: TierModelValue }
  /** Whether this agent is enabled in Settings → Background agents. */
  enabled: boolean
}

/** `model: ''` is "none" (max) or "the agent's own default" (opencode fast/deep). */
export interface TierDraft { model: string; effort: Effort }
export interface AgentDraft { agent: AgentId; fast: TierDraft; deep: TierDraft; max: TierDraft }
export interface BrainForm { primary: AgentDraft; fallbacks: AgentDraft[]; smartTiers: boolean }

/** `ai.brain` as saved (several hand-writable shapes; the daemon reads them all). */
export interface RawChoice {
  agent: string
  model?: string
  fastModel?: string
  maxModel?: string
  providerID?: string
  modelID?: string
  fast?: { providerID: string; modelID: string }
  max?: { providerID: string; modelID: string }
  /** `max: null` = no max tier. */
  tiers?: { fast?: TierModelValue; deep?: TierModelValue; max?: TierModelValue | null }
}
export interface BrainSetting { primary: RawChoice; fallbacks?: RawChoice[]; smartTiers?: boolean }

const NONE: TierDraft = { model: '', effort: 'default' }
const isAgent = (v: string): v is AgentId => (AGENT_IDS as readonly string[]).includes(v)
const pair = (p?: { providerID?: string; modelID?: string }): string => (p?.providerID && p?.modelID ? `${p.providerID}/${p.modelID}` : '')
const draftOf = (t?: TierModelValue): TierDraft => (t?.model ? { model: t.model, effort: t.effort ?? 'default' } : { ...NONE })

function draftFor(raw: RawChoice, info: AgentInfo | undefined, thinker: { providerID?: string; modelID?: string }): AgentDraft {
  const agent = raw.agent as AgentId
  const d = info?.defaults ?? {}
  const t = raw.tiers ?? {}
  if (agent === 'opencode') {
    return {
      agent,
      fast: t.fast ? draftOf(t.fast) : { model: pair(raw.fast), effort: 'default' },
      deep: t.deep ? draftOf(t.deep) : { model: pair(raw) || pair(thinker), effort: 'default' },
      max: t.max ? draftOf(t.max) : { model: pair(raw.max), effort: 'default' },
    }
  }
  return {
    agent,
    fast: t.fast ? draftOf(t.fast) : raw.fastModel ? { model: raw.fastModel, effort: 'default' } : draftOf(d.fast),
    deep: t.deep ? draftOf(t.deep) : raw.model ? { model: raw.model, effort: 'default' } : draftOf(d.deep),
    max: t.max === null ? { ...NONE } : t.max ? draftOf(t.max) : raw.maxModel ? { model: raw.maxModel, effort: 'default' } : draftOf(d.max),
  }
}

/** The form for what is saved. No `ai.brain` is today's setup: opencode alone, pinned by `ai.thinker`. */
export function fromSetting(brain: BrainSetting | undefined, thinker: { providerID?: string; modelID?: string }, agents: AgentInfo[]): BrainForm {
  const info = (id: string) => agents.find((a) => a.agent === id)
  if (!brain) {
    return { primary: draftFor({ agent: 'opencode' }, info('opencode'), thinker), fallbacks: [], smartTiers: false }
  }
  const known = (c: RawChoice) => isAgent(c.agent)
  const primary = known(brain.primary) ? brain.primary : { agent: 'opencode' }
  return {
    primary: draftFor(primary, info(primary.agent), thinker),
    fallbacks: (brain.fallbacks ?? []).filter(known).slice(0, MAX_FALLBACKS).map((c) => draftFor(c, info(c.agent), thinker)),
    smartTiers: brain.smartTiers ?? true,
  }
}

const tierValue = (t: TierDraft): TierModelValue | undefined => {
  const model = t.model.trim()
  return model ? (t.effort === 'default' ? { model } : { model, effort: t.effort }) : undefined
}

function choiceOf(d: AgentDraft): RawChoice {
  const tiers: NonNullable<RawChoice['tiers']> = {}
  for (const k of ['fast', 'deep'] as const) {
    const v = tierValue(d[k])
    if (v) tiers[k] = v
  }
  // No max model is said explicitly, or the daemon would refill the agent's default max.
  tiers.max = tierValue(d.max) ?? null
  return { agent: d.agent, tiers }
}

/** The `brain` value `update_settings` takes. */
export function toSetting(form: BrainForm): { primary: RawChoice; fallbacks: RawChoice[]; smartTiers: boolean } {
  return { primary: choiceOf(form.primary), fallbacks: form.fallbacks.map(choiceOf), smartTiers: form.smartTiers }
}

/** `null` = "use opencode only": the daemon clears `ai.brain`. */
export function toUpdate(form: BrainForm | null): { brain: ReturnType<typeof toSetting> | null } {
  return { brain: form ? toSetting(form) : null }
}

/** The efforts a model offers, `default` first. Empty when it has none (agy carries effort in the model id). */
export function effortOptions(agents: AgentInfo[], agent: AgentId, model: string): Effort[] {
  const efforts = agents.find((a) => a.agent === agent)?.models.find((m) => m.model === model)?.efforts ?? []
  return efforts.length ? ['default', ...efforts.filter((e) => e !== 'default')] : []
}

/** Choosing another model keeps the effort only if the new model offers it. */
export function setTierModel(agents: AgentInfo[], agent: AgentId, tier: TierDraft, model: string): TierDraft {
  const keep = tier.effort !== 'default' && effortOptions(agents, agent, model).includes(tier.effort)
  return { model, effort: keep ? tier.effort : 'default' }
}

export interface AgentOption { agent: AgentId; label: string; disabled: boolean; reason?: string }

/** Every listed agent; one that cannot run is disabled and says why. */
export function agentOptions(agents: AgentInfo[]): AgentOption[] {
  return agents.map((a) => {
    const failed = a.status.state === 'failed'
    return { agent: a.agent, label: agentLabel(a.agent), disabled: failed, ...(failed ? { reason: a.status.detail ?? `${agentLabel(a.agent)} isn't available` } : {}) }
  })
}

/** What a partial brain will not do, so the choice is made knowingly. */
export function capabilityNotes(a: AgentInfo): string[] {
  const out: string[] = []
  if (!a.capabilities.toolFreeRuns) out.push(`${agentLabel(a.agent)}: no roll-ups (no tool-free mode) — they go to the next brain`)
  if (a.capabilities.approvals === 'none') out.push('No approvals hook → thinks only; install it from Tools')
  else if (a.capabilities.approvals === 'shell-only') out.push('Approvals cover shell commands only')
  return out
}

/** Agents a new fallback may use: runnable, and not already primary or a fallback. */
export function fallbackCandidates(form: BrainForm, agents: AgentInfo[]): AgentInfo[] {
  const used = new Set<AgentId>([form.primary.agent, ...form.fallbacks.map((f) => f.agent)])
  return agents.filter((a) => !used.has(a.agent) && a.status.state !== 'failed')
}

/** A fallback is an agent plus its deep model (the daemon fills its other tiers with defaults). */
export function newFallback(info: AgentInfo): AgentDraft {
  const deep = info.defaults.deep?.model ? draftOf(info.defaults.deep) : { model: info.models[0]?.model ?? '', effort: 'default' as Effort }
  return { ...draftForAgent(info), deep }
}

/** The form with one more fallback, or the same object when none may be added. */
export function addFallback(form: BrainForm, agents: AgentInfo[], agent?: AgentId): BrainForm {
  if (form.fallbacks.length >= MAX_FALLBACKS) return form
  const options = fallbackCandidates(form, agents)
  const pick = agent ? options.find((a) => a.agent === agent) : options[0]
  return pick ? { ...form, fallbacks: [...form.fallbacks, newFallback(pick)] } : form
}

/** A newer status (from `thinker_status.statuses`) replaces the one the models answer carried. */
export function withLiveStatus(agents: AgentInfo[], live: Array<{ agent: string; state: string; detail?: string }>): AgentInfo[] {
  return agents.map((a) => {
    const l = live.find((x) => x.agent === a.agent)
    return l ? { ...a, status: { state: l.state, ...(l.detail ? { detail: l.detail } : {}) } } : a
  })
}

/** Switching an agent starts from its own defaults (opencode: no pins, its own chain). */
export function draftForAgent(info: AgentInfo): AgentDraft {
  return { agent: info.agent, fast: draftOf(info.defaults.fast), deep: draftOf(info.defaults.deep), max: draftOf(info.defaults.max) }
}

/** Agents to show when the daemon sent only opencode's provider list (nothing else registered). */
export function opencodeOnly(providers: Array<{ id: string; name: string; models: Array<{ id: string; name: string }> }>): AgentInfo[] {
  return [{
    agent: 'opencode', status: { state: 'ready' }, capabilities: { toolFreeRuns: true, approvals: 'cards' }, defaults: {},
    models: providers.flatMap((p) => p.models.map((m) => ({ model: `${p.id}/${m.id}`, label: `${p.name} · ${m.name}`, efforts: [] }))),
    enabled: true,
  }]
}
