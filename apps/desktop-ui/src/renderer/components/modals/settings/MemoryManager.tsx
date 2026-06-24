import { useState } from 'react'
import { Clock, Trash2, Trash, Plus } from 'lucide-react'
import type { MemoryItem } from '../../../stores/memory'

interface MemoryManagerProps {
  memories: MemoryItem[]
  onAdd: (item: { key: string; value: string; timestamp: string }) => void
  onDelete: (key: string) => void
  onPurge: () => void
}

export default function MemoryManager({ memories, onAdd, onDelete, onPurge }: MemoryManagerProps) {
  const [newKey, setNewKey] = useState('')
  const [newVal, setNewVal] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!newKey.trim() || !newVal.trim()) return
    onAdd({ key: newKey.trim(), value: newVal.trim(), timestamp: new Date().toISOString() })
    setNewKey('')
    setNewVal('')
    setMsg('Memory fact persisted safely.')
    setTimeout(() => setMsg(null), 3000)
  }

  return (
    <div className="flex flex-col gap-2.5 border-t border-white/5 pt-5">
      <div className="flex items-center justify-between">
        <span className="text-[10px] tracking-widest font-black uppercase text-white/50 flex items-center gap-1">
          <Clock className="w-3.5 h-3.5" /> Yuri Persistent Memories ({memories.length})
        </span>
        {memories.length > 0 && (
          <button
            onClick={() => { if (confirm('Are you sure you want to trigger memory format? This will wipe all learned user context.')) onPurge() }}
            className="text-[9px] text-rose-400 hover:text-rose-300 font-bold tracking-wider flex items-center gap-0.5 hover:underline"
          >
            <Trash2 className="w-3 h-3" /> WIPE ALL MEMORIES
          </button>
        )}
      </div>
      <p className="text-[9.5px] leading-relaxed text-white/40">
        Yuri retains learned facts across conversations in this local browser memory. When speaking, she automatically saves key variables, or you can supply custom keys below!
      </p>
      <form onSubmit={handleSubmit} className="bg-white/[0.01] border border-white/5 p-3 rounded-xl flex flex-col gap-2.5">
        <p className="text-[9.5px] uppercase tracking-wider font-bold text-slate-300">Set direct persistent fact</p>
        <div className="grid grid-cols-2 gap-2">
          <input
            type="text"
            placeholder="Memory key (e.g. userNickname)"
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
            className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-white/20 focus:outline-none focus:border-cyan-500 font-mono"
          />
          <input
            type="text"
            placeholder="Info (e.g. Ankur)"
            value={newVal}
            onChange={(e) => setNewVal(e.target.value)}
            className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-white/20 focus:outline-none focus:border-cyan-500"
          />
        </div>
        <button
          type="submit"
          className="w-full py-1.5 bg-cyan-500 hover:bg-cyan-400 text-black rounded-lg text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 shadow"
        >
          <Plus className="w-3.5 h-3.5" /> Seed Fact Memory
        </button>
        {msg && <p className="text-[9px] text-emerald-400 font-bold font-mono text-center mt-0.5">{msg}</p>}
      </form>
      <div className="flex flex-col gap-2 max-h-48 overflow-y-auto pr-1">
        {memories.length === 0 ? (
          <div className="p-4 bg-white/[0.01] border border-dashed border-white/5 rounded-xl text-center text-white/20 text-[10px] font-mono">
            Yuri has not learned any user specifics yet. Just speak to her! (She saves them using the "saveMemoryItem" tool call).
          </div>
        ) : (
          memories.map((m) => (
            <div
              key={m.key}
              className="flex items-center justify-between p-2.5 bg-black/40 border border-white/5 rounded-xl text-[10px]"
            >
              <div className="min-w-0 pr-2">
                <span className="font-semibold text-cyan-400 font-mono text-[9px] uppercase tracking-wider bg-cyan-400/10 px-1 py-0.5 rounded border border-cyan-400/20">
                  {m.key}
                </span>
                <p className="text-white/80 mt-1 font-sans break-all truncate max-w-[240px] text-xs">
                  {m.value}
                </p>
              </div>
              <button
                onClick={() => onDelete(m.key)}
                className="p-1 rounded bg-white/5 border border-white/5 hover:bg-rose-500/20 hover:text-rose-400 text-white/40 transition-all ml-1 flex-shrink-0"
              >
                <Trash className="w-3 h-3" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  )
}