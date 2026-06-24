import { Volume2, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react'

interface WakeWordSettingsProps {
  wakeWordEnabled: boolean
  onToggle: (val: boolean) => void
  status: 'idle' | 'loading' | 'listening' | 'error'
  error: string | null
}

export default function WakeWordSettings({ wakeWordEnabled, onToggle, status, error }: WakeWordSettingsProps) {
  return (
    <div className="flex flex-col gap-2.5 border-t border-white/5 pt-5">
      <span className="text-[10px] tracking-widest font-black uppercase text-white/50 flex items-center gap-1">
        <Volume2 className="w-3.5 h-3.5 text-cyan-400" /> Voice Activation Standby
      </span>
      <div className="bg-white/[0.01] border border-white/5 p-3.5 rounded-xl flex flex-col gap-2">
        <label className="flex items-center justify-between text-xs cursor-pointer">
          <div className="min-w-0 pr-2">
            <span className="font-bold text-white/80">"Hey Yuri" Wake up trigger</span>
            <p className="text-[9px] text-white/40 leading-normal mt-0.5">
              When offline, Yuri listens in the background. Your machine only does a tiny
              energy check — a short clip is sent to your Yuri daemon to confirm the phrase,
              so it stays light on CPU. Just say "Hey Yuri" to wake her hands-free!
              (Requires Mic permission and the daemon running.)
            </p>
          </div>
          <input
            type="checkbox"
            checked={wakeWordEnabled}
            onChange={(e) => onToggle(e.target.checked)}
            className="accent-cyan-400 w-4.5 h-4.5 rounded cursor-pointer flex-shrink-0"
          />
        </label>

        {wakeWordEnabled && (
          <div className="flex items-start gap-1.5 text-[10px] leading-normal">
            {status === 'loading' && (
              <>
                <Loader2 className="w-3 h-3 text-cyan-400 animate-spin flex-shrink-0 mt-0.5" />
                <span className="text-white/60">Arming microphone…</span>
              </>
            )}
            {status === 'listening' && (
              <>
                <CheckCircle2 className="w-3 h-3 text-emerald-400 flex-shrink-0 mt-0.5" />
                <span className="text-emerald-300/80">Listening for "Hey Yuri".</span>
              </>
            )}
            {status === 'error' && (
              <>
                <AlertTriangle className="w-3 h-3 text-amber-400 flex-shrink-0 mt-0.5" />
                <span className="text-amber-300/80">{error ?? 'Wake word is not active.'}</span>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
