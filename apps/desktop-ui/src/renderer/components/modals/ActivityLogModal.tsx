import { useMemo, useState } from 'react'
import GenericModal from '../overlays/GenericModal'
import { useActivityStore, type ActivityEvent, type ActivityKind } from '../../stores/activity'

const KIND_COLOR: Record<ActivityKind, string> = {
  tool: '#22d3ee', think: '#a78bfa', task: '#34d399', job: '#fbbf24', error: '#fb7185', mcp: '#60a5fa', system: '#94a3b8',
}
const FILTERS: Array<{ label: string; kinds: ActivityKind[] | null }> = [
  { label: 'ALL', kinds: null },
  { label: 'TOOLS', kinds: ['tool'] },
  { label: 'THINK', kinds: ['think'] },
  { label: 'TASKS', kinds: ['task'] },
  { label: 'JOBS', kinds: ['job'] },
  { label: 'ERRORS', kinds: ['error'] },
]

function rel(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 5) return 'now'
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.round(s / 60)}m`
  return `${Math.round(s / 3600)}h`
}

export default function ActivityLogModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const events = useActivityStore((s) => s.events)
  const clear = useActivityStore((s) => s.clear)
  const [filter, setFilter] = useState(0)
  const kinds = FILTERS[filter].kinds
  const rows = useMemo(
    () => [...events].reverse().filter((e) => !kinds || kinds.includes(e.kind)),
    [events, kinds],
  )
  return (
    <GenericModal isOpen={isOpen} onClose={onClose} title="ACTIVITY LOG">
      <div className="flex gap-1.5 mb-3 flex-wrap">
        {FILTERS.map((f, i) => (
          <button key={f.label} onClick={() => setFilter(i)}
            className={`text-[10px] tracking-widest px-2.5 py-1 rounded-lg border ${i === filter ? 'bg-cyan-500/15 text-cyan-400 border-cyan-500/30' : 'bg-white/5 text-white/50 border-transparent'}`}>
            {f.label}
          </button>
        ))}
        <button onClick={clear} className="ml-auto text-[10px] tracking-widest px-2.5 py-1 rounded-lg bg-white/5 text-white/50 hover:text-rose-400">CLEAR</button>
      </div>
      <div className="flex flex-col gap-1.5 max-h-[55vh] overflow-y-auto scrollbar-thin">
        {rows.length === 0 && <p className="text-white/30 text-xs font-mono py-8 text-center">No activity yet.</p>}
        {rows.map((e: ActivityEvent) => {
          const c = KIND_COLOR[e.kind]
          return (
            <div key={e.id} className="flex items-start gap-2.5 p-2 rounded-lg border" style={{ background: `${c}0d`, borderColor: `${c}26` }}>
              <span className="w-1.5 h-1.5 rounded-full mt-1.5 flex-shrink-0" style={{ background: c }} />
              <div className="flex-1 min-w-0">
                <div className="text-[12px] text-white/85 font-mono">{e.title}
                  <span className="ml-2 text-[9px] tracking-wider uppercase" style={{ color: c }}>{e.status}</span>
                </div>
                {e.detail && <div className="text-[11px] text-white/45 font-mono truncate">{e.detail}</div>}
              </div>
              <span className="text-[10px] text-white/30 font-mono whitespace-nowrap">{rel(e.ts)}</span>
            </div>
          )
        })}
      </div>
    </GenericModal>
  )
}
