import { motion } from 'motion/react'
import { Mic, MicOff, Sparkles } from 'lucide-react'
import { DisplayState } from '../../stores/connection'

interface OrbProps {
  displayState: DisplayState
  onClick: () => void
  size?: 'mini' | 'default'
  className?: string
}

const SIZE_CLASSES = {
  mini: 'w-[120px] h-[120px] md:w-[140px] md:h-[140px]',
  default: 'w-[160px] h-[160px] md:w-[185px] md:h-[185px]',
}

const ICON_SIZES = {
  mini: 'w-7 h-7',
  default: 'w-10 h-10',
}

const LABEL_SIZES = {
  mini: 'text-[7px]',
  default: 'text-[8px]',
}

export default function Orb({ displayState, onClick, size = 'default', className = '' }: OrbProps) {
  const sizeClass = SIZE_CLASSES[size]
  const iconSize = ICON_SIZES[size]
  const labelSize = LABEL_SIZES[size]

  const getGradient = () => {
    switch (displayState) {
      case 'watching':
        return 'from-emerald-500/25 to-teal-500/10'
      case 'listening':
        return 'from-cyan-500/20 to-blue-500/10'
      case 'speaking':
        return 'from-purple-500/20 to-pink-500/10'
      case 'connecting':
        return 'from-amber-500/20 to-rose-500/10'
      default:
        return 'from-white/5 to-transparent'
    }
  }

  const getIcon = () => {
    switch (displayState) {
      case 'disconnected':
        return <MicOff className={`${iconSize} text-white/30 transition-colors`} />
      case 'connecting':
        return <Sparkles className={`${iconSize} text-amber-400 animate-spin`} />
      case 'watching':
        return (
          <Mic
            className={`${iconSize} text-emerald-400 drop-shadow-[0_0_12px_rgba(16,185,129,0.7)] animate-pulse transition-all duration-500`}
          />
        )
      case 'listening':
        return (
          <Mic
            className={`${iconSize} text-cyan-400 drop-shadow-[0_0_12px_rgba(34,211,238,0.6)] animate-pulse transition-all duration-500`}
          />
        )
      case 'speaking':
        return (
          <Mic
            className={`${iconSize} text-purple-400 drop-shadow-[0_0_12px_rgba(168,85,247,0.6)] transition-all duration-500`}
          />
        )
      default:
        return <MicOff className={`${iconSize} text-white/30`} />
    }
  }

  const getLabel = () => {
    return displayState === 'disconnected' ? 'TAP TO STREAM' : 'STATE LIVE'
  }

  const getPingBorder = () => {
    switch (displayState) {
      case 'listening':
        return <div className="absolute inset-[-4px] rounded-full border border-cyan-500/15 animate-ping" />
      case 'watching':
        return <div className="absolute inset-[-4px] rounded-full border border-emerald-500/15 animate-ping" />
      case 'speaking':
        return (
          <div className="absolute inset-0 rounded-full border border-dashed border-purple-500/25 animate-spin" style={{ animationDuration: '9s' }} />
        )
      default:
        return null
    }
  }

  return (
    <div className={`${sizeClass} rounded-full p-[1px] bg-gradient-to-b from-white/15 to-transparent relative z-10 ${className}`}>
      <motion.button
        onClick={onClick}
        className="w-full h-full rounded-full bg-[#0a0a0f] flex flex-col items-center justify-center relative overflow-hidden cursor-pointer"
        whileHover={{ scale: 1.01 }}
        whileTap={{ scale: 0.96 }}
      >
        <div className={`absolute inset-0 bg-gradient-to-tr transition-all duration-700 opacity-30 ${getGradient()}`} />

        <div className="relative z-10 flex flex-col items-center justify-center">
          {getIcon()}
          <span className={`${labelSize} font-black font-mono tracking-widest text-white/40 mt-2.5`}>
            {getLabel()}
          </span>
        </div>

        {getPingBorder()}
      </motion.button>
    </div>
  )
}