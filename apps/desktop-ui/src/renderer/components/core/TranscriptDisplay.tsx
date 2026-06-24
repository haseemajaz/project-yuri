import { motion, AnimatePresence } from 'motion/react'
import { DisplayState } from '../../stores/connection'

interface TranscriptDisplayProps {
  userTranscript: string
  yuriTranscript: string
  displayState: DisplayState
  className?: string
}

export default function TranscriptDisplay({ userTranscript, yuriTranscript, displayState, className = '' }: TranscriptDisplayProps) {
  const isConnected = displayState !== 'disconnected'

  return (
    <div className={`w-full max-w-xl px-4 min-h-[75px] flex flex-col justify-center items-center text-center z-10 mb-2 ${className}`}>
      <AnimatePresence mode="wait">
        {isConnected && userTranscript && (
          <motion.div
            key="user-capt"
            initial={{ opacity: 0, y: 10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10 }}
            className="px-4 py-2 bg-white/5 backdrop-blur rounded-xl border border-white/5 shadow-md text-white/70 text-xs italic"
          >
            <span className="text-[8px] uppercase tracking-wider bg-cyan-500/20 text-cyan-400 border border-cyan-500/35 px-1.5 py-0.5 rounded-full font-mono mr-2.5 not-italic font-black">
              You
            </span>
            "{userTranscript}"
          </motion.div>
        )}

        {isConnected && yuriTranscript && !userTranscript && (
          <motion.div
            key="yuri-capt"
            initial={{ opacity: 0, y: 10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10 }}
            className="px-5 py-3 bg-purple-500/[0.02] backdrop-blur rounded-2xl border border-purple-500/10 shadow-[0_4px_25px_rgba(168,85,247,0.08)] text-white/90 text-sm italic font-light leading-snug"
          >
            <span className="text-[8px] uppercase tracking-wider bg-purple-500/20 text-purple-300 border border-purple-500/35 px-1.5 py-0.5 rounded-full font-mono mr-2.5 not-italic font-black">
              Yuri
            </span>
            "{yuriTranscript}"
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}