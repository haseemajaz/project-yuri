import { Sparkles } from 'lucide-react'
import { motion, AnimatePresence } from 'motion/react'
import type { MCPServerInfo } from '../../../stores/mcp-servers'

interface MCPServersWidgetProps {
  servers: MCPServerInfo[]
  mcpRefreshServers: boolean
  onReload: () => void
}

export default function MCPServersWidget({ servers, mcpRefreshServers, onReload }: MCPServersWidgetProps) {
  return (
    <div className="bg-white/[0.02] backdrop-blur-xl border border-white/5 p-4 rounded-2xl flex-[2] flex flex-col overflow-hidden shadow-lg">
      <div className="flex items-center justify-between pb-2 border-b border-white/5 mb-3">
        <h3 className="text-xs font-black tracking-widest uppercase text-white/70 flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 text-cyan-400" />
          MCP Servers
        </h3>
        <div className="flex items-center gap-1.5">
          <button
            onClick={onReload}
            className="p-1.5 rounded-xl bg-white/5 border border-white/5 hover:bg-cyan-500/10 hover:border-cyan-500/20 text-white/50 hover:text-cyan-400 transition-all"
            title="Reload MCP servers from config"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
          </button>
          <span className="text-[8px] border border-white/10 text-white/40 px-1.5 py-0.5 rounded-full font-mono font-bold uppercase">
            {mcpRefreshServers ? 'Connected' : 'Offline'}
          </span>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-2 scrollbar-thin">
        {servers.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center p-4 bg-black/20 rounded-xl border border-dashed border-white/5">
            <Sparkles className="w-7 h-7 text-white/10 mb-1" />
            <p className="text-xs text-white/40 font-bold">No MCP servers connected.</p>
            <p className="text-[9px] text-white/30 max-w-[200px] font-mono mt-1">
              Configure servers in Settings to give Yuri access to external tools.
            </p>
          </div>
        ) : (
          <AnimatePresence initial={false}>
            {servers.map((sv) => (
              <motion.div
                key={sv.name}
                initial={{ opacity: 0, y: -5 }}
                animate={{ opacity: 1, y: 0 }}
                className="p-2.5 bg-black/20 rounded-xl border border-white/[0.03] font-mono text-[10px]"
              >
                <div className="flex items-center justify-between gap-1.5 mb-1">
                  <div className="flex items-center gap-1 min-w-0">
                    <span className={`w-2 h-2 rounded-full flex-shrink-0 ${
                      sv.status === 'connected' ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.6)]' :
                      sv.status === 'connecting' ? 'bg-amber-400 animate-pulse' :
                      sv.status === 'error' ? 'bg-rose-400' :
                      'bg-slate-600'
                    }`} />
                    <p className="font-black text-white/80 truncate">{sv.name}</p>
                  </div>
                  <span className="text-[8px] text-white/30 uppercase">{sv.transport}</span>
                </div>
                <p className="text-[9px] text-white/40 truncate">
                  {sv.tools.length > 0
                    ? `${sv.tools.length} tool${sv.tools.length !== 1 ? 's' : ''}: ${sv.tools.map((t) => t.name).join(', ')}`
                    : sv.status === 'connected' ? 'No tools exposed' : sv.status === 'error' ? `Error: ${sv.error || 'Unknown'}` : sv.status}
                </p>
              </motion.div>
            ))}
          </AnimatePresence>
        )}
      </div>
    </div>
  )
}