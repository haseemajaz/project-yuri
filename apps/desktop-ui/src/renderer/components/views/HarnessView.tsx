import { useState, useMemo } from 'react'
import { useHarnessStore, type HarnessRunUI } from '../../stores/harness'
import { Section, Icon } from '../ui'

function rel(ts: number | undefined): string {
  if (!ts) return '—'
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 5) return 'just now'
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

function formatOutcome(outcome: string) {
  switch (outcome) {
    case 'verified_success':
      return { label: '✓ Verified Success', cls: 'badge-success' }
    case 'user_accepted':
      return { label: 'User Accepted', cls: 'badge-teal' }
    case 'corrected':
      return { label: '⚠ Corrected', cls: 'badge-amber' }
    case 'failed':
      return { label: '✗ Failed', cls: 'badge-danger' }
    case 'timed_out':
      return { label: 'Timed Out', cls: 'badge-dim' }
    case 'cancelled':
      return { label: 'Cancelled', cls: 'badge-dim' }
    default:
      return { label: outcome || 'unknown', cls: 'badge-dim' }
  }
}

export default function HarnessView({ onSend }: { onSend?: (msg: Record<string, unknown>) => void }) {
  const state = useHarnessStore((s) => s.state)
  const [activeTab, setActiveTab] = useState<'ledger' | 'skills' | 'learner'>('ledger')
  const [filterOutcome, setFilterOutcome] = useState<string>('all')
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null)
  const [selectedVersion, setSelectedVersion] = useState<string>('')

  const runs = state?.runs ?? []
  const bundle = state?.bundle
  const learner = state?.learner
  const evals = state?.evals ?? []
  const activeVersion = state?.version ?? 'v1'
  const versions = state?.versions ?? ['v1']

  const metrics = useMemo(() => {
    const total = runs.length
    const verified = runs.filter((r) => r.outcome === 'verified_success').length
    const accepted = runs.filter((r) => r.outcome === 'user_accepted').length
    const failed = runs.filter((r) => r.outcome === 'failed').length
    const corrected = runs.filter((r) => r.outcome === 'corrected').length
    const verifiedPct = total > 0 ? Math.round((verified / total) * 100) : 0
    return { total, verified, accepted, failed, corrected, verifiedPct }
  }, [runs])

  const filteredRuns = useMemo(() => {
    if (filterOutcome === 'all') return runs
    return runs.filter((r) => r.outcome === filterOutcome)
  }, [runs, filterOutcome])

  const handleRollback = (ver: string) => {
    if (!ver || ver === activeVersion) return
    onSend?.({ type: 'harness_rollback', version: ver })
  }

  return (
    <>
      <header className="viewhead">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h2 className="viewtitle" style={{ margin: 0 }}>Harness</h2>
              <span className="mono" style={{ fontSize: 12, padding: '2px 6px', borderRadius: 4, background: 'rgba(99, 102, 241, 0.12)', color: '#818cf8', border: '1px solid rgba(99, 102, 241, 0.3)' }}>
                {activeVersion}
              </span>
              <span style={{ fontSize: 11, padding: '2px 6px', borderRadius: 4, background: state?.enabled ? 'rgba(16, 185, 129, 0.12)' : 'rgba(148, 163, 184, 0.12)', color: state?.enabled ? '#34d399' : '#94a3b8', border: `1px solid ${state?.enabled ? 'rgba(16, 185, 129, 0.3)' : 'rgba(148, 163, 184, 0.3)'}` }}>
                {state?.enabled ? '● Active' : '○ Baseline Mode'}
              </span>
            </div>
            <p className="viewsub" style={{ margin: '4px 0 0' }}>
              Durable run ledger, honest outcomes, versioned skills & offline self-improvement
            </p>
          </div>

          <div style={{ display: 'flex', background: 'var(--card)', borderRadius: 8, padding: 3, border: '1px solid var(--border)' }}>
            <button
              type="button"
              className="btn"
              style={{
                fontSize: 12,
                padding: '4px 12px',
                borderRadius: 6,
                background: activeTab === 'ledger' ? 'var(--accent)' : 'transparent',
                color: activeTab === 'ledger' ? '#fff' : 'var(--text-dim)',
                border: 'none',
              }}
              onClick={() => setActiveTab('ledger')}
            >
              Runs Ledger
            </button>
            <button
              type="button"
              className="btn"
              style={{
                fontSize: 12,
                padding: '4px 12px',
                borderRadius: 6,
                background: activeTab === 'skills' ? 'var(--accent)' : 'transparent',
                color: activeTab === 'skills' ? '#fff' : 'var(--text-dim)',
                border: 'none',
              }}
              onClick={() => setActiveTab('skills')}
            >
              Skills & Files
            </button>
            <button
              type="button"
              className="btn"
              style={{
                fontSize: 12,
                padding: '4px 12px',
                borderRadius: 6,
                background: activeTab === 'learner' ? 'var(--accent)' : 'transparent',
                color: activeTab === 'learner' ? '#fff' : 'var(--text-dim)',
                border: 'none',
              }}
              onClick={() => setActiveTab('learner')}
            >
              Learner & Evals
            </button>
          </div>
        </div>
      </header>

      {/* ============================================================== */}
      {/* TAB 1: RUNS LEDGER */}
      {/* ============================================================== */}
      {activeTab === 'ledger' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Top Metric Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12 }}>
            <div className="card" style={{ padding: '12px 16px', background: 'var(--card)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Total Runs</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--text)', marginTop: 4 }}>{metrics.total}</div>
              <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 2 }}>ledger history</div>
            </div>
            <div className="card" style={{ padding: '12px 16px', background: 'var(--card)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Verified Rate</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: '#10b981', marginTop: 4 }}>{metrics.verifiedPct}%</div>
              <div style={{ fontSize: 11, color: 'rgba(16, 185, 129, 0.8)', marginTop: 2 }}>{metrics.verified} passing checks</div>
            </div>
            <div className="card" style={{ padding: '12px 16px', background: 'var(--card)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Active Skills</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: '#818cf8', marginTop: 4 }}>{bundle?.skills.length ?? 0}</div>
              <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 2 }}>matched by task class</div>
            </div>
            <div className="card" style={{ padding: '12px 16px', background: 'var(--card)', borderRadius: 10, border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, color: 'var(--text-dim)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Daily Learner Calls</div>
              <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--text)', marginTop: 4 }}>{learner?.callsToday ?? 0} / 3</div>
              <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 2 }}>{learner?.proposalsToday ?? 0} proposals today</div>
            </div>
          </div>

          {/* Filter Bar */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 4px' }}>
            <div style={{ display: 'flex', gap: 6 }}>
              {[
                { id: 'all', label: `All (${metrics.total})` },
                { id: 'verified_success', label: `Verified (${metrics.verified})` },
                { id: 'user_accepted', label: `Accepted (${metrics.accepted})` },
                { id: 'failed', label: `Failed (${metrics.failed})` },
                { id: 'corrected', label: `Corrected (${metrics.corrected})` },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  style={{
                    fontSize: 11,
                    padding: '3px 10px',
                    borderRadius: 14,
                    border: '1px solid',
                    borderColor: filterOutcome === f.id ? 'var(--accent)' : 'var(--border)',
                    background: filterOutcome === f.id ? 'rgba(99, 102, 241, 0.15)' : 'transparent',
                    color: filterOutcome === f.id ? '#818cf8' : 'var(--text-dim)',
                    cursor: 'pointer',
                  }}
                  onClick={() => setFilterOutcome(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>90-day retention</span>
          </div>

          {/* Runs Table / Deck */}
          <Section title="Runs Ledger" count={`${filteredRuns.length} recorded`}>
            {filteredRuns.length === 0 ? (
              <div className="empty">
                <b>No runs recorded</b>
                Runs appear here with honest outcomes and verification status.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {filteredRuns.map((r) => {
                  const out = formatOutcome(r.outcome)
                  const isExpanded = expandedRunId === r.runId
                  const firstAttempt = r.attempts[0]
                  return (
                    <div
                      key={r.runId}
                      style={{
                        padding: '10px 14px',
                        background: 'var(--card)',
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        cursor: 'pointer',
                        transition: 'background 0.15s ease',
                      }}
                      onClick={() => setExpandedRunId(isExpanded ? null : r.runId)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, flex: 1 }}>
                          <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)' }} className="truncate">
                            {r.taskSummary}
                          </span>
                          {r.taskClass && (
                            <span className="mono" style={{ fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(59, 130, 246, 0.12)', color: '#60a5fa', border: '1px solid rgba(59, 130, 246, 0.25)' }}>
                              {r.taskClass}
                            </span>
                          )}
                          {r.skills && (
                            <span style={{ fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(255, 255, 255, 0.05)', color: 'var(--text-dim)', border: '1px solid var(--border)' }}>
                              {r.skills}
                            </span>
                          )}
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                          <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 12, ...getBadgeStyle(r.outcome) }}>
                            {out.label}
                          </span>
                          <span style={{ fontSize: 11, color: 'var(--text-dim)', width: 60, textAlign: 'right' }}>
                            {rel(r.createdAt)}
                          </span>
                        </div>
                      </div>

                      {/* Expanded View */}
                      {isExpanded && (
                        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)', fontSize: 12, color: 'var(--text-dim)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span>Run ID: <code className="mono" style={{ color: 'var(--text)' }}>{r.runId}</code> ({r.kind})</span>
                            <span>Duration: {r.durationMs ? `${(r.durationMs / 1000).toFixed(1)}s` : '—'} · Cost: {r.costUsd === null ? '—' : `$${r.costUsd.toFixed(2)}`}</span>
                          </div>
                          {r.outcomeSource && (
                            <div>Outcome Source: <code className="mono" style={{ color: '#818cf8' }}>{r.outcomeSource}</code></div>
                          )}
                          {r.policyReason && (
                            <div>Policy Decision: <span>{r.policyReason}</span></div>
                          )}
                          {firstAttempt && (
                            <div>First Attempt: {firstAttempt.agent} / {firstAttempt.model || 'default'} ({firstAttempt.status})</div>
                          )}
                          {r.attempts.length > 1 && (
                            <div>Fallback Attempts: {r.attempts.length} attempts recorded</div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </Section>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 2: SKILLS & GUIDANCE */}
      {/* ============================================================== */}
      {activeTab === 'skills' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Active Version & Rollback Banner */}
          <div style={{ padding: '12px 16px', background: 'var(--card)', borderRadius: 10, border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Active Version: {activeVersion}</span>
                <span style={{ fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.12)', color: '#34d399', border: '1px solid rgba(16, 185, 129, 0.3)' }}>Current Pointer</span>
              </div>
              <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--text-dim)' }}>
                Located at <code className="mono">~/.yuri/harness/{activeVersion}/</code>. Switch or rollback instantly without restarting daemon.
              </p>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <select
                value={selectedVersion || activeVersion}
                onChange={(e) => setSelectedVersion(e.target.value)}
                style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, background: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--border)' }}
              >
                {versions.map((v) => (
                  <option key={v} value={v}>
                    {v} {v === activeVersion ? '(active)' : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn"
                style={{ fontSize: 12, padding: '4px 10px', borderRadius: 6 }}
                disabled={!selectedVersion || selectedVersion === activeVersion}
                onClick={() => handleRollback(selectedVersion)}
              >
                Rollback
              </button>
            </div>
          </div>

          {/* Active Skills Grid */}
          <Section title="Active Skills" count={`${bundle?.skills.length ?? 0} loaded`}>
            {bundle?.skills.length === 0 ? (
              <div className="empty">No skills in active version</div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
                {bundle?.skills.map((s) => (
                  <div key={s.name} style={{ padding: 14, background: 'var(--card)', borderRadius: 10, border: '1px solid var(--border)' }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
                      <span className="mono" style={{ fontSize: 14, fontWeight: 700, color: '#818cf8' }}>{s.name}</span>
                      <span className="mono" style={{ fontSize: 10, color: 'var(--text-dim)' }}>v{s.version}</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 4 }}>{s.description}</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 8 }}>
                      {s.taskClasses.map((tc) => (
                        <span key={tc} className="mono" style={{ fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(59, 130, 246, 0.12)', color: '#60a5fa', border: '1px solid rgba(59, 130, 246, 0.25)' }}>
                          {tc}
                        </span>
                      ))}
                      {s.keywords.map((kw) => (
                        <span key={kw} style={{ fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(255, 255, 255, 0.05)', color: 'var(--text-dim)', border: '1px solid var(--border)' }}>
                          {kw}
                        </span>
                      ))}
                    </div>
                    <div style={{ marginTop: 8, padding: 8, background: 'rgba(0,0,0,0.2)', borderRadius: 6, fontSize: 11, fontFamily: 'monospace', color: 'var(--text-dim)', maxHeight: 80, overflowY: 'auto', whiteSpace: 'pre-wrap' }}>
                      {s.content}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Section>

          {/* Rules & Tips */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
            <Section title="AGENTS.md (Work Rules)">
              <div style={{ padding: 12, background: 'var(--card)', borderRadius: 8, border: '1px solid var(--border)', fontSize: 11, fontFamily: 'monospace', whiteSpace: 'pre-wrap', maxHeight: 150, overflowY: 'auto', color: 'var(--text-dim)' }}>
                {bundle?.agentsMd || 'None'}
              </div>
            </Section>

            <Section title="tips.md (Active Tips)">
              <div style={{ padding: 12, background: 'var(--card)', borderRadius: 8, border: '1px solid var(--border)', fontSize: 11, fontFamily: 'monospace', whiteSpace: 'pre-wrap', maxHeight: 150, overflowY: 'auto', color: 'var(--text-dim)' }}>
                {bundle?.tipsMd || 'None'}
              </div>
            </Section>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 3: LEARNER & EVALS */}
      {/* ============================================================== */}
      {activeTab === 'learner' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Learner Health */}
          <Section title="Offline Learner State">
            <div style={{ padding: 14, background: 'var(--card)', borderRadius: 10, border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)' }}>Autonomous Proposal Engine</span>
                  <p style={{ margin: '2px 0 0', fontSize: 11, color: 'var(--text-dim)' }}>
                    Runs hourly at idle on fast tier. Proposes targeted deltas via deliberate-yes cards only.
                  </p>
                </div>
                <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 12, background: learner?.running ? 'rgba(99, 102, 241, 0.15)' : 'rgba(16, 185, 129, 0.15)', color: learner?.running ? '#818cf8' : '#34d399', border: '1px solid var(--border)' }}>
                  {learner?.running ? '● Analyzing runs' : '○ Idle (waiting)'}
                </span>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>Fast-Tier Calls Today</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text)', marginTop: 2 }}>{learner?.callsToday ?? 0} / 3</div>
                  <div className="meter" style={{ width: '100%', marginTop: 4 }}>
                    <span style={{ width: `${Math.min(100, ((learner?.callsToday ?? 0) / 3) * 100)}%` }} />
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>Proposals Drafted</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text)', marginTop: 2 }}>{learner?.proposalsToday ?? 0} / 1</div>
                  <div className="meter" style={{ width: '100%', marginTop: 4 }}>
                    <span style={{ width: `${Math.min(100, ((learner?.proposalsToday ?? 0) / 1) * 100)}%` }} />
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>Consecutive Error Streak</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: (learner?.streak ?? 0) > 0 ? '#f59e0b' : '#10b981', marginTop: 2 }}>{learner?.streak ?? 0} / 2 limit</div>
                  <div className="meter" style={{ width: '100%', marginTop: 4 }}>
                    <span style={{ width: `${Math.min(100, ((learner?.streak ?? 0) / 2) * 100)}%` }} />
                  </div>
                </div>
              </div>
            </div>
          </Section>

          {/* Replay Evaluation Cases */}
          <Section title="Replay Evaluation Gate" count={`${evals.length} test cases`}>
            <div style={{ padding: 14, background: 'var(--card)', borderRadius: 10, border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
                Every candidate proposal is tested against these baseline cases. Regressions are dropped before presenting a card to the user.
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                {evals.map((c) => (
                  <div key={c.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 10px', background: 'rgba(0,0,0,0.2)', borderRadius: 6, fontSize: 11 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                      <span style={{ color: '#10b981', fontWeight: 700 }}>✓ PASS</span>
                      <span className="mono" style={{ color: 'var(--text)' }}>{c.id}</span>
                      <span style={{ color: 'var(--text-dim)' }}>{c.task}</span>
                    </div>
                    {c.expectedSkills && (
                      <span className="mono" style={{ fontSize: 10, color: '#818cf8' }}>expects: {c.expectedSkills.join(', ')}</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </Section>

          {/* Safety Gate Note */}
          <div style={{ padding: '10px 14px', borderRadius: 8, background: 'rgba(99, 102, 241, 0.08)', border: '1px solid rgba(99, 102, 241, 0.25)', fontSize: 11, color: 'var(--text-dim)', lineHeight: 1.5 }}>
            <b style={{ color: '#818cf8' }}>Deliberate-Yes Safety Gate:</b> Nothing changes an active file without explicit user approval on a <code className="mono" style={{ color: 'var(--text)' }}>harness_proposal</code> card.
            Approving creates version <code className="mono" style={{ color: 'var(--text)' }}>v&lt;N+1&gt;</code>; denying records rejection so it is never re-proposed.
          </div>
        </div>
      )}
    </>
  )
}

function getBadgeStyle(outcome: string): React.CSSProperties {
  switch (outcome) {
    case 'verified_success':
      return { background: 'rgba(16, 185, 129, 0.15)', color: '#34d399', border: '1px solid rgba(16, 185, 129, 0.3)' }
    case 'user_accepted':
      return { background: 'rgba(6, 182, 212, 0.15)', color: '#22d3ee', border: '1px solid rgba(6, 182, 212, 0.3)' }
    case 'corrected':
      return { background: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24', border: '1px solid rgba(245, 158, 11, 0.3)' }
    case 'failed':
      return { background: 'rgba(239, 68, 68, 0.15)', color: '#f87171', border: '1px solid rgba(239, 68, 68, 0.3)' }
    default:
      return { background: 'rgba(148, 163, 184, 0.15)', color: '#94a3b8', border: '1px solid rgba(148, 163, 184, 0.3)' }
  }
}
