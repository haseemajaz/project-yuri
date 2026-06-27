import { Database } from 'lucide-react'
import { motion, AnimatePresence } from 'motion/react'
import type { MemoryItem } from '../../../stores/memory'

interface PersistentMemoryWidgetProps {
  memories: MemoryItem[]
}

export default function PersistentMemoryWidget({ memories }: PersistentMemoryWidgetProps) {
  // Show newest first (the store keeps them in insertion/oldest-first order).
  const ordered = [...memories].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
  )
  return (
    <div className="bg-white/[0.02] backdrop-blur-xl border border-white/5 p-4 rounded-2xl flex-1 flex flex-col overflow-hidden shadow-lg">
      <div className="flex items-center justify-between pb-2 border-b border-white/5 mb-3">
        <h3 className="text-xs font-black tracking-widest uppercase text-white/70 flex items-center gap-1.5">
          <Database className="w-4 h-4 text-purple-400" />
          Persistent Memory ({memories.length})
        </h3>
      </div>
      <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-2 scrollbar-thin">
        {memories.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-4 bg-black/20 rounded-xl border border-dashed border-white/5">
            <Database className="w-7 h-7 text-white/10 mb-1" />
            <p className="text-xs text-white/40 font-bold">Memory is empty.</p>
            <p className="text-[9px] text-white/30 max-w-[200px] font-mono mt-1">
              Yuri saves facts, tasks, and background jobs here automatically.
            </p>
          </div>
        ) : (
          <AnimatePresence initial={false}>
            {ordered.map((m) => (
              <motion.div
                key={m.key}
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                className="p-2.5 rounded-xl border bg-black/20 border-white/5 flex flex-col gap-1.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[9px] font-mono uppercase tracking-wider text-purple-400 bg-purple-400/10 px-1.5 py-0.5 rounded">
                    {m.key}
                  </span>
                  <span className="text-[8px] text-white/30">
                    {new Date(m.timestamp).toLocaleDateString()}
                  </span>
                </div>
                <p className="text-xs text-white/80 leading-snug">{m.value}</p>
              </motion.div>
            ))}
          </AnimatePresence>
        )}
      </div>
    </div>
  )
}