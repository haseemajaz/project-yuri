import { useEffect, useMemo, useState } from 'react'
import { DEFAULT_NOTCH_SETTINGS, parseNotchSettings, type NotchSettings } from '@yuri/agent-watch'
import Avatar from '../components/shell/Avatar'
import { useAppearanceStore } from '../stores/appearance'
import { useAudioStore } from '../stores/audio'
import { useConnectionStore } from '../stores/connection'
import { useJobsStore, visibleJobs } from '../stores/jobs'
import { pendingApprovals, usePermissionsStore } from '../stores/permissions'
import { useRoutinesStore } from '../stores/routines'
import { toggleMicMutedShared } from '../lib/mute'
import type { NotchHost, VoiceState } from './host'
import { yuriSessionsFor } from './yuri-sessions'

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
}
const bridge = (): Bridge => (window as unknown as { yuri?: Bridge }).yuri ?? {}

function YuriAvatar({ size }: { size: 'ear' | 'header' }) {
  return <div className={`notch-avatar notch-avatar-${size}`}><Avatar mode="mini" /></div>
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

  // Same derivation as the tray window, so both show her the same way.
  const voice: VoiceState = status === 'connecting' ? 'connecting'
    : status === 'connected' ? (daemonState === 'speaking' ? 'speaking' : 'listening')
      : 'disconnected'

  const { sendRawJSON, connect, disconnect } = daemon
  return useMemo<NotchHost>(() => ({
    sessions,
    link,
    settings,
    setSettings: async (patch) => {
      const r = await bridge().setNotchSettings?.(patch as Record<string, unknown>)
      return { shortcutError: r?.shortcutError }
    },
    shortcutProblem,
    openApp: () => bridge().openFullDashboard?.(),
    answer: (requestId, choiceId) => {
      sendRawJSON({ type: 'permission_reply', id: requestId, reply: choiceId })
      usePermissionsStore.getState().markSending(requestId)
    },
    yuri: {
      state: voice,
      body,
      muted,
      toggleVoice: () => (voice === 'disconnected' ? connect() : disconnect()),
      toggleMute: () => { toggleMicMutedShared() },
      Avatar: YuriAvatar,
    },
  }), [sessions, link, settings, shortcutProblem, voice, body, muted, sendRawJSON, connect, disconnect])
}
