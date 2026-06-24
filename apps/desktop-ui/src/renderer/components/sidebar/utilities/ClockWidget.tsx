import { Calendar } from 'lucide-react'

interface ClockWidgetProps {
  currentTime: Date
}

export default function ClockWidget({ currentTime }: ClockWidgetProps) {
  return (
    <div className="bg-white/[0.02] backdrop-blur-xl border border-white/5 p-4 rounded-2xl flex items-center justify-between shadow-lg">
      <div className="flex items-center gap-2.5">
        <div className="p-2 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-400">
          <Calendar className="w-4.5 h-4.5" />
        </div>
        <div>
          <p className="text-[10px] text-white/40 font-mono">Sync Clock</p>
          <p className="text-xs font-bold text-white/80">Local Browser Time</p>
        </div>
      </div>
      <div className="text-right">
        <p className="text-lg font-black text-cyan-400 font-mono tracking-wider">
          {currentTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
        </p>
        <p className="text-[9px] text-white/30 font-mono mt-0.5">
          {currentTime.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
        </p>
      </div>
    </div>
  )
}