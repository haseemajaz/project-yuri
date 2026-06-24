import { Shield } from 'lucide-react'

interface AudioFiltersProps {
  micFilterEcho: boolean
  micFilterNoise: boolean
  micFilterGain: boolean
  onToggleEcho: (val: boolean) => void
  onToggleNoise: (val: boolean) => void
  onToggleGain: (val: boolean) => void
}

export default function AudioFilters({ micFilterEcho, micFilterNoise, micFilterGain, onToggleEcho, onToggleNoise, onToggleGain }: AudioFiltersProps) {
  return (
    <div className="flex flex-col gap-2.5 border-t border-white/5 pt-5">
      <span className="text-[10px] tracking-widest font-black uppercase text-white/50 flex items-center gap-1">
        <Shield className="w-3.5 h-3.5" /> Hardware Pipeline Filters
      </span>
      <div className="flex flex-col gap-2 bg-white/[0.01] border border-white/5 p-3.5 rounded-xl">
        <label className="flex items-center justify-between text-xs cursor-pointer">
          <div className="min-w-0">
            <span className="font-bold text-white/80">Echo Cancellation</span>
            <p className="text-[9px] text-white/40">Filters out returned speaker loops</p>
          </div>
          <input
            type="checkbox"
            checked={micFilterEcho}
            onChange={(e) => onToggleEcho(e.target.checked)}
            className="accent-cyan-400 w-4 h-4 rounded"
          />
        </label>
        <label className="flex items-center justify-between text-xs cursor-pointer border-t border-white/5 pt-2.5 mt-1">
          <div className="min-w-0">
            <span className="font-bold text-white/80">Noise Suppression</span>
            <p className="text-[9px] text-white/40">Filters steady state ambient hums & noise</p>
          </div>
          <input
            type="checkbox"
            checked={micFilterNoise}
            onChange={(e) => onToggleNoise(e.target.checked)}
            className="accent-cyan-400 w-4 h-4 rounded"
          />
        </label>
        <label className="flex items-center justify-between text-xs cursor-pointer border-t border-white/5 pt-2.5 mt-1">
          <div className="min-w-0">
            <span className="font-bold text-white/80">Auto Gain Control</span>
            <p className="text-[9px] text-white/40">Controls volume amplitude of the speaker microphone</p>
          </div>
          <input
            type="checkbox"
            checked={micFilterGain}
            onChange={(e) => onToggleGain(e.target.checked)}
            className="accent-cyan-400 w-4 h-4 rounded"
          />
        </label>
      </div>
    </div>
  )
}