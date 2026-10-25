import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { useAudioStore } from '../../stores/audio'
import { useConnectionStore, type DisplayState } from '../../stores/connection'
import { useMemoryGraphStore } from '../../stores/memoryGraph'
import { useToolsStore } from '../../stores/tools'
import { presenceLine } from '../../lib/voiceui'
import { homeLayout } from '../../lib/home/layout'
import HomeDeck from '../home/HomeDeck'
import InMotionCard from '../home/InMotionCard'
import LatelyCard from '../home/LatelyCard'
import QuickChips from '../home/QuickChips'
import DayDial from '../home/DayDial'

/**
 * Home: what sits around Yuri when nothing has taken the stage — today's cards
 * on the left, what is moving on the right, the day dial around her, and under
 * her her name, one line about right now and things to ask her.
 *
 * It fades and slides out rather than unmounting: she is a persistent presence,
 * and content that pops out of existence when a view opens reads as a page
 * change, which is the thing this shell exists not to be.
 */
interface HomeProps {
  away: boolean
  displayState: DisplayState
  screenSharing: boolean
  onSend: (msg: Record<string, unknown>) => void
  onSendText: (text: string) => void
}

/** The cards' times and the dial's hand move on this beat; nothing here needs seconds. */
const TICK_MS = 30_000

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(id)
  }, [])
  return now
}

/** The stage's size and the dock's height, kept current. */
function useStageBox(ref: RefObject<HTMLDivElement | null>) {
  const [box, setBox] = useState({ w: 0, h: 0, dockH: 0 })
  useEffect(() => {
    const el = ref.current
    const stage = el?.parentElement
    if (!el || !stage) return
    const dock = stage.querySelector<HTMLElement>('.dock')
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight, dockH: dock?.offsetHeight ?? 0 })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (dock) ro.observe(dock)
    return () => ro.disconnect()
  }, [ref])
  return box
}

export default function Home({ away, displayState, screenSharing, onSend, onSendText }: HomeProps) {
  const muted = useAudioStore((s) => s.micMuted)
  const wakeWordArmed = useAudioStore((s) => s.wakeWordEnabled)
  const error = useConnectionStore((s) => s.error)
  const memories = useMemoryGraphStore((s) => s.stats.memories + s.stats.notes)
  const busyTools = useToolsStore((s) => s.logs.filter((l) => l.status === 'pending').length)

  const sizer = useRef<HTMLDivElement>(null)
  const { w, h, dockH } = useStageBox(sizer)
  const now = useNow()
  const layout = homeLayout(w, h, dockH)

  const line = presenceLine({
    display: displayState, muted, busyTools, error,
    screenSharing, memories, wakeWordArmed,
  })

  // The ring and the note only make sense at home, where she is; in the corner
  // the mute button in the top strip is already right beside her.
  const showMute = muted && !away

  return (
    <>
      <div ref={sizer} className="homesizer" aria-hidden="true" />
      <span className="mutering" data-shown={showMute} aria-hidden="true" />

      <HomeDeck away={away} compact={layout.compact} now={now} onSend={onSend} />

      <DayDial
        away={away} hidden={layout.narrow} w={w} h={h} now={now}
        onSend={onSend} onSendText={onSendText}
      />

      <div
        className="naming" data-away={away} aria-hidden={away} inert={away}
        style={{ '--home-span': `${layout.span}px` } as CSSProperties}
      >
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
        {!layout.narrow && <QuickChips onSendText={onSendText} />}
      </div>

      {layout.rightMax !== null && (
        <section
          className="glance right" data-away={away} aria-hidden={away} inert={away} aria-label="In motion"
          style={{ maxHeight: layout.rightMax }}
        >
          <InMotionCard now={now} onSend={onSend} />
          <LatelyCard now={now} />
        </section>
      )}
    </>
  )
}
