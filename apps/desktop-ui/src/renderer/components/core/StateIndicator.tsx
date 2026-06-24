import { DisplayState } from '../../stores/connection'

interface StateIndicatorProps {
  displayState: DisplayState
  className?: string
}

export default function StateIndicator({ displayState, className = '' }: StateIndicatorProps) {
  const getIndicatorClass = () => {
    switch (displayState) {
      case 'listening':
      case 'watching':
        return 'bg-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.8)] animate-pulse'
      case 'speaking':
        return 'bg-purple-400 shadow-[0_0_10px_rgba(168,85,247,0.8)]'
      case 'connecting':
        return 'bg-amber-400 shadow-[0_0_10px_rgba(245,158,11,0.8)] animate-ping'
      default:
        return 'bg-slate-600'
    }
  }

  return (
    <div className={`w-2 h-2 rounded-full transition-all duration-500 ${getIndicatorClass()} ${className}`} />
  )
}