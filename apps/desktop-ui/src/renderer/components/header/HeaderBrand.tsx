import { DisplayState } from '../../stores/connection'
import { StateIndicator } from '../core'

interface HeaderBrandProps {
  displayState: DisplayState
  screenSharingActive: boolean
  selectedVoice: string
  memoriesCount: number
}

export default function HeaderBrand({ displayState, screenSharingActive, selectedVoice, memoriesCount }: HeaderBrandProps) {
  return (
    <div className="flex items-center gap-3">
      <div className="w-9 h-9 rounded-xl border border-white/10 flex items-center justify-center backdrop-blur bg-white/5">
        <StateIndicator displayState={displayState} />
      </div>
      <div>
        <h1 className="text-sm md:text-base font-black tracking-widest uppercase text-white">
          YURI <span className="font-thin text-[11px] opacity-50">3.1</span>
        </h1>
        <p className="text-[9px] uppercase tracking-wider font-mono flex items-center gap-1.5">
          <span className={displayState === 'disconnected' ? 'text-white/30' : 'text-cyan-400'}>
            {displayState === 'disconnected' ? 'DORMANT' : 'STREAM ACTIVE'}
          </span>
          {screenSharingActive && (
            <span className="flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/25">
              <span className="w-1 h-1 rounded-full bg-emerald-400 animate-ping" />
              <span className="text-emerald-400 text-[7px] font-black tracking-widest uppercase">SCREEN</span>
            </span>
          )}
        </p>
      </div>
    </div>
  )
}