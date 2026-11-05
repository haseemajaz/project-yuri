import { useEffect, useRef } from 'react'
import { useConnectionStore, type DisplayState } from '../stores/connection'
import { useToolsStore } from '../stores/tools'
import { useConversationStore } from '../stores/conversation'
import { useAudioStore } from '../stores/audio'
import Avatar from './shell/Avatar'
import Waveform from './Waveform'
import { Icon } from './ui'
import { useDaemonSocket } from '../hooks/useDaemonSocket'
import { useWakeWord } from '../hooks/useWakeWord'
import { useWakeWordSync } from '../hooks/useWakeWordSync'
import { useSharedSession } from '../hooks/useSharedSession'
import { subscribeMicMuted, toggleMicMutedShared } from '../lib/mute'
import { playWakeUpChime } from '../lib/chime'
import { trayLabel } from '../lib/voiceui'
import { useMacPermissions } from '../hooks/useMacPermissions'
import MacPermissionCard from './MacPermissionCard'

/**
 * The tray window: the same Yuri, small. It hosts the always-alive wake-word
 * listener; the dashboard owns the settings for it.
 *
 * She is the same canvas orb as on the stage (mode="mini"), not a second
 * illustration of her — there is one Yuri, and two pictures of her would drift.
 */
export default function MiniYuriInterface() {
  const daemonPort = (window as any).yuri?.getDaemonPort
    ? (window as any).yuri.getDaemonPort()
    : 9600
  const daemon = useDaemonSocket(daemonPort)
  const { connect, disconnect, daemonState } = daemon
  useMacPermissions(daemon.sendRawJSON)

  const status = useConnectionStore((s) => s.status)
  const userTranscript = useConversationStore((s) => s.userTranscript)
  const yuriTranscript = useConversationStore((s) => s.yuriTranscript)
  const wakeWordEnabled = useAudioStore((s) => s.wakeWordEnabled)
  const wakeWordStatus = useAudioStore((s) => s.wakeWordStatus)
  const muted = useAudioStore((s) => s.micMuted)
  const error = useConnectionStore((s) => s.error)
  // Both windows hold their own socket now, so the tray sees every tool call the
  // dashboard does — and can say she is working instead of looking idle.
  const busyTools = useToolsStore((s) => s.logs.filter((l) => l.status === 'pending').length)

  // This (always-alive) window hosts the single wake-word listener; the
  // dashboard controls config. Keep both in sync.
  useWakeWordSync('host')

  // Share one live session with the dashboard (mirror state, route control).
  const { sharedConnect, sharedDisconnect } = useSharedSession(connect, disconnect)

  // Mute is shared: muting from the dashboard has to stop the mic here too,
  // because whichever window is focused owns it.
  useEffect(subscribeMicMuted, [])

  const sharedConnectRef = useRef(sharedConnect)
  sharedConnectRef.current = sharedConnect

  // Listen for "Hey Yuri" only while disconnected. On detection: chime, surface
  // this tray window, then open the (shared) session.
  useWakeWord(wakeWordEnabled && status === 'disconnected', daemonPort, () => {
    playWakeUpChime()
    ;(window as any).yuri?.showMiniWindow?.()
    sharedConnectRef.current()
  })

  let displayState: DisplayState = 'disconnected'
  if (status === 'connecting') displayState = 'connecting'
  else if (status === 'connected') displayState = daemonState === 'speaking' ? 'speaking' : 'listening'

  const connected = displayState !== 'disconnected'
  const label = trayLabel({ display: displayState, muted, busyTools, error })

  // She said something last unless the user has since spoken — the tray has
  // room for exactly one line, so it shows whichever is current.
  const quote = userTranscript || yuriTranscript
  const quoteIsHers = !userTranscript && !!yuriTranscript

  return (
    <div className="mini">
      <header className="mini-head">
        <span className="wordmark" style={{ fontSize: 15 }}>YURI</span>
        <button
          type="button"
          className="vmute"
          onClick={() => (window as any).yuri?.openFullDashboard?.()}
          title="Open the full dashboard"
        >
          <Icon name="external" size={12} /> Full
        </button>
      </header>

      <div className="mini-orb">
        <Avatar mode="mini" />
      </div>

      <div className="mini-state">
        <span className="mini-label" data-tone={label.tone}>
          {label.text}
        </span>

        {!connected && wakeWordEnabled && (
          <span className="mini-quote">
            {wakeWordStatus === 'listening' && 'Say "Hey Yuri"'}
            {wakeWordStatus === 'loading' && 'Arming the mic…'}
            {wakeWordStatus === 'error' && 'Wake word offline'}
            {wakeWordStatus === 'idle' && 'Standing by'}
          </span>
        )}

        {connected && quote && (
          <span className={`mini-quote ${quoteIsHers ? 'her' : ''}`}>{quote}</span>
        )}
      </div>

      <div className="mini-actions">
        <button
          type="button"
          className="vmute"
          onClick={() => (connected ? sharedDisconnect() : sharedConnect())}
          aria-label={connected ? 'Disconnect voice' : 'Connect voice'}
        >
          {connected ? 'Sleep' : 'Wake'}
        </button>

        {/* The tray is where the user is most likely to be when they want to go
            quiet in a hurry, so mute lives here too — and it is the only way
            back once she cannot hear the command. */}
        {connected && (
          <button
            type="button"
            className="vmute"
            onClick={() => toggleMicMutedShared()}
            aria-pressed={muted}
            aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
          >
            <Icon name={muted ? 'mic-off' : 'mic'} size={12} />
            {muted ? 'Unmute' : 'Mute'}
          </button>
        )}
      </div>

      <div className="mini-wave">
        <div className="wavebox">
          <Waveform />
        </div>
      </div>

      <MacPermissionCard
        onDismiss={(kind) => daemon.sendRawJSON({ type: 'mac_permission_dismiss', kind })}
      />
    </div>
  )
}
