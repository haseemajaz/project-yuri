import { useAudioStore } from '../../stores/audio'
import { useConnectionStore, type DisplayState } from '../../stores/connection'
import { useMemoryGraphStore } from '../../stores/memoryGraph'
import { useToolsStore } from '../../stores/tools'
import { presenceLine } from '../../lib/voiceui'

/**
 * What sits under Yuri when nothing has taken the stage: her name, one line
 * about right now, and — while muted — the reason she has gone quiet.
 *
 * It fades and slides out rather than unmounting: she is a persistent presence,
 * and content that pops out of existence when a view opens reads as a page
 * change, which is the thing this shell exists not to be.
 */
interface HomeProps {
  away: boolean
  displayState: DisplayState
  screenSharing: boolean
}

export default function Home({ away, displayState, screenSharing }: HomeProps) {
  const muted = useAudioStore((s) => s.micMuted)
  const wakeWordArmed = useAudioStore((s) => s.wakeWordEnabled)
  const error = useConnectionStore((s) => s.error)
  const memories = useMemoryGraphStore((s) => s.stats.memories + s.stats.notes)
  const busyTools = useToolsStore((s) => s.logs.filter((l) => l.status === 'pending').length)

  const line = presenceLine({
    display: displayState, muted, busyTools, error,
    screenSharing, memories, wakeWordArmed,
  })

  // The ring and the note only make sense at home, where she is; in the corner
  // the mute button in the top strip is already right beside her.
  const showMute = muted && !away

  return (
    <>
      <span className="mutering" data-shown={showMute} aria-hidden="true" />

      <div className="naming" data-away={away} aria-hidden={away}>
        {/* Inside the naming stack, not floating above it: absolutely
            positioning this over her meant it collided with the wordmark the
            moment the presence line below wrapped to a second row.
            role="status" so a screen reader is told the moment she stops being
            able to hear — this is not decoration, it is the whole state. */}
        {showMute && (
          <div className="mutenote" role="status">
            Microphone muted — press Unmute above to let her hear you
          </div>
        )}
        <div className="sname">YURI</div>
        <div className="smeta">{line}</div>
      </div>

      <div className="hint" data-away={away} aria-hidden="true">
        Open anything — she steps aside and keeps watching.
      </div>
    </>
  )
}
