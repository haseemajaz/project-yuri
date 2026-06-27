import { motion } from 'motion/react'
import { Activity, MessageSquare, Settings, LogOut, Gauge, Cpu } from 'lucide-react'
import { DisplayState } from '../../stores/connection'

interface HeaderActionsProps {
  displayState: DisplayState
  onDisconnect: () => void
  onChatClick: () => void
  onActivityClick: () => void
  onUsageClick: () => void
  onModelsClick: () => void
  onSettingsClick: () => void
}

export default function HeaderActions({ displayState, onDisconnect, onChatClick, onActivityClick, onUsageClick, onModelsClick, onSettingsClick }: HeaderActionsProps) {
  return (
    <div className="flex items-center gap-2">
      {displayState !== 'disconnected' && (
        <motion.button
          onClick={onDisconnect}
          whileTap={{ scale: 0.95 }}
          className="text-[11px] bg-rose-500/10 text-rose-400 hover:bg-rose-500 hover:text-white border border-rose-500/15 px-3 py-1.5 rounded-xl flex items-center gap-1.5 font-bold transition-all"
        >
          <LogOut className="w-3 h-3" /> Cut Feed
        </motion.button>
      )}
      <button
        onClick={onChatClick}
        aria-label="Conversation history"
        className="p-2 rounded-xl bg-white/5 border border-white/5 hover:bg-white/10 text-white/60 hover:text-white transition-all cursor-pointer"
      >
        <MessageSquare className="w-4 h-4" />
      </button>
      <button
        onClick={onActivityClick}
        aria-label="Activity log"
        className="p-2 rounded-xl bg-white/5 border border-white/5 hover:bg-white/10 text-white/60 hover:text-white transition-all cursor-pointer"
      >
        <Activity className="w-4 h-4" />
      </button>
      <button
        onClick={onUsageClick}
        aria-label="Model usage"
        className="p-2 rounded-xl bg-white/5 border border-white/5 hover:bg-white/10 text-white/60 hover:text-white transition-all cursor-pointer"
      >
        <Gauge className="w-4 h-4" />
      </button>
      <button
        onClick={onModelsClick}
        aria-label="Models & provider"
        className="p-2 rounded-xl bg-white/5 border border-white/5 hover:bg-white/10 text-white/60 hover:text-white transition-all cursor-pointer"
      >
        <Cpu className="w-4 h-4" />
      </button>
      <button
        onClick={onSettingsClick}
        className="p-2 rounded-xl bg-white/5 border border-white/5 hover:bg-white/10 text-white/60 hover:text-white transition-all cursor-pointer"
      >
        <Settings className="w-4 h-4" />
      </button>
    </div>
  )
}