import { describe, expect, it } from 'vitest'
import {
  addFallback, agentOptions, draftForAgent, capabilityNotes, effortOptions, fromSetting, setTierModel, toUpdate, withLiveStatus,
  type AgentInfo, type BrainForm,
} from './brain-choice'

const caps = { toolFreeRuns: true, approvals: 'cards' as const }
const agents: AgentInfo[] = [
  {
    agent: 'opencode', status: { state: 'ready' }, capabilities: caps, defaults: {},
    models: [
      { model: 'anthropic/claude-sonnet-5-5', label: 'Sonnet', efforts: ['low', 'high'] },
      { model: 'zen/free', label: 'Free', efforts: [] },
    ],
    enabled: true,
  },
  {
    agent: 'claude', status: { state: 'ready' }, capabilities: caps,
    defaults: { fast: { model: 'haiku', effort: 'low' }, deep: { model: 'sonnet' }, max: { model: 'opus', effort: 'high' } },
    models: [
      { model: 'haiku', label: 'Haiku', efforts: ['low', 'medium', 'high'] },
      { model: 'sonnet', label: 'Sonnet', efforts: ['low', 'medium', 'high', 'max'] },
      { model: 'opus', label: 'Opus', efforts: ['low', 'medium', 'high', 'max'] },
    ],
    enabled: true,
  },
  {
    agent: 'agy', status: { state: 'failed', detail: "Antigravity CLI isn't installed" },
    capabilities: { toolFreeRuns: false, approvals: 'none' },
    defaults: { fast: { model: 'gemini-3.8-flash-low' }, deep: { model: 'gemini-3.8-flash-high' }, max: { model: 'claude-opus-4-6-thinking' } },
    models: [{ model: 'gemini-3.8-flash-high', label: 'Flash high', efforts: [] }],
    enabled: true,
  },
]

describe('fromSetting', () => {
  it('shows opencode with today\'s pin when ai.brain is absent', () => {
    const f = fromSetting(undefined, { providerID: 'zen', modelID: 'free' }, agents)
    expect(f.primary.agent).toBe('opencode')
    expect(f.primary.deep.model).toBe('zen/free')
    expect(f.primary.fast.model).toBe('')
    expect(f.smartTiers).toBe(false)
    expect(f.fallbacks).toEqual([])
  })
  it('fills a CLI agent from its defaults and reads saved tiers', () => {
    const f = fromSetting({ primary: { agent: 'claude', tiers: { deep: { model: 'opus', effort: 'max' } } }, smartTiers: true }, {}, agents)
    expect(f.primary.deep).toEqual({ model: 'opus', effort: 'max' })
    expect(f.primary.fast).toEqual({ model: 'haiku', effort: 'low' })
    expect(f.primary.max).toEqual({ model: 'opus', effort: 'high' })
  })
})

describe('toSetting / toUpdate', () => {
  const form: BrainForm = {
    primary: {
      agent: 'claude',
      fast: { model: 'haiku', effort: 'low' }, deep: { model: 'sonnet', effort: 'default' }, max: { model: 'opus', effort: 'high' },
    },
    fallbacks: [{ agent: 'opencode', fast: { model: '', effort: 'default' }, deep: { model: 'zen/free', effort: 'default' }, max: { model: '', effort: 'default' } }],
    smartTiers: true,
  }
  it('maps fast/deep/max with an effort each; default effort is omitted', () => {
    expect(toUpdate(form)).toEqual({
      brain: {
        primary: { agent: 'claude', tiers: { fast: { model: 'haiku', effort: 'low' }, deep: { model: 'sonnet' }, max: { model: 'opus', effort: 'high' } } },
        fallbacks: [{ agent: 'opencode', tiers: { deep: { model: 'zen/free' }, max: null } }],
        smartTiers: true,
      },
    })
  })
  it('max "none" is sent as null (no max tier) for every agent, and reads back as none', () => {
    const none = { model: '', effort: 'default' as const }
    const u = toUpdate({ ...form, primary: { ...form.primary, max: none } })
    expect((u.brain as any).primary.tiers.max).toBeNull()
    const back = fromSetting(u.brain as any, {}, agents)
    expect(back.primary.max).toEqual(none)
    expect(back.primary.fast).toEqual({ model: 'haiku', effort: 'low' })
  })
  it('trims model ids', () => {
    const u = toUpdate({ ...form, fallbacks: [{ ...form.fallbacks[0], deep: { model: '  zen/free ', effort: 'default' } }] })
    expect((u.brain as any).fallbacks[0].tiers.deep).toEqual({ model: 'zen/free' })
  })
  it('clearing sends brain: null', () => {
    expect(toUpdate(null)).toEqual({ brain: null })
  })
})

describe('effortOptions', () => {
  it('is the model\'s own efforts, preceded by default', () => {
    expect(effortOptions(agents, 'claude', 'haiku')).toEqual(['default', 'low', 'medium', 'high'])
    expect(effortOptions(agents, 'opencode', 'anthropic/claude-sonnet-5-5')).toEqual(['default', 'low', 'high'])
  })
  it('is empty when the model has none (agy) or is unknown', () => {
    expect(effortOptions(agents, 'agy', 'gemini-3.8-flash-high')).toEqual([])
    expect(effortOptions(agents, 'claude', 'nope')).toEqual([])
    expect(effortOptions(agents, 'claude', '')).toEqual([])
  })
})

describe('setTierModel', () => {
  it('keeps an effort the new model supports, else resets it', () => {
    expect(setTierModel(agents, 'claude', { model: 'haiku', effort: 'medium' }, 'sonnet')).toEqual({ model: 'sonnet', effort: 'medium' })
    expect(setTierModel(agents, 'opencode', { model: 'anthropic/claude-sonnet-5-5', effort: 'high' }, 'zen/free')).toEqual({ model: 'zen/free', effort: 'default' })
    expect(setTierModel(agents, 'claude', { model: 'opus', effort: 'high' }, '')).toEqual({ model: '', effort: 'default' })
  })
})

describe('agentOptions', () => {
  it('lists every agent; a failed one is disabled with its detail', () => {
    const o = agentOptions(agents)
    expect(o.map((x) => [x.agent, x.disabled])).toEqual([['opencode', false], ['claude', false], ['agy', true]])
    expect(o[2]).toMatchObject({ label: 'Antigravity', reason: "Antigravity CLI isn't installed" })
  })
})

describe('capabilityNotes', () => {
  it('says what a partial brain will not do', () => {
    expect(capabilityNotes(agents[2])).toEqual([
      'Antigravity: no roll-ups (no tool-free mode) — they go to the next brain',
      'No approvals hook → thinks only; install it from Tools',
    ])
    expect(capabilityNotes(agents[1])).toEqual([])
  })
  it('notes shell-only approvals', () => {
    expect(capabilityNotes({ ...agents[2], capabilities: { toolFreeRuns: true, approvals: 'shell-only' } }))
      .toEqual(['Approvals cover shell commands only'])
  })
})

describe('addFallback', () => {
  const ready = agents.map((a) => (a.agent === 'agy' ? { ...a, status: { state: 'ready' } } : a))
  it('adds an unused agent with its deep model and never repeats an agent', () => {
    const base = fromSetting({ primary: { agent: 'claude' } }, {}, ready)
    const one = addFallback(base, ready)
    expect(one.fallbacks.map((f) => f.agent)).toEqual(['opencode'])
    const two = addFallback(one, ready)
    expect(two.fallbacks.map((f) => f.agent)).toEqual(['opencode', 'agy'])
    expect(two.fallbacks[1].deep).toEqual({ model: 'gemini-3.8-flash-high', effort: 'default' })
    expect(addFallback(two, ready)).toBe(two)
  })
  it('skips an agent that cannot run', () => {
    const base = fromSetting({ primary: { agent: 'claude' }, fallbacks: [{ agent: 'opencode' }] }, {}, agents)
    expect(addFallback(base, agents)).toBe(base)
  })
})

describe('withLiveStatus', () => {
  it('replaces the status of the agents it knows about', () => {
    const out = withLiveStatus(agents, [{ agent: 'claude', state: 'failed', detail: 'Claude Code is not signed in' }])
    expect(out[1].status).toEqual({ state: 'failed', detail: 'Claude Code is not signed in' })
    expect(out[0]).toBe(agents[0])
  })
})

describe('draftForAgent', () => {
  it('starts an agent from its defaults; opencode from no pins', () => {
    expect(draftForAgent(agents[1]).max).toEqual({ model: 'opus', effort: 'high' })
    expect(draftForAgent(agents[0]).deep).toEqual({ model: '', effort: 'default' })
  })
})
