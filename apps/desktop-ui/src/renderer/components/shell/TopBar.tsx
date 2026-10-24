import { useEffect, useState } from 'react'
import { useAudioStore } from '../../stores/audio'
import { useConnectionStore, type DisplayState } from '../../stores/connection'
import { toggleMicMutedShared } from '../../lib/mute'
import { orbCaption, pillTone } from '../../lib/voiceui'
import SpendPill from '../home/SpendPill'

/**
 * The stage's top strip: wordmark, the voice pill, mute, screen sight, clock.
 * pointer-events are off on the strip itself and back on for the controls, so
 * the transparent band between them never eats a click meant for the orb.
 */
function Clock() {
  const [now, setNow] = useState(() => new Date().toTimeString().slice(0, 8))
  useEffect(() => {
    const id = setInterval(() => setNow(new Date().toTimeString().slice(0, 8)), 1000)
    return () => clearInterval(id)
  }, [])
  return <span className="clock">{now}</span>
}

interface TopBarProps {
  displayState: DisplayState
  screenSharingActive: boolean
  onToggleConnection: () => void
  onToggleScreenShare: () => void
}

export default function TopBar({
  displayState, screenSharingActive, onToggleConnection, onToggleScreenShare,
}: TopBarProps) {
  const muted = useAudioStore((s) => s.micMuted)
  const error = useConnectionStore((s) => s.error)

  const connected = displayState !== 'disconnected'
  const caption = orbCaption(displayState, muted)

  return (
    <div className="top">
      <span className="wordmark">YURI<sup>OS</sup></span>

      <div className="top-mid">
        <button
          type="button"
          className="vpill"
          data-voice={pillTone(displayState, muted)}
          onClick={onToggleConnection}
          // The pill both connects and disconnects, so its name has to say
          // which — "Voice" alone leaves the user guessing what a click does.
          aria-label={connected ? 'Disconnect voice' : 'Connect voice'}
        >
          <span className="dot" aria-hidden="true" />
          <span>{connected ? caption : 'Connect voice'}</span>
        </button>

        {/* A failed connect used to be invisible. It is shown beside the pill,
            which is where the user just clicked. */}
        {!connected && error && <span className="dim-line" role="status">{error}</span>}

        {/* Mute only exists while there is a session to mute. A control that
            cannot do anything is not rendered. */}
        {connected && (
          <button
            type="button"
            className="vmute"
            onClick={() => toggleMicMutedShared()}
            aria-pressed={muted}
            aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
            title={muted
              ? 'Your mic is muted — Yuri cannot hear you. Click to unmute.'
              : 'Stop sending your microphone to Yuri'}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              {muted ? (
                <><path d="M3 3l18 18" /><path d="M9.5 5.5A2.5 2.5 0 0 1 14.5 6v4.3M9.5 9.6V12a2.5 2.5 0 0 0 3.8 2.1" /><path d="M5.5 11.5a6.5 6.5 0 0 0 9.6 5.7M18.5 11.5v.6a6.5 6.5 0 0 1-.5 2.4" /><path d="M12 18.5V21" /></>
              ) : (
                <><rect x="9.5" y="3" width="5" height="11" rx="2.5" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" /><path d="M12 18v3" /></>
              )}
            </svg>
            {muted ? 'Unmute' : 'Mute'}
          </button>
        )}

        {connected && (
          <button
            type="button"
            className="vmute"
            onClick={onToggleScreenShare}
            aria-pressed={screenSharingActive}
            aria-label={screenSharingActive ? 'Stop sharing your screen' : 'Let Yuri see your screen'}
          >
            {screenSharingActive ? 'Stop sight' : 'Screen sight'}
          </button>
        )}
      </div>

      <SpendPill />

      <Clock />
    </div>
  )
}
