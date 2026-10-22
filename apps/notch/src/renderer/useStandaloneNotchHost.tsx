import { useCallback, useEffect, useMemo, useState } from 'react'
import { DEFAULT_NOTCH_SETTINGS, parseNotchSettings, type NotchSettings } from '@yuri/agent-watch'
import type { NotchHost, NotchHostAgents, WatchAgentId } from '@yuri-ui/notch/host'
import type { EngineState } from '../shared/api'
import { attachRequests, planToHost, statusToHost, type AgentId, type HostAgentStatus, type WireStatus } from '../shared/engineToHost'

/**
 * NotchHost over the preload API. Only what a daemon-less notch can do is provided: sessions,
 * approvals, questions, settings and installing the watch hooks. `actions`, `usage` and `yuri`
 * are left off, which is how the notch UI knows to hide those parts.
 */
export function useStandaloneNotchHost(): NotchHost {
  const api = window.agentNotch
  const [engine, setEngine] = useState<EngineState | null>(null)
  const [settings, setSettings] = useState<NotchSettings>(DEFAULT_NOTCH_SETTINGS)
  const [shortcutProblem, setShortcutProblem] = useState<string | null>(null)
  const [status, setStatus] = useState<Record<AgentId, HostAgentStatus> | null>(null)
  const [plans, setPlans] = useState<Partial<Record<AgentId, { summary: string[]; alreadyInstalled: boolean }>>>({})

  const applyStatus = useCallback((s: WireStatus) => setStatus(statusToHost(s)), [])
  const refresh = useCallback(() => { void api.getStatus().then(applyStatus).catch(() => {}) }, [api, applyStatus])

  useEffect(() => {
    void api.getState().then(setEngine)
    void api.getSettings().then((s) => setSettings(parseNotchSettings(s)))
    void api.getShortcutError().then((e) => setShortcutProblem(e ?? null))
    refresh()
    const offState = api.onState(setEngine)
    const offSettings = api.onSettings((s) => {
      setSettings(parseNotchSettings(s))
      void api.getShortcutError().then((e) => setShortcutProblem(e ?? null))
    })
    return () => { offState(); offSettings() }
  }, [api, refresh])

  const sessions = useMemo(() => (engine?.bound ? attachRequests(engine.sessions, engine.requests) : []), [engine])
  const link: NotchHost['link'] = engine === null ? 'connecting' : engine.bound ? 'up' : 'down'

  const agents = useMemo<NotchHostAgents>(() => ({
    status,
    plan: (agent: WatchAgentId) => plans[agent] ?? null,
    requestPlan: (agent: WatchAgentId) => {
      setPlans((p) => { const { [agent]: _drop, ...rest } = p; return rest }) // never confirm a plan from an earlier ask
      void api.getPlan(agent).then((p) => { if (p) setPlans((cur) => ({ ...cur, [agent]: planToHost(p) })) })
    },
    install: (agent: WatchAgentId) => { void api.install(agent).then(applyStatus) },
    remove: (agent: WatchAgentId) => { void api.remove(agent).then(applyStatus) },
    owner: null,
    setOwner: () => {},
    iterm: 'unknown',
    reach: { plan: () => null, requestPlan: () => {}, install: () => {}, remove: () => {}, lastResult: null },
    refresh,
  }), [api, status, plans, applyStatus, refresh])

  return useMemo<NotchHost>(() => ({
    sessions,
    link,
    settings,
    setSettings: async (patch) => {
      const r = await api.setSettings(patch)
      return { shortcutError: r.shortcutError }
    },
    shortcutProblem,
    answer: (requestId, choiceId) => api.answer(requestId, choiceId),
    answerQuestion: (requestId, answers) => api.answerQuestion(requestId, answers),
    agents,
    mainFocused: false, // no Yuri window here
  }), [api, sessions, link, settings, shortcutProblem, agents])
}
