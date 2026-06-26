import { motion, AnimatePresence } from 'motion/react'
import { Settings, X } from 'lucide-react'
import { DisplayState } from '../../../stores/connection'
import type { MemoryItem } from '../../../stores/memory'
import type { MCPServerInfo } from '../../../stores/mcp-servers'
import VoiceSelector from './VoiceSelector'
import AudioFilters from './AudioFilters'
import WakeWordSettings from './WakeWordSettings'
import EngagementSettings from './EngagementSettings'
import type { EngagementConfig } from '../../../stores/engagement'
import MCPServersConfig from './MCPServersConfig'
import MemoryManager from './MemoryManager'
import ProjectDirsConfig from './ProjectDirsConfig'

interface SettingsModalProps {
  isOpen: boolean
  onClose: () => void
  selectedVoice: string
  onVoiceSelect: (voice: string) => void
  displayState: DisplayState
  micFilterEcho: boolean
  micFilterNoise: boolean
  micFilterGain: boolean
  onToggleEcho: (val: boolean) => void
  onToggleNoise: (val: boolean) => void
  onToggleGain: (val: boolean) => void
  wakeWordEnabled: boolean
  onToggleWakeWord: (val: boolean) => void
  wakeWordStatus: 'idle' | 'loading' | 'listening' | 'error'
  wakeWordError: string | null
  memories: MemoryItem[]
  onMemoryAdd: (item: { key: string; value: string; timestamp: string }) => void
  onMemoryDelete: (key: string) => void
  onMemoryPurge: () => void
  mcpServers: MCPServerInfo[]
  onMcpAddServer: (config: Record<string, unknown>) => void
  onMcpRestartServer: (name: string) => void
  onMcpRemoveServer: (name: string) => void
  projectDirs: string[]
  onUpdateProjectDirs: (dirs: string[]) => void
  engagementConfig: EngagementConfig
  onUpdateEngagement: (config: EngagementConfig) => void
}

export default function SettingsModal({
  isOpen, onClose,
  selectedVoice, onVoiceSelect, displayState,
  micFilterEcho, micFilterNoise, micFilterGain,
  onToggleEcho, onToggleNoise, onToggleGain,
  wakeWordEnabled, onToggleWakeWord,
  wakeWordStatus, wakeWordError,
  memories, onMemoryAdd, onMemoryDelete, onMemoryPurge,
  mcpServers, onMcpAddServer, onMcpRestartServer, onMcpRemoveServer,
  projectDirs, onUpdateProjectDirs,
  engagementConfig, onUpdateEngagement,
}: SettingsModalProps) {
  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/75 backdrop-blur-md"
          />
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ type: 'spring', damping: 25, stiffness: 220 }}
            className="relative z-10 w-full max-w-md bg-[#07070a] border-l border-white/5 p-6 md:p-8 flex flex-col h-full overflow-hidden shadow-2xl text-white font-sans"
          >
            <div className="flex items-center justify-between pb-4 border-b border-white/5">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-lg bg-cyan-400/10 border border-cyan-400/20 text-cyan-400">
                  <Settings className="w-4.5 h-4.5" />
                </div>
                <div>
                  <h2 className="text-sm font-black uppercase tracking-widest text-slate-100">YURI LIVE PREFERENCES</h2>
                  <p className="text-[9px] text-white/40 tracking-wider font-mono">Profile & persistent memory filters</p>
                </div>
              </div>
              <button onClick={onClose} className="p-1.5 rounded-xl hover:bg-white/5 text-white/50 hover:text-white transition-all">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto my-6 pr-2 flex flex-col gap-6 scrollbar-thin">
              <VoiceSelector
                selectedVoice={selectedVoice}
                onSelect={onVoiceSelect}
                isConnected={displayState !== 'disconnected'}
              />
              <AudioFilters
                micFilterEcho={micFilterEcho}
                micFilterNoise={micFilterNoise}
                micFilterGain={micFilterGain}
                onToggleEcho={onToggleEcho}
                onToggleNoise={onToggleNoise}
                onToggleGain={onToggleGain}
              />
              <WakeWordSettings
                wakeWordEnabled={wakeWordEnabled}
                onToggle={onToggleWakeWord}
                status={wakeWordStatus}
                error={wakeWordError}
              />
              <EngagementSettings
                config={engagementConfig}
                onUpdate={onUpdateEngagement}
              />
              <ProjectDirsConfig
                dirs={projectDirs}
                onUpdate={onUpdateProjectDirs}
              />
              <MCPServersConfig
                servers={mcpServers}
                onAddServer={onMcpAddServer}
                onRestartServer={onMcpRestartServer}
                onRemoveServer={onMcpRemoveServer}
              />
              <MemoryManager
                memories={memories}
                onAdd={onMemoryAdd}
                onDelete={onMemoryDelete}
                onPurge={onMemoryPurge}
              />
            </div>

            <button
              onClick={onClose}
              className="w-full py-2.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-2xl text-xs font-black uppercase tracking-widest text-white transition-all text-center cursor-pointer"
            >
              Close Configurations Panel
            </button>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  )
}