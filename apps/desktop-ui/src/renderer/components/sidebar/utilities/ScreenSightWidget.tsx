import { Monitor, MonitorOff, Eye, Video, VideoOff, Play, Pause, AlertTriangle } from 'lucide-react'

interface ScreenSightWidgetProps {
  screenSharingActive: boolean
  screenAnalysisPaused: boolean
  visionProcessing: boolean
  daemonState: string
  screenShareError?: string | null
  onStartShare: () => void
  onStopShare: () => void
  onTogglePause: () => void
}

export default function ScreenSightWidget({
  screenSharingActive,
  screenAnalysisPaused,
  visionProcessing,
  daemonState,
  screenShareError,
  onStartShare,
  onStopShare,
  onTogglePause,
}: ScreenSightWidgetProps) {
  return (
    <div className="bg-white/[0.02] backdrop-blur-xl border border-white/5 p-4 rounded-2xl flex flex-col gap-3 shadow-lg relative overflow-hidden">
      {visionProcessing && (
        <div className="absolute inset-x-0 top-0 h-[1.5px] bg-gradient-to-r from-transparent via-cyan-400 to-transparent animate-pulse" />
      )}
      <div className="flex items-center justify-between pb-1 border-b border-white/5">
        <h3 className="text-xs font-black tracking-widest uppercase text-white/70 flex items-center gap-1.5">
          <Monitor className={`w-4 h-4 ${screenSharingActive ? 'text-emerald-400 animate-pulse' : 'text-white/40'}`} />
          SCREEN SIGHT
        </h3>
        {screenSharingActive ? (
          <span className={`text-[8px] font-mono px-2 py-0.5 rounded-full font-black border uppercase tracking-wider flex items-center gap-1 ${
            screenAnalysisPaused
              ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
              : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20 shadow-[0_0_8px_rgba(16,185,129,0.15)] animate-pulse'
          }`}>
            <span className={`w-1 h-1 rounded-full ${screenAnalysisPaused ? 'bg-amber-400 animate-ping' : 'bg-emerald-400 animate-ping'}`} />
            {screenAnalysisPaused ? 'PAUSED' : 'ACTIVE'}
          </span>
        ) : (
          <span className="text-[8px] font-mono px-2 py-0.5 rounded-full font-black border border-white/10 uppercase tracking-wider text-white/30">
            OFFLINE
          </span>
        )}
      </div>
      <div className="bg-black/30 rounded-xl p-3 border border-white/5 flex flex-col gap-1.5 relative">
        {screenSharingActive ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <p className="text-[10px] text-white/70 flex items-center gap-1 font-mono">
                <Eye className="w-3.5 h-3.5 text-cyan-400" />
                Yuri is seeing screen context
              </p>
              <span className="text-[9px] text-white/30 font-mono">
                {daemonState === 'listening' ? '1.6 FPS' : daemonState === 'speaking' ? '0.6 FPS' : '1 FPS'}
              </span>
            </div>
            <p className="text-[9.5px] text-white/40 leading-normal font-sans">
              {screenAnalysisPaused
                ? 'Screen streaming active, but visual brain is paused.'
                : 'Scanning changes. Ask: "Yuri, what am I looking at here?"'}
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-2.5 text-center">
            <MonitorOff className="w-7 h-7 text-white/15 mb-1" />
            <p className="text-[10px] text-white/40 font-bold">Eyes are closed.</p>
            <p className="text-[8.5px] text-white/20 mt-0.5 font-mono max-w-[170px]">
              Initiate screen sharing to give Yuri real-time sight.
            </p>
          </div>
        )}
      </div>
      {screenShareError && !screenSharingActive && (
        <div className="flex items-start gap-1.5 text-[9.5px] leading-normal bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-2">
          <AlertTriangle className="w-3 h-3 text-amber-400 flex-shrink-0 mt-0.5" />
          <span className="text-amber-300/90">{screenShareError}</span>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        {!screenSharingActive ? (
          <button
            onClick={onStartShare}
            className="col-span-2 text-[10px] uppercase tracking-wider font-extrabold py-2 px-3 rounded-xl bg-gradient-to-r from-emerald-500/20 to-teal-500/10 hover:from-emerald-500/30 hover:to-teal-500/20 border border-emerald-500/25 text-emerald-400 hover:text-emerald-300 transition-all flex items-center justify-center gap-1.5 shadow-md active:scale-95 cursor-pointer"
          >
            <Video className="w-3.5 h-3.5" /> Start Seeing
          </button>
        ) : (
          <>
            <button
              onClick={onTogglePause}
              className={`text-[10px] uppercase tracking-wider font-extrabold py-2 px-2.5 rounded-xl border transition-all flex items-center justify-center gap-1 bg-black/40 active:scale-95 cursor-pointer ${
                screenAnalysisPaused
                  ? 'bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border-amber-500/20'
                  : 'hover:bg-white/5 text-white/70 border-white/5'
              }`}
            >
              {screenAnalysisPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
              {screenAnalysisPaused ? 'Resume' : 'Pause'}
            </button>
            <button
              onClick={onStopShare}
              className="text-[10px] uppercase tracking-wider font-extrabold py-2 px-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/25 border border-rose-500/20 text-rose-400 hover:text-rose-300 transition-all flex items-center justify-center gap-1 active:scale-95 cursor-pointer"
            >
              <VideoOff className="w-3 h-3" /> Close
            </button>
          </>
        )}
      </div>
    </div>
  )
}