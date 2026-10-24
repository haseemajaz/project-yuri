import { useCallback, useEffect, useMemo, useState } from 'react'
import { DEFAULT_NOTCH_SETTINGS, parseNotchSettings, type NotchSettings } from '@yuri/agent-watch'
import Avatar from '../components/shell/Avatar'
import { useAppearanceStore } from '../stores/appearance'
import { useAudioStore } from '../stores/audio'
import { useConnectionStore } from '../stores/connection'
import { useJobsStore, visibleJobs } from '../stores/jobs'
import { pendingApprovals, usePermissionsStore } from '../stores/permissions'
import { useUsageStore } from '../stores/usage'
import { useRoutinesStore } from '../stores/routines'
import { pendingActionList, pendingQuestions, useAgentWatchStore } from '../stores/agent-watch'
import type { MochiMood } from '../lib/mochi'
import { mainFocusedFor } from './companion-state'
import { toggleMicMutedShared } from '../lib/mute'
import type { AgentAction, NotchHost, NotchHostActions, VoiceState } from './host'
import { sendTextProblem } from './session-panel'
import { userSessionsWithRequests } from './user-sessions'
import { yuriSessionsFor } from './yuri-sessions'
import { questionReplyAnswers } from './question-answers'

/** The window's one daemon link and shared-session controls, owned by NotchApp. */
export interface YuriDaemonHandle {
  sendRawJSON(data: Record<string, unknown>): void
  connect(): void
  disconnect(): void
}

interface Bridge {
  getNotchSettings?: () => Promise<unknown>
  setNotchSettings?: (patch: Record<string, unknown>) => Promise<{ settings: unknown; shortcutError?: string }>
  onNotchSettings?: (cb: (s: unknown) => void) => () => void
  getNotchShortcutError?: () => Promise<string | null>
  openFullDashboard?: () => void
  getMainWindowFocused?: () => Promise<boolean>
  onMainWindowFocus?: (cb: (focused: boolean) => void) => () => void
}
const bridge = (): Bridge => (window as unknown as { yuri?: Bridge }).yuri ?? {}

function YuriAvatar({ size, mood }: { size: 'ear' | 'header' | 'stage'; mood?: MochiMood | null }) {
  return <div className={`notch-avatar notch-avatar-${size}`}><Avatar mode="mini" mood={mood} /></div>
}

/** Yuri's implementation of NotchHost: her stores and voice, in the notch's terms. */
export function useYuriNotchHost(daemon: YuriDaemonHandle): NotchHost {
  const [settings, setSettingsState] = useState<NotchSettings>(DEFAULT_NOTCH_SETTINGS)
  const [shortcutProblem, setShortcutProblem] = useState<string | null>(null)
  useEffect(() => {
    const b = bridge()
    void b.getNotchSettings?.().then((s) => setSettingsState(parseNotchSettings(s)))
    void b.getNotchShortcutError?.().then((e) => setShortcutProblem(e ?? null))
    return b.onNotchSettings?.((s) => {
      setSettingsState(parseNotchSettings(s))
      void bridge().getNotchShortcutError?.().then((e) => setShortcutProblem(e ?? null))
    })
  }, [])

  // Whether the dashboard is the focused window. Pulled once (main also pushes on every
  // change); until known it counts as focused (mainFocusedFor), so nothing flashes.
  const [mainFocusedKnown, setMainFocused] = useState<boolean | null>(null)
  useEffect(() => {
    const b = bridge()
    let live = true
    void b.getMainWindowFocused?.().then((f) => { if (live) setMainFocused(!!f) })
    const off = b.onMainWindowFocus?.((f) => { live = false; setMainFocused(!!f) })
    return () => { live = false; off?.() }
  }, [])

  const mainFocused = mainFocusedFor(mainFocusedKnown)
  const jobs = useJobsStore((s) => s.jobs)
  const dismissed = useJobsStore((s) => s.dismissed)
  const tasks = useRoutinesStore((s) => s.tasks)
  const requests = usePermissionsStore((s) => s.requests)
  const link = useConnectionStore((s) => s.link)
  const status = useConnectionStore((s) => s.status)
  const daemonState = useConnectionStore((s) => s.daemonState)
  const muted = useAudioStore((s) => s.micMuted)
  const body = useAppearanceStore((s) => (s.avatar === 'orb' ? 'orb' : 'mochi'))

  const sessions = useMemo(
    () => settings.showYuriJobs
      ? yuriSessionsFor(link, { jobs: visibleJobs({ jobs, dismissed }), tasks, approvals: pendingApprovals({ requests }), now: Date.now() })
      : [],
    [settings.showYuriJobs, link, jobs, dismissed, tasks, requests],
  )

  // The user's own sessions: the daemon's rows plus their waiting approvals and questions,
  // attached BEFORE the notch groups and sorts them. Hidden while the link is not up, for
  // the same reason Yuri's are (an answer sent then reaches a daemon that never asked).
  const watchedSessions = useAgentWatchStore((s) => s.sessions)
  const questions = useAgentWatchStore((s) => s.questions)
  const watchStatus = useAgentWatchStore((s) => s.status)
  const plans = useAgentWatchStore((s) => s.plans)
  const owner = useAgentWatchStore((s) => s.owner)
  const iterm = useAgentWatchStore((s) => s.iterm)
  const reachPlans = useAgentWatchStore((s) => s.reachPlans)
  const reachResult = useAgentWatchStore((s) => s.reachResult)
  const pendingActions = useAgentWatchStore((s) => s.pendingActions)
  const lastResult = useAgentWatchStore((s) => s.lastResult)
  const transcripts = useAgentWatchStore((s) => s.transcripts)
  const asks = useAgentWatchStore((s) => s.asks)
  const pendingList = useMemo(() => pendingActionList({ pendingActions }), [pendingActions])
  const askList = useMemo(() => Object.values(asks), [asks])
  const userSessions = useMemo(
    () => link === 'up'
      ? userSessionsWithRequests(watchedSessions, pendingApprovals({ requests }), pendingQuestions({ questions }))
      : [],
    [link, watchedSessions, requests, questions],
  )

  // Same derivation as the tray window, so both show her the same way.
  const voice: VoiceState = status === 'connecting' ? 'connecting'
    : status === 'connected' ? (daemonState === 'speaking' ? 'speaking' : 'listening')
      : 'disconnected'

  const allSessions = useMemo(() => [...sessions, ...userSessions], [sessions, userSessions])
  const { sendRawJSON, connect, disconnect } = daemon

  // Who "me" is can change from another window; ask again whenever the link comes up.
  // Stable (only sendRawJSON can change it): the settings view re-runs an effect on its
  // identity, and a new one per owner reply would ask again forever.
  const refresh = useCallback(() => {
    sendRawJSON({ type: 'voice_owner_get' })
    sendRawJSON({ type: 'agent_watch_status_get' })
  }, [sendRawJSON])
  useEffect(() => { if (link === 'up') refresh() }, [link, refresh])

  // The session panel's actions. Stable (only sendRawJSON can change them): a view may call
  // requestTranscript from an effect, and a new identity per store update would re-ask forever.
  const proposeAction = useCallback((action: AgentAction) => {
    const w = useAgentWatchStore.getState()
    if (action.type === 'send') {
      const problem = sendTextProblem(action.text)
      if (problem) {
        w.setProposed(action)
        w.setActionResult({ ok: false, reason: 'refused', message: problem })
        return
      }
    }
    w.setProposed(action)
    sendRawJSON({ type: 'agent_action_propose', action })
  }, [sendRawJSON])
  const confirmAction = useCallback((id: string) => sendRawJSON({ type: 'agent_action_confirm', id }), [sendRawJSON])
  const cancelAction = useCallback((id: string) => sendRawJSON({ type: 'agent_action_cancel', id }), [sendRawJSON])
  const focus = useCallback((sessionKey: string) => sendRawJSON({ type: 'agent_focus', sessionKey }), [sendRawJSON])
  const requestTranscript = useCallback((sessionKey: string) => sendRawJSON({ type: 'agent_transcript_get', sessionKey }), [sendRawJSON])
  const replyAsk = useCallback((id: string, text: string) => sendRawJSON({ type: 'agent_ask_reply', id, text }), [sendRawJSON])
  const requestReachPlan = useCallback((agent: 'claude' | 'opencode' | 'antigravity') => {
    useAgentWatchStore.getState().clearReachPlan(agent) // never confirm a plan from an earlier ask
    sendRawJSON({ type: 'agent_reach_plan', agent })
  }, [sendRawJSON])
  const installReach = useCallback((agent: 'claude' | 'opencode' | 'antigravity') => sendRawJSON({ type: 'agent_reach_install', agent }), [sendRawJSON])
  const removeReach = useCallback((agent: 'claude' | 'opencode' | 'antigravity') => sendRawJSON({ type: 'agent_reach_remove', agent }), [sendRawJSON])
  const recent = useAgentWatchStore((s) => s.recent)
  const requestRecent = useCallback(() => sendRawJSON({ type: 'agent_recent_get' }), [sendRawJSON])
  const requestPastTranscript = useCallback(
    (past: { agent: string; sessionId: string; cwd: string }) => sendRawJSON({ type: 'agent_transcript_get', past }),
    [sendRawJSON],
  )
  const actions = useMemo<NotchHostActions>(() => ({
    proposeAction, confirmAction, cancelAction, focus, requestTranscript, replyAsk,
    transcripts, pendingActions: pendingList, lastResult, asks: askList, recent, requestRecent, requestPastTranscript,
  }), [proposeAction, confirmAction, cancelAction, focus, requestTranscript, replyAsk, transcripts, pendingList, lastResult, askList, recent, requestRecent, requestPastTranscript])

  // The usage strip: the daemon's existing snapshot (also pushed live as usage_update); ask on link up.
  const usageSnapshot = useUsageStore((s) => s.snapshot)
  const requestUsage = useCallback(() => sendRawJSON({ type: 'get_usage' }), [sendRawJSON])
  useEffect(() => { if (link === 'up') requestUsage() }, [link, requestUsage])
  const usage = useMemo(() => ({ snapshot: usageSnapshot, request: requestUsage }), [usageSnapshot, requestUsage])
  return useMemo<NotchHost>(() => ({
    sessions: allSessions,
    link,
    settings,
    setSettings: async (patch) => {
      const r = await bridge().setNotchSettings?.(patch as Record<string, unknown>)
      return { shortcutError: r?.shortcutError }
    },
    shortcutProblem,
    openApp: () => bridge().openFullDashboard?.(),
    answer: (requestId, choiceId) => {
      // "Answer in terminal" gives a held prompt back to the agent's own terminal; it is the
      // only thing a question card sends through here (its answers go through answerQuestion).
      if (choiceId === 'release') { sendRawJSON({ type: 'agent_request_release', id: requestId }); return }
      sendRawJSON({ type: 'permission_reply', id: requestId, reply: choiceId })
      usePermissionsStore.getState().markSending(requestId)
    },
    answerQuestion: (requestId, answers, picks) => {
      sendRawJSON({ type: 'agent_question_reply', id: requestId, answers: questionReplyAnswers(requestId, answers, picks) })
    },
    agents: {
      status: watchStatus,
      plan: (agent) => plans[agent] ?? null,
      requestPlan: (agent) => {
        useAgentWatchStore.getState().clearPlan(agent) // never confirm a plan from an earlier ask
        sendRawJSON({ type: 'agent_watch_plan', agent })
      },
      install: (agent) => sendRawJSON({ type: 'agent_watch_install', agent }),
      remove: (agent) => sendRawJSON({ type: 'agent_watch_remove', agent }),
      owner,
      setOwner: (id) => sendRawJSON({ type: 'voice_owner_set', personId: id }),
      refresh,
      iterm,
      reach: {
        plan: (agent) => reachPlans[agent],
        requestPlan: requestReachPlan,
        install: installReach,
        remove: removeReach,
        lastResult: reachResult,
      },
    },
    actions,
    usage,
    mainFocused,
    yuri: {
      state: voice,
      body,
      muted,
      toggleVoice: () => (voice === 'disconnected' ? connect() : disconnect()),
      toggleMute: () => { toggleMicMutedShared() },
      Avatar: YuriAvatar,
    },
  }), [allSessions, link, settings, mainFocused, shortcutProblem, watchStatus, plans, owner, iterm, reachPlans, reachResult, requestReachPlan, installReach, removeReach, actions, usage, refresh, voice, body, muted, sendRawJSON, connect, disconnect])
}
