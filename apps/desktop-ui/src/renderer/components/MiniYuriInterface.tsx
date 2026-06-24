import { useState, useEffect, useRef } from 'react'
import { Mic, MicOff, Sparkles, ExternalLink, Ear, Loader2, AlertTriangle } from 'lucide-react'
import { motion, AnimatePresence } from 'motion/react'
import { useConnectionStore, type DisplayState } from '../stores/connection'
import { useConversationStore } from '../stores/conversation'
import { useAudioStore } from '../stores/audio'
import Waveform from './Waveform'
import { useDaemonSocket } from '../hooks/useDaemonSocket'
import { useWakeWord } from '../hooks/useWakeWord'
import { useWakeWordSync } from '../hooks/useWakeWordSync'
import { useSharedSession } from '../hooks/useSharedSession'
import { playWakeUpChime } from '../lib/chime'

export default function MiniYuriInterface() {
  const daemonPort = (window as any).yuri?.getDaemonPort ? (window as any).yuri.getDaemonPort() : 9600
  const { connect, disconnect, daemonState } = useDaemonSocket(daemonPort)
  const status = useConnectionStore((s) => s.status)
  const userTranscript = useConversationStore((s) => s.userTranscript)
  const yuriTranscript = useConversationStore((s) => s.yuriTranscript)

  const wakeWordEnabled = useAudioStore((s) => s.wakeWordEnabled)
  const wakeWordStatus = useAudioStore((s) => s.wakeWordStatus)

  // This (always-alive) window hosts the single wake-word listener; the dashboard
  // controls config. Keep both in sync.
  useWakeWordSync('host')

  // Share one live session with the dashboard (mirror state, route control).
  const { sharedConnect, sharedDisconnect } = useSharedSession(connect, disconnect)

  const sharedConnectRef = useRef(sharedConnect)
  sharedConnectRef.current = sharedConnect

  // Listen for "Hey Yuri" only while disconnected. On detection: chime, surface this
  // tray window, then open the (shared) session.
  useWakeWord(wakeWordEnabled && status === 'disconnected', daemonPort, () => {
    playWakeUpChime()
    ;(window as any).yuri?.showMiniWindow?.()
    sharedConnectRef.current()
  })

  const handleToggleClick = () => {
    if (status === 'disconnected') {
      sharedConnect()
    } else {
      sharedDisconnect()
    }
  }

  const openFullDashboard = () => {
    if ((window as any).yuri?.openFullDashboard) {
      (window as any).yuri.openFullDashboard()
    }
  }

  let displayState: DisplayState = 'disconnected'
  if (status === 'connecting') displayState = 'connecting'
  else if (daemonState === 'speaking') displayState = 'speaking'
  else if (daemonState === 'listening') displayState = 'listening'
  else displayState = 'disconnected'

  const getStateMeta = () => {
    switch (displayState) {
      case 'listening':
        return { label: 'LISTENING', colorClass: 'text-cyan-400', bgGlow: 'bg-cyan-500/10' }
      case 'speaking':
        return { label: 'SPEAKING', colorClass: 'text-purple-400', bgGlow: 'bg-purple-500/10' }
      case 'connecting':
        return { label: 'SYNCING...', colorClass: 'text-amber-400', bgGlow: 'bg-amber-500/5' }
      default:
        return { label: 'DORMANT', colorClass: 'text-slate-500', bgGlow: 'shadow-none' }
    }
  }

  const meta = getStateMeta()

  return (
    <div className="w-full h-screen flex flex-col items-center justify-between py-4 px-3 bg-[#0a0a0f] text-white font-sans overflow-hidden border border-white/10 rounded-2xl relative select-none">
      
      {/* Background Glow */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        <div className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-40 h-40 rounded-full blur-[80px] transition-all duration-1000 ${meta.bgGlow}`} />
      </div>

      <header className="w-full flex items-center justify-between px-2 relative z-10">
        <div>
          <h1 className="text-sm font-black tracking-widest text-white uppercase">YURI <span className="font-thin text-[9px] opacity-50">MINI</span></h1>
        </div>
        <button
          onClick={openFullDashboard}
          className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/50 hover:text-white transition-all flex items-center gap-1.5 text-[9px] uppercase font-bold tracking-widest cursor-pointer"
          title="Open Full Dashboard"
        >
          <ExternalLink className="w-3.5 h-3.5" /> Full
        </button>
      </header>

      <div className="flex-1 flex flex-col items-center justify-center w-full relative z-10 my-4">
        <div className="relative flex items-center justify-center mb-6">
          <div className="w-[120px] h-[120px] rounded-full p-[1px] bg-gradient-to-b from-white/15 to-transparent relative z-10">
            <motion.button
              onClick={handleToggleClick}
              className="w-full h-full rounded-full bg-[#0d0d12] flex flex-col items-center justify-center relative overflow-hidden cursor-pointer"
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.96 }}
            >
              <div className={`absolute inset-0 bg-gradient-to-tr transition-all duration-700 opacity-30 ${
                displayState === 'listening' ? 'from-cyan-500/20 to-blue-500/10' :
                displayState === 'speaking' ? 'from-purple-500/20 to-pink-500/10' :
                displayState === 'connecting' ? 'from-amber-500/20 to-rose-500/10' :
                'from-white/5 to-transparent'
              }`} />
              
              <div className="relative z-10 flex flex-col items-center justify-center">
                {displayState === 'disconnected' ? (
                  <MicOff className="w-7 h-7 text-white/30" />
                ) : displayState === 'connecting' ? (
                  <Sparkles className="w-7 h-7 text-amber-400 animate-spin" />
                ) : (
                  <Mic className={`w-7 h-7 ${displayState === 'listening' ? 'text-cyan-400 animate-pulse' : 'text-purple-400'}`} />
                )}
              </div>
              
              {displayState === 'speaking' && <div className="absolute inset-0 rounded-full border border-dashed border-purple-500/25 animate-spin" style={{ animationDuration: '6s' }} />}
              {displayState === 'listening' && <div className="absolute inset-[-2px] rounded-full border border-cyan-500/15 animate-ping" />}
            </motion.button>
          </div>
        </div>

        <div className="text-center px-4 w-full h-[60px] flex items-center justify-center flex-col">
          <p className={`text-[10px] font-mono tracking-widest font-black uppercase ${meta.colorClass} mb-2`}>
            {meta.label}
          </p>
          {displayState === 'disconnected' && wakeWordEnabled && (
            <div className="flex items-center justify-center gap-1 text-[9px] font-mono tracking-wider mb-1.5">
              {wakeWordStatus === 'listening' && (
                <span className="flex items-center gap-1 text-cyan-400/70">
                  <Ear className="w-2.5 h-2.5 animate-pulse" /> SAY "HEY YURI"
                </span>
              )}
              {wakeWordStatus === 'loading' && (
                <span className="flex items-center gap-1 text-white/40">
                  <Loader2 className="w-2.5 h-2.5 animate-spin" /> ARMING…
                </span>
              )}
              {wakeWordStatus === 'error' && (
                <span className="flex items-center gap-1 text-amber-400/70">
                  <AlertTriangle className="w-2.5 h-2.5" /> WAKE WORD OFFLINE
                </span>
              )}
            </div>
          )}
          <AnimatePresence mode="wait">
            {userTranscript && !yuriTranscript && (
              <motion.p key="ut" initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}} className="text-[10px] text-white/60 italic text-center line-clamp-2">
                "{userTranscript}"
              </motion.p>
            )}
            {yuriTranscript && (
              <motion.p key="yt" initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}} className="text-[11px] text-purple-300 italic text-center line-clamp-2">
                "{yuriTranscript}"
              </motion.p>
            )}
          </AnimatePresence>
        </div>
      </div>

      <div className="w-full px-2 h-12 flex-shrink-0 relative z-10">
        <Waveform />
      </div>
    </div>
  )
}
