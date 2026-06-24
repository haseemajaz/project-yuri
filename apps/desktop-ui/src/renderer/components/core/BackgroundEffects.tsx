import { DisplayState } from '../../stores/connection'

interface BackgroundEffectsProps {
  displayState: DisplayState
  isScreenActive: boolean
}

export default function BackgroundEffects({ displayState, isScreenActive }: BackgroundEffectsProps) {
  return (
    <div className="absolute inset-0 z-0 pointer-events-none">
      <div className="absolute top-[-10%] left-[-10%] w-[50%] h-[50%] bg-[#1d0e3b]/30 rounded-full blur-[120px]" />
      <div className="absolute bottom-[-10%] right-[-10%] w-[50%] h-[50%] bg-[#0a1435]/30 rounded-full blur-[120px]" />
      {(displayState === 'listening' || displayState === 'watching') && (
        <div className="absolute top-[25%] left-[25%] w-[50%] h-[50%] bg-cyan-500/5 rounded-full blur-[150px] animate-pulse" />
      )}
      {displayState === 'speaking' && (
        <div className="absolute top-[25%] left-[25%] w-[50%] h-[50%] bg-purple-500/10 rounded-full blur-[150px]" />
      )}
      <div
        className="absolute inset-0 z-[1] opacity-[0.02]"
        style={{
          backgroundImage:
            'linear-gradient(#fff 1px, transparent 1px), linear-gradient(90deg, #fff 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }}
      />
    </div>
  )
}