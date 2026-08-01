import { AlertCircle } from 'lucide-react'
import { DisplayState } from '../../stores/connection'
import { Orb } from './'
import { TranscriptDisplay } from './'
import { TaskComposer } from './'
import Waveform from '../Waveform'

interface CorePanelProps {
  displayState: DisplayState
  userTranscript: string
  yuriTranscript: string
  error: string | null
  wakeWordEnabled: boolean
  show: boolean
  onToggle: () => void
  onClearError: () => void
  onSendText: (text: string) => void
}

function getStateMeta(displayState: DisplayState) {
  switch (displayState) {
    case 'watching':
      return {
        label: 'YURI WATCHING SCREEN',
        colorClass: 'text-emerald-400 font-bold animate-pulse',
        bgGlow: 'bg-emerald-500/15 shadow-[0_0_80px_rgba(16,185,129,0.35)]',
      }
    case 'listening':
      return {
        label: 'LISTENING TO YOU',
        colorClass: 'text-cyan-400 font-bold',
        bgGlow: 'bg-cyan-500/10 shadow-[0_0_80px_rgba(6,182,212,0.3)]',
      }
    case 'speaking':
      return {
        label: 'YURI IS SPEAKING',
        colorClass: 'text-purple-400 font-bold',
        bgGlow: 'bg-purple-500/10 shadow-[0_0_80px_rgba(168,85,247,0.35)]',
      }
    case 'connecting':
      return {
        label: 'SYNCING LIVE CORE...',
        colorClass: 'text-amber-400 animate-pulse font-bold',
        bgGlow: 'bg-amber-500/5 shadow-[0_0_50px_rgba(245,158,11,0.2)]',
      }
    default:
      return {
        label: 'YURI DISCONNECTED',
        colorClass: 'text-slate-500 font-bold',
        bgGlow: 'shadow-none',
      }
  }
}

export default function CorePanel({
  displayState,
  userTranscript,
  yuriTranscript,
  error,
  wakeWordEnabled,
  show,
  onToggle,
  onClearError,
  onSendText,
}: CorePanelProps) {
  const meta = getStateMeta(displayState)

  return (
    <section className={`lg:col-span-6 flex flex-col items-center justify-between h-full overflow-hidden relative min-h-[360px] ${show ? 'flex' : 'hidden lg:flex'}`}>
      <div className="flex-1 flex flex-col items-center justify-center w-full relative">
        <div className="relative flex items-center justify-center">
          <div className="absolute w-[300px] h-[300px] md:w-[340px] md:h-[340px] rounded-full border border-white/[0.02] bg-transparent pointer-events-none" />
          <div className="absolute w-[240px] h-[240px] md:w-[275px] md:h-[275px] rounded-full border border-white/[0.04] bg-transparent shadow-[0_0_30px_rgba(244,63,94,0.01)] pointer-events-none" />
          <div className={`absolute w-48 h-48 md:w-56 md:h-56 rounded-full blur-3xl transition-all duration-1000 ${meta.bgGlow}`} />
          <Orb displayState={displayState} onClick={onToggle} />
        </div>

        <div className="text-center mt-6 z-10">
          <p className={`text-[11px] font-mono tracking-widest font-black uppercase ${meta.colorClass}`}>
            {meta.label}
          </p>
          <p className="text-[10px] text-white/30 font-sans mt-1 max-w-[340px] px-4">
            {displayState === 'disconnected'
              ? (wakeWordEnabled
                ? 'Voice standby active — say "Hey Yuri" to wake her up hands-free!'
                : 'Connect the local capture stream or tap the orb to speak with Yuri.')
              : displayState === 'watching'
                ? 'Observing your active screen layers... speak anytime.'
                : displayState === 'listening'
                  ? 'Go ahead, say something... she is listening.'
                  : displayState === 'speaking'
                    ? 'Receiving high quality return synthesizers...'
                    : 'Handshaking secure continuous WebSocket frames...'}
          </p>
        </div>

        {error && (
          <div className="absolute bottom-4 left-4 right-4 z-20 bg-rose-500/10 border border-rose-500/30 p-3 rounded-xl flex items-start gap-2.5 text-[11px] text-rose-300 font-mono shadow-md">
            <AlertCircle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
            <p className="flex-1 leading-normal">{error}</p>
            <button onClick={onClearError} className="text-rose-400 hover:text-rose-200 cursor-pointer">X</button>
          </div>
        )}
      </div>

      <TranscriptDisplay
        userTranscript={userTranscript}
        yuriTranscript={yuriTranscript}
        displayState={displayState}
      />

      <TaskComposer
        connected={displayState !== 'disconnected' && displayState !== 'connecting'}
        onSend={onSendText}
      />

      <div className="w-full px-2 h-16 md:h-20 mb-1 flex-shrink-0">
        <Waveform />
      </div>
    </section>
  )
}