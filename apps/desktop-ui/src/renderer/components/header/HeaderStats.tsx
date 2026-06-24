interface HeaderStatsProps {
  selectedVoice: string
  memoriesCount: number
}

export default function HeaderStats({ selectedVoice, memoriesCount }: HeaderStatsProps) {
  return (
    <div className="hidden md:flex gap-6 text-[10px] uppercase tracking-wider text-white/30 font-mono">
      <div className="flex flex-col items-end">
        <span className="text-white/60 text-[8px]">PROFILE</span>
        <span className="text-purple-400 font-bold">{selectedVoice}</span>
      </div>
      <div className="flex flex-col items-end">
        <span className="text-white/60 text-[8px]">AMPLITUDE</span>
        <span className="text-cyan-400 font-bold">16-BIT</span>
      </div>
      <div className="flex flex-col items-end">
        <span className="text-white/60 text-[8px]">MEMORIES</span>
        <span className="text-slate-200 font-bold">{memoriesCount} LEARNED</span>
      </div>
    </div>
  )
}