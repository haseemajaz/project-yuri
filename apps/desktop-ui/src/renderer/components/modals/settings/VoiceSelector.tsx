import { Volume2, Check } from 'lucide-react'

interface VoiceSelectorProps {
  selectedVoice: string
  onSelect: (voice: string) => void
  isConnected: boolean
}

const VOICES = [
  { name: 'Kore', desc: 'Warm, witty, and high-energy feminine voice (Default)' },
  { name: 'Fenrir', desc: 'Bold, strong, and highly confident masculine voice' },
  { name: 'Puck', desc: 'Energetically playful and fast-paced dynamic voice' },
  { name: 'Charon', desc: 'Calm, supportive, and emotionally rich female speaker' },
  { name: 'Zephyr', desc: 'Soft, breezy, and warm airy female speaker' },
]

export default function VoiceSelector({ selectedVoice, onSelect, isConnected }: VoiceSelectorProps) {
  return (
    <div className="flex flex-col gap-2.5">
      <label className="text-[10px] tracking-widest font-black uppercase text-white/50 flex items-center gap-1">
        <Volume2 className="w-3.5 h-3.5" /> Select Synthesizer Vocal Voice
      </label>
      {isConnected && (
        <div className="p-2.5 bg-yellow-400/5 border border-yellow-400/15 rounded-xl text-[9.5px] leading-relaxed text-yellow-300">
          Active session is streaming. Please restart/disconnect and connect again to activate the new vocal profile.
        </div>
      )}
      <div className="grid grid-cols-1 gap-2">
        {VOICES.map((v) => (
          <button
            key={v.name}
            onClick={() => onSelect(v.name)}
            className={`p-3 rounded-xl border text-left transition-all flex items-center justify-between ${
              selectedVoice === v.name
                ? 'bg-purple-500/15 border-purple-500/40 shadow'
                : 'bg-white/[0.01] border-white/5 hover:bg-white/5 hover:border-white/10'
            }`}
          >
            <div className="min-w-0">
              <p className={`text-xs font-black ${selectedVoice === v.name ? 'text-purple-300' : 'text-white/80'}`}>
                {v.name}
              </p>
              <p className="text-[9px] text-white/40 mt-0.5 truncate max-w-[280px]">{v.desc}</p>
            </div>
            {selectedVoice === v.name && (
              <Check className="w-4.5 h-4.5 text-purple-400 flex-shrink-0 ml-1" />
            )}
          </button>
        ))}
      </div>
    </div>
  )
}