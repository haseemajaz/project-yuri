import { useMemo } from 'react'
import GenericModal from '../overlays/GenericModal'
import { useUsageStore, type ModelUsageEntry, type OmniRouteAccount } from '../../stores/usage'

const ROLE_LABEL: Record<string, string> = {
  wake: 'Wake-word',
  classifier: 'Classifier',
  memory: 'Memory',
  embeddings: 'Embeddings',
  voice: 'Voice (Live)',
  thinker: 'Thinker',
}

function rel(ts: number | null): string {
  if (!ts) return '—'
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 5) return 'now'
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  return `${Math.round(s / 3600)}h ago`
}

/** Colour for a usage bar by fraction consumed. */
function barColor(pct: number | null): string {
  if (pct === null) return '#94a3b8'
  if (pct >= 90) return '#fb7185'
  if (pct >= 70) return '#fbbf24'
  return '#34d399'
}

function statusColor(status: string): string {
  const s = status.toLowerCase()
  if (s === 'active') return '#34d399'
  if (s === 'banned' || s === 'error') return '#fb7185'
  return '#94a3b8'
}

function UsageRow({ e }: { e: ModelUsageEntry }) {
  const pct = e.limit ? Math.min(100, Math.round((e.requests / e.limit) * 100)) : null
  const color = barColor(pct)
  const label = e.role ? ROLE_LABEL[e.role] ?? e.role : e.model
  const remaining = e.limit !== null ? Math.max(0, e.limit - e.requests) : null
  return (
    <div className="p-2.5 rounded-lg border border-white/10 bg-white/[0.03]">
      <div className="flex items-baseline gap-2">
        <span className="text-[12px] text-white/85 font-mono">{label}</span>
        <span className="text-[10px] text-white/35 font-mono truncate">{e.provider}/{e.model}</span>
        <span className="ml-auto text-[12px] font-mono" style={{ color }}>
          {e.requests}{e.limit !== null ? ` / ${e.limit}` : ''}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 rounded-full bg-white/10 overflow-hidden">
        <div className="h-full rounded-full" style={{ width: `${pct ?? 0}%`, background: color }} />
      </div>
      <div className="mt-1.5 flex items-center gap-3 text-[10px] text-white/40 font-mono">
        {remaining !== null && <span>{remaining} left</span>}
        <span>{e.tokensIn + e.tokensOut} tok</span>
        {e.errors > 0 && <span className="text-rose-400">{e.errors} err</span>}
        <span className="ml-auto">{rel(e.lastUsedAt)}</span>
      </div>
    </div>
  )
}

function AccountChip({ a }: { a: OmniRouteAccount }) {
  const c = statusColor(a.status)
  return (
    <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border" style={{ borderColor: `${c}33`, background: `${c}0d` }}>
      <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: c }} />
      <span className="text-[11px] text-white/70 font-mono truncate max-w-[180px]">{a.name || a.provider}</span>
      <span className="text-[9px] uppercase tracking-wider" style={{ color: c }}>{a.status}</span>
      {a.backoffLevel > 0 && <span className="text-[9px] text-amber-400">backoff {a.backoffLevel}</span>}
    </div>
  )
}

export default function UsageModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const snapshot = useUsageStore((s) => s.snapshot)
  const models = useMemo(
    () => (snapshot ? [...snapshot.models].sort((a, b) => b.requests - a.requests) : []),
    [snapshot],
  )
  const coolingMs = snapshot && snapshot.cooldownUntil > Date.now() ? snapshot.cooldownUntil - Date.now() : 0

  return (
    <GenericModal isOpen={isOpen} onClose={onClose} title="MODEL USAGE">
      <div className="flex items-center gap-2 mb-3 text-[10px] text-white/40 font-mono">
        <span>QUOTA DAY {snapshot?.day || '—'}</span>
        {snapshot?.timeZone && <span className="text-white/25">({snapshot.timeZone})</span>}
        {coolingMs > 0 && (
          <span className="ml-auto text-amber-400">cheap models cooling down ~{Math.ceil(coolingMs / 1000)}s</span>
        )}
      </div>

      <div className="flex flex-col gap-1.5 max-h-[48vh] overflow-y-auto scrollbar-thin">
        {models.length === 0 && (
          <p className="text-white/30 text-xs font-mono py-8 text-center">No model usage recorded today yet.</p>
        )}
        {models.map((e) => (
          <UsageRow key={`${e.provider}/${e.model}`} e={e} />
        ))}
      </div>

      {snapshot?.omniroute && (
        <div className="mt-4">
          <div className="text-[10px] tracking-widest text-white/40 font-mono mb-2">
            OMNIROUTE GATEWAY · {snapshot.omniroute.reachable ? 'REACHABLE' : 'UNREACHABLE'}
          </div>
          {snapshot.omniroute.accounts.length === 0 ? (
            <p className="text-white/25 text-[11px] font-mono">No upstream accounts reported.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {snapshot.omniroute.accounts.map((a, i) => (
                <AccountChip key={`${a.provider}-${a.name}-${i}`} a={a} />
              ))}
            </div>
          )}
        </div>
      )}

      <p className="mt-4 text-[10px] text-white/25 font-mono leading-relaxed">
        Counts are tallied locally by the daemon — Google exposes no remaining-quota API, so limits
        are estimates (editable in config). Voice and embeddings use separate quota buckets.
      </p>
    </GenericModal>
  )
}
