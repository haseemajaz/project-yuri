import { Globe, Terminal, ExternalLink, Search, Bell, Clock, Shield, CheckCircle, Hourglass } from 'lucide-react'
import { motion, AnimatePresence } from 'motion/react'
import type { ToolCallLog } from '../../../stores/tools'

interface ToolInvocationsWidgetProps {
  logs: ToolCallLog[]
}

const TOOL_ICONS: Record<string, React.ReactNode> = {
  openWebsite: <ExternalLink className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />,
  searchWeb: <Search className="w-3.5 h-3.5 text-cyan-400 flex-shrink-0" />,
  setReminder: <Bell className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />,
  getTime: <Clock className="w-3.5 h-3.5 text-fuchsia-400 flex-shrink-0" />,
  saveMemoryItem: <Shield className="w-3.5 h-3.5 text-purple-400 flex-shrink-0" />,
}

export default function ToolInvocationsWidget({ logs }: ToolInvocationsWidgetProps) {
  return (
    <div className="bg-white/[0.02] backdrop-blur-xl border border-white/5 p-4 rounded-2xl flex-[3] flex flex-col overflow-hidden shadow-lg">
      <div className="flex items-center justify-between pb-2 border-b border-white/5 mb-3">
        <h3 className="text-xs font-black tracking-widest uppercase text-white/70 flex items-center gap-1.5">
          <Globe className="w-4 h-4 text-white/40" />
          Live Tool Invocations
        </h3>
        <span className="text-[8px] border border-white/10 text-white/40 px-1.5 py-0.5 rounded-full font-mono font-bold uppercase">
          Active Proxy
        </span>
      </div>
      <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-2.5 scrollbar-thin">
        {logs.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-4 bg-black/20 rounded-xl border border-dashed border-white/5">
            <Terminal className="w-7 h-7 text-white/10 mb-1" />
            <p className="text-xs text-white/40 font-bold">Waiting for tools...</p>
            <p className="text-[9px] text-white/30 max-w-[200px] font-mono mt-1">
              Ask: "Look up what is search engine optimization" or open a website URL.
            </p>
          </div>
        ) : (
          <AnimatePresence initial={false}>
            {logs.map((log) => (
              <motion.div
                key={log.id}
                initial={{ opacity: 0, y: -5 }}
                animate={{ opacity: 1, y: 0 }}
                className="p-2.5 bg-black/20 rounded-xl border border-white/[0.03] hover:bg-black/40 transition-all font-mono text-[10px]"
              >
                <div className="flex items-start justify-between gap-1.5 mb-1">
                  <div className="flex items-center gap-1 min-w-0">
                    {TOOL_ICONS[log.name] || <Terminal className="w-3.5 h-3.5 text-white/40 flex-shrink-0" />}
                    <p className="font-black text-white/80 truncate">{log.name}</p>
                  </div>
                  <span className="text-[8px] text-white/30 flex-shrink-0">
                    {new Date(log.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </span>
                </div>
                <p className="text-[9px] text-white/40 truncate bg-black/30 px-1 py-0.5 rounded">
                  {JSON.stringify(log.args)}
                </p>
                <div className="mt-1.5 flex justify-end">
                  {log.status === 'success' ? (
                    <span className="text-[8px] font-black text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-1 rounded flex items-center gap-0.5">
                      <CheckCircle className="w-2.5 h-2.5" /> Successful
                    </span>
                  ) : log.status === 'pending' ? (
                    <span className="text-[8px] font-black text-amber-400 bg-amber-500/10 border border-amber-500/20 px-1 rounded flex items-center gap-0.5">
                      <Hourglass className="w-2.5 h-2.5 animate-spin" /> Calling
                    </span>
                  ) : (
                    <span className="text-[8px] font-black text-rose-400 bg-rose-500/10 border border-rose-500/20 px-1 rounded">
                      Failed
                    </span>
                  )}
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
        )}
      </div>
    </div>
  )
}