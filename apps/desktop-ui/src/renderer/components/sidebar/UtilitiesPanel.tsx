import { ClockWidget, ScreenSightWidget, PersistentMemoryWidget } from './utilities'
import type { MemoryItem } from '../../stores/memory'

interface UtilitiesPanelProps {
  currentTime: Date
  screenSharingActive: boolean
  screenAnalysisPaused: boolean
  visionProcessing: boolean
  screenShareError: string | null
  daemonState: string
  memories: MemoryItem[]
  onStartScreenShare: () => void
  onStopScreenShare: () => void
  onToggleScreenPause: () => void
  show: boolean
}

export default function UtilitiesPanel({
  currentTime,
  screenSharingActive,
  screenAnalysisPaused,
  visionProcessing,
  screenShareError,
  daemonState,
  memories,
  onStartScreenShare,
  onStopScreenShare,
  onToggleScreenPause,
  show,
}: UtilitiesPanelProps) {
  return (
    <section className={`lg:col-span-3 flex flex-col gap-4 h-full overflow-hidden ${show ? 'flex' : 'hidden lg:flex'}`}>
      <ClockWidget currentTime={currentTime} />
      <ScreenSightWidget
        screenSharingActive={screenSharingActive}
        screenAnalysisPaused={screenAnalysisPaused}
        visionProcessing={visionProcessing}
        daemonState={daemonState}
        screenShareError={screenShareError}
        onStartShare={onStartScreenShare}
        onStopShare={onStopScreenShare}
        onTogglePause={onToggleScreenPause}
      />
      <PersistentMemoryWidget memories={memories} />
    </section>
  )
}