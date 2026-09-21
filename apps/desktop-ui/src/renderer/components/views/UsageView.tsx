import { useMemo } from 'react'
import { useUsageStore, type ModelUsageEntry, type OmniRouteAccount } from '../../stores/usage'
import { Section } from '../ui'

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

/** The meter warms as the day's quota runs out — the whole point of this view. */
function tone(pct: number | null): 'good' | 'warn' | 'bad' | undefined {
  if (pct === null) return undefined
  if (pct >= 90) return 'bad'
  if (pct >= 70) return 'warn'
  return 'good'
}

function accountTone(status: string): 'good' | 'bad' | '' {
  const s = status.toLowerCase()
  if (s === 'active') return 'good'
  if (s === 'banned' || s === 'error') return 'bad'
  return ''
}

function UsageRow({ e }: { e: ModelUsageEntry }) {
  const pct = e.limit ? Math.min(100, Math.round((e.requests / e.limit) * 100)) : null
  const label = e.role ? ROLE_LABEL[e.role] ?? e.role : e.model
  const remaining = e.limit !== null ? Math.max(0, e.limit - e.requests) : null
  return (
    <div className="row" style={{ flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, width: '100%', minWidth: 0 }}>
        <span className="row-title">{label}</span>
        <span className="row-sub mono" style={{ marginTop: 0, flex: 1, minWidth: 0 }}>
          {e.provider}/{e.model}
        </span>
        <span className="row-time">{e.requests}{e.limit !== null ? ` / ${e.limit}` : ''}</span>
      </div>
      <div className="meter" data-tone={tone(pct)} style={{ width: '100%' }}>
        <span style={{ width: `${pct ?? 0}%` }} />
      </div>
      <div className="metercap" style={{ width: '100%' }}>
        <span>
          {remaining !== null ? `${remaining} left · ` : ''}
          {e.tokensIn + e.tokensOut} tok
          {e.errors > 0 ? ` · ${e.errors} err` : ''}
        </span>
        <span>{rel(e.lastUsedAt)}</span>
      </div>
    </div>
  )
}

function AccountChip({ a }: { a: OmniRouteAccount }) {
  const t = accountTone(a.status)
  return (
    <span className={`pill ${t}`}>
      <span className={`dotmark ${t}`} aria-hidden="true" />
      {a.name || a.provider} · {a.status}
      {a.backoffLevel > 0 ? ` · backoff ${a.backoffLevel}` : ''}
    </span>
  )
}

/**
 * The day's model spend against the free tier's per-model ceiling. This is the
 * project's dominant operational constraint, so it gets a view rather than a
 * footnote.
 */
export default function UsageView() {
  const snapshot = useUsageStore((s) => s.snapshot)
  const models = useMemo(
    () => (snapshot ? [...snapshot.models].sort((a, b) => b.requests - a.requests) : []),
    [snapshot],
  )
  const coolingMs = snapshot && snapshot.cooldownUntil > Date.now()
    ? snapshot.cooldownUntil - Date.now() : 0

  return (
    <>
      <h2 className="viewtitle">Usage</h2>
      <p className="viewsub">
        Quota day {snapshot?.day || '—'}
        {snapshot?.timeZone ? ` (${snapshot.timeZone})` : ''}
        {coolingMs > 0 ? ` · cheap models cooling down ~${Math.ceil(coolingMs / 1000)}s` : ''}
      </p>

      <Section title="Per model" count={models.length > 0 ? `${models.length} used today` : undefined}>
        {models.length === 0 ? (
          <div className="empty">
            <b>Nothing spent today</b>
            Counts appear as she uses each model.
          </div>
        ) : (
          <div className="rows">
            {models.map((e) => <UsageRow key={`${e.provider}/${e.model}`} e={e} />)}
          </div>
        )}
      </Section>

      {snapshot?.omniroute && (
        <Section
          title="OmniRoute gateway"
          count={snapshot.omniroute.reachable ? 'reachable' : 'unreachable'}
        >
          {snapshot.omniroute.accounts.length === 0 ? (
            <p>No upstream accounts reported.</p>
          ) : (
            <div className="frow" style={{ marginTop: 0 }}>
              {snapshot.omniroute.accounts.map((a, i) => (
                <AccountChip key={`${a.provider}-${a.name}-${i}`} a={a} />
              ))}
            </div>
          )}
        </Section>
      )}

      <p className="dim-line">
        Counts are tallied locally by the daemon — Google exposes no remaining-quota API, so limits
        are estimates (editable in config). Voice and embeddings use separate quota buckets.
      </p>
    </>
  )
}
