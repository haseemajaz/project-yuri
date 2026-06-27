import { Users } from 'lucide-react'
import type { EngagementConfig } from '../../../stores/engagement'

interface EngagementSettingsProps {
  config: EngagementConfig
  onUpdate: (config: EngagementConfig) => void
}

/**
 * Controls how Yuri decides whether you're talking to her, and whether she
 * recognizes individual speakers. Round-trips to the daemon (persisted in
 * ~/.yuri/config.json).
 */
export default function EngagementSettings({ config, onUpdate }: EngagementSettingsProps) {
  const windowSec = Math.round(config.windowMs / 1000)

  return (
    <div className="flex flex-col gap-2.5 border-t border-white/5 pt-5">
      <span className="text-[10px] tracking-widest font-black uppercase text-white/50 flex items-center gap-1">
        <Users className="w-3.5 h-3.5 text-cyan-400" /> Engagement & Speaker Awareness
      </span>

      <div className="bg-white/[0.01] border border-white/5 p-3.5 rounded-xl flex flex-col gap-3.5">
        <label className="flex items-center justify-between text-xs cursor-pointer">
          <div className="min-w-0 pr-2">
            <span className="font-bold text-white/80">Wake-word / classifier gate</span>
            <p className="text-[9px] text-white/40 leading-normal mt-0.5">
              On: Yuri decides if you're talking to her (mode below). Off: <span className="text-cyan-300/80">open mic</span> —
              she replies to every utterance with no wake/classifier check. Faster and no gate quota, but she'll respond to all speech.
            </p>
          </div>
          <input
            type="checkbox"
            checked={config.gateEnabled}
            onChange={(e) => onUpdate({ ...config, gateEnabled: e.target.checked })}
            className="accent-cyan-400 w-4.5 h-4.5 rounded cursor-pointer flex-shrink-0"
          />
        </label>

        {config.gateEnabled && (
        <div className="flex flex-col gap-1.5">
          <span className="font-bold text-white/80 text-xs">Activation mode</span>
          <p className="text-[9px] text-white/40 leading-normal">
            How Yuri decides you're talking to her when she's idle.
          </p>
          <div className="grid grid-cols-2 gap-2 mt-0.5">
            <button
              onClick={() => onUpdate({ ...config, gateMode: 'classifier' })}
              className={`text-[10px] font-bold py-2 px-2 rounded-lg border transition-all text-center cursor-pointer ${
                config.gateMode === 'classifier'
                  ? 'bg-cyan-500/15 border-cyan-400/30 text-cyan-300'
                  : 'bg-black/20 border-white/5 text-white/50 hover:text-white/70'
              }`}
            >
              Always listening
              <span className="block text-[8px] font-normal text-white/35 mt-0.5">Smart, uses more API</span>
            </button>
            <button
              onClick={() => onUpdate({ ...config, gateMode: 'wakeword' })}
              className={`text-[10px] font-bold py-2 px-2 rounded-lg border transition-all text-center cursor-pointer ${
                config.gateMode === 'wakeword'
                  ? 'bg-cyan-500/15 border-cyan-400/30 text-cyan-300'
                  : 'bg-black/20 border-white/5 text-white/50 hover:text-white/70'
              }`}
            >
              "Hey Yuri" only
              <span className="block text-[8px] font-normal text-white/35 mt-0.5">Cheapest, say her name</span>
            </button>
          </div>
          {config.gateMode === 'wakeword' && (
            <p className="text-[9px] text-amber-300/70 leading-normal mt-0.5">
              Say "Hey Yuri" to start; she keeps answering follow-ups for the window below, then waits for her name again.
            </p>
          )}
        </div>
        )}

        <label className="flex items-center justify-between text-xs cursor-pointer">
          <div className="min-w-0 pr-2">
            <span className="font-bold text-white/80">Recognize speakers</span>
            <p className="text-[9px] text-white/40 leading-normal mt-0.5">
              Yuri builds a voiceprint per person and recognizes returning voices,
              keeping a profile for each. Disable to treat everyone as one user.
            </p>
          </div>
          <input
            type="checkbox"
            checked={config.speakerId.enabled}
            onChange={(e) => onUpdate({ ...config, speakerId: { ...config.speakerId, enabled: e.target.checked } })}
            className="accent-cyan-400 w-4.5 h-4.5 rounded cursor-pointer flex-shrink-0"
          />
        </label>

        <label className="flex items-center justify-between text-xs cursor-pointer">
          <div className="min-w-0 pr-2">
            <span className="font-bold text-white/80">Remember passive speech</span>
            <p className="text-[9px] text-white/40 leading-normal mt-0.5">
              Transcribe speech that isn't addressed to Yuri (e.g. you talking to
              someone else) for context. She never responds to it — only remembers.
            </p>
          </div>
          <input
            type="checkbox"
            checked={config.capturePassive}
            onChange={(e) => onUpdate({ ...config, capturePassive: e.target.checked })}
            className="accent-cyan-400 w-4.5 h-4.5 rounded cursor-pointer flex-shrink-0"
          />
        </label>

        {config.gateEnabled && (
        <label className="flex flex-col gap-1 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-white/80">Follow-up window</span>
            <span className="text-[10px] font-mono text-cyan-300/80">{windowSec}s</span>
          </div>
          <p className="text-[9px] text-white/40 leading-normal">
            After you address her, Yuri keeps answering follow-ups without a fresh
            "Yuri" for this long.
          </p>
          <input
            type="range"
            min={5}
            max={60}
            step={5}
            value={windowSec}
            onChange={(e) => onUpdate({ ...config, windowMs: Number(e.target.value) * 1000 })}
            className="accent-cyan-400 w-full cursor-pointer"
          />
        </label>
        )}
      </div>
    </div>
  )
}
