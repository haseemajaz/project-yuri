import { useState } from 'react'
import { Plus, Trash, Folder } from 'lucide-react'

interface ProjectDirsConfigProps {
  dirs: string[]
  onUpdate: (dirs: string[]) => void
}

export default function ProjectDirsConfig({ dirs, onUpdate }: ProjectDirsConfigProps) {
  const [formOpen, setFormOpen] = useState(false)
  const [newDir, setNewDir] = useState('')
  const [formMsg, setFormMsg] = useState<string | null>(null)

  const handleAdd = () => {
    const trimmed = newDir.trim()
    if (!trimmed) { setFormMsg('Path is required'); return }
    if (dirs.includes(trimmed)) { setFormMsg('Directory already added'); return }
    onUpdate([...dirs, trimmed])
    setNewDir('')
    setFormOpen(false)
    setFormMsg('Directory added — saved to config')
    setTimeout(() => setFormMsg(null), 3000)
  }

  const handleRemove = (dir: string) => {
    onUpdate(dirs.filter((d) => d !== dir))
  }

  return (
    <div className="flex flex-col gap-2.5 border-t border-white/5 pt-5">
      <div className="flex items-center justify-between">
        <span className="text-[10px] tracking-widest font-black uppercase text-white/50 flex items-center gap-1">
          <Folder className="w-3.5 h-3.5 text-violet-400" /> Project Directories ({dirs.length})
        </span>
        <button
          onClick={() => { setFormOpen(!formOpen); setFormMsg(null) }}
          className="text-[9px] text-violet-400 hover:text-violet-300 font-bold tracking-wider flex items-center gap-0.5"
        >
          <Plus className="w-3 h-3" /> {formOpen ? 'CLOSE' : 'ADD DIR'}
        </button>
      </div>
      <div className="flex flex-col gap-2 max-h-32 overflow-y-auto pr-1">
        {dirs.length === 0 ? (
          <div className="p-3 bg-white/[0.01] border border-dashed border-white/5 rounded-xl text-center text-white/20 text-[9px] font-mono">
            No project directories configured.
          </div>
        ) : (
          dirs.map((dir) => (
            <div key={dir} className="flex items-center justify-between p-2 bg-black/40 border border-white/5 rounded-xl text-[10px]">
              <div className="flex items-center gap-2 min-w-0">
                <Folder className="w-3 h-3 text-violet-400/60 flex-shrink-0" />
                <span className="font-mono text-white/80 truncate">{dir}</span>
              </div>
              <button
                onClick={() => handleRemove(dir)}
                className="p-1 rounded bg-white/5 border border-white/5 hover:bg-rose-500/20 hover:text-rose-400 text-white/40 transition-all flex-shrink-0"
                title="Remove"
              >
                <Trash className="w-3 h-3" />
              </button>
            </div>
          ))
        )}
      </div>
      {formOpen && (
        <div className="bg-white/[0.01] border border-white/5 p-3 rounded-xl flex flex-col gap-2.5">
          <p className="text-[9.5px] uppercase tracking-wider font-bold text-slate-300">Add Project Directory</p>
          <input
            type="text"
            placeholder="/Users/name/Projects or ~/Projects"
            value={newDir}
            onChange={(e) => setNewDir(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleAdd() }}
            className="bg-black/40 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-white/20 focus:outline-none focus:border-violet-500 font-mono"
          />
          <button
            onClick={handleAdd}
            className="py-1.5 bg-violet-500 hover:bg-violet-400 text-black rounded-lg text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 shadow"
          >
            <Plus className="w-3.5 h-3.5" /> Add Directory
          </button>
          {formMsg && <p className="text-[9px] text-emerald-400 font-bold font-mono text-center">{formMsg}</p>}
        </div>
      )}
    </div>
  )
}
