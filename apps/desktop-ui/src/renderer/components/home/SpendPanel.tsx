import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import SidePanel from '../ui/SidePanel'
import { useSpendStore, type SpendPeriod } from '../../stores/spend'
import { useUsageStore } from '../../stores/usage'
import { useConnectionStore } from '../../stores/connection'
import { useUIStore } from '../../stores/ui'
import { budgetLine, deltaText, fmtTokens, fmtUsd, freeTierPct, groupSources, isOverBudget, topSourceLabel } from '../../lib/spend'

const SWATCH = ['var(--acc)', 'var(--plan)', 'var(--warn)', 'var(--mut)', 'var(--dim)']
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const BAR_H = 70

function dayName(key: string, today: boolean): string {
  if (today) return 'today'
  const [y, m, d] = key.split('-').map(Number)
  return DAY_NAMES[new Date(y, m - 1, d).getDay()]
}

function Days({ days, budget }: { days: { day: string; costUsd: number }[]; budget: number | null }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [lineBottom, setLineBottom] = useState<number | null>(null)
  const max = Math.max(...days.map((d) => d.costUsd), budget ?? 0, 0.01) * 1.1

  // Place the budget line from the bars' measured baseline, so label sizes cannot shift it.
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box || budget === null) { setLineBottom(null); return }
    const measure = () => {
      const bar = box.querySelector('.b')
      if (!bar) return
      setLineBottom(box.getBoundingClientRect().bottom - bar.getBoundingClientRect().bottom + (budget / max) * BAR_H)
    }
    measure()
    // The panel slides in and can resize; re-measure when the box does.
    const ro = new ResizeObserver(measure)
    ro.observe(box)
    return () => ro.disconnect()
  }, [days, budget, max])

  return (
    <div className="days" ref={boxRef} aria-label="Spend per day">
      {days.map((d, i) => {
        const today = i === days.length - 1
        const over = isOverBudget(d.costUsd, budget)
        return (
          <div key={d.day} className={`d${today ? ' today' : ''}${over ? ' over' : ''}`}>
            <span className="v">{fmtUsd(d.costUsd)}</span>
            <div className="b" style={{ height: `${Math.max(1, Math.round((d.costUsd / max) * BAR_H))}px` }} />
            <span className="l">{dayName(d.day, today)}</span>
          </div>
        )
      })}
      {budget !== null && lineBottom !== null && (
        <div className="budline" style={{ bottom: `${lineBottom}px` }}><span>{fmtUsd(budget)} budget</span></div>
      )}
    </div>
  )
}

function Sources({ p }: { p: SpendPeriod }) {
  const rows = groupSources(p.bySource)
  const total = rows.reduce((a, r) => a + r.tokens, 0) + p.geminiTokens
  const mix = [...rows.map((r) => r.tokens), p.geminiTokens]
  return (
    <>
      <div className="dsec">By source</div>
      <div className="mix" aria-hidden="true">
        {mix.map((t, i) => t > 0 && total > 0 && (
          <i key={i} style={{ flex: t / total, background: i < rows.length ? SWATCH[i % SWATCH.length] : 'var(--good)' }} />
        ))}
      </div>
      <div className="pop-body">
        {rows.map((r, i) => (
          <div className="srow" key={r.key}>
            <span className="sw" style={{ background: SWATCH[i % SWATCH.length] }} />
            <div>
              <div className="who">{r.label}</div>
              <div className="via">{r.agents ? `${r.agents} · ` : ''}{r.runs} {r.runs === 1 ? 'run' : 'runs'}</div>
            </div>
            <span className="tk">{fmtTokens(r.tokens)}</span>
            <span className="usd">{fmtUsd(r.costUsd)}{r.partial ? '+' : ''}</span>
          </div>
        ))}
        <div className="srow">
          <span className="sw" style={{ background: 'var(--good)' }} />
          <div>
            {/* Gemini usage is counted per quota day (the free tier's Pacific reset), not the local day. */}
            <div className="who">Voice and memory · quota day</div>
            <div className="via">Gemini · Live, wake, classifier, memory</div>
          </div>
          <span className="tk">{fmtTokens(p.geminiTokens)}</span>
          <span className="usd free">free</span>
        </div>
      </div>
    </>
  )
}

function BudgetEditor({ current, onSave, onCancel }: {
  current: number | null; onSave: (usd: number | null) => void; onCancel: () => void
}) {
  const [text, setText] = useState(current === null ? '' : current.toFixed(2))
  const n = text.trim() === '' ? null : Number(text)
  // Same bounds as the daemon's update_spend: more than $0, at most $1000.
  const valid = n === null || (Number.isFinite(n) && n > 0 && n <= 1000)
  return (
    <form
      className="budedit"
      onSubmit={(e) => { e.preventDefault(); if (valid) onSave(n) }}
    >
      <label>
        <span>Daily budget $</span>
        <input
          type="number" min="0.01" max={1000} step="0.01" inputMode="decimal" autoFocus
          value={text} placeholder="none" aria-label="Daily budget in US dollars"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <button type="submit" className="btn primary" disabled={!valid}>Save</button>
      <button type="button" className="btn" onClick={onCancel}>Cancel</button>
    </form>
  )
}

/** The Spending panel — a right-side panel over the stage. The daemon owns the
 *  numbers; this only formats them. */
export default function SpendPanel({ onSend }: { onSend: (msg: Record<string, unknown>) => void }) {
  const state = useSpendStore((s) => s.state)
  const open = useSpendStore((s) => s.open)
  const period = useSpendStore((s) => s.period)
  const setOpen = useSpendStore((s) => s.setOpen)
  const setPeriod = useSpendStore((s) => s.setPeriod)
  const usage = useUsageStore((s) => s.snapshot)
  const link = useConnectionStore((s) => s.link)
  const [editing, setEditing] = useState(false)

  // The pill needs numbers before the panel is ever opened.
  useEffect(() => { if (link === 'up') onSend({ type: 'get_spend' }) }, [link, onSend])
  useEffect(() => { if (!open) setEditing(false) }, [open])

  const close = () => setOpen(false)
  const go = (view: 'routines' | 'usage') => { setOpen(false); useUIStore.getState().setView(view) }

  const p = state ? (period === 'day' ? state.today : state.week) : null
  const todayOver = !!state && isOverBudget(state.today.costUsd, state.budgetUsd)
  const bl = state && p ? budgetLine(p.costUsd, state.budgetUsd, period) : null
  const unknown = !!p && p.unpriced > 0 && p.costUsd === 0
  const free = freeTierPct(usage)

  const actions = (
    <span className="seg2" role="group" aria-label="Period">
      <button type="button" aria-pressed={period === 'day'} onClick={() => setPeriod('day')}>Today</button>
      <button type="button" aria-pressed={period === 'week'} onClick={() => setPeriod('week')}>7 days</button>
    </span>
  )

  return (
    <>
    <div className="spend-scrim" data-open={open} aria-hidden="true" onClick={close} />
    <SidePanel open={open} className="spendside" title="Spending" actions={actions} onClose={close}>
      {!state || !p || !bl ? (
        <p className="pop-note">Waiting for Yuri…</p>
      ) : (
        <div className="spendpanel" data-over={todayOver && period === 'day'}>
          <div className="total">
            <span className="usd">{unknown ? fmtUsd(null) : fmtUsd(p.costUsd)}</span>
            <span className="tok">{fmtTokens(p.tokens + p.geminiTokens)} tokens</span>
            {period === 'day' && <span className="delta">{deltaText(p.costUsd, state.usualDayUsd)}</span>}
          </div>

          <div className="budget">
            <div className="qtrack"><i style={{ width: `${bl.pct}%`, background: bl.status === 'over budget' ? 'var(--warn)' : 'var(--good)' }} /></div>
            <div className="qcap">
              <span>{bl.text}</span>
              {bl.status && <span className={bl.status === 'over budget' ? 'lo' : 'ok'}>{bl.status}</span>}
            </div>
          </div>

          {todayOver && period === 'day' && state.budgetUsd !== null && (
            <div className="qcool" role="status">
              <b>Over today&apos;s {fmtUsd(state.budgetUsd)} budget.</b> New thinks and jobs will ask before they start; routines keep running within their own caps.
            </div>
          )}

          <div className="dsec">Last 7 days</div>
          <Days days={state.days} budget={state.budgetUsd} />

          <Sources p={p} />

          <div className="top3">
            <div className="k">{period === 'day' ? 'Biggest today' : 'Biggest this week'}</div>
            {p.top.length === 0 && <div className="r"><span>Nothing yet</span></div>}
            {p.top.map((t) => (
              <div className="r" key={t.refId}>
                <b>{t.label}</b>
                <span>{fmtUsd(t.costUsd)} · {topSourceLabel(t.source, t.agent)}</span>
              </div>
            ))}
          </div>

          {free !== null && (
            <div className="freeline">
              <span>Gemini free tier · <b>{free}%</b> of today&apos;s wake-word and classifier requests used</span>
            </div>
          )}
          <div className="pop-note">
            Costs are what opencode and Claude Code report for each run, at your providers&apos; prices; Gemini on the free tier costs nothing. Estimates, not a bill.
          </div>

          <div className="dfoot">
            {editing ? (
              <BudgetEditor
                current={state.budgetUsd}
                onCancel={() => setEditing(false)}
                onSave={(usd) => { onSend({ type: 'update_spend', dailyBudgetUsd: usd }); setEditing(false) }}
              />
            ) : (
              <div className="pop-acts">
                <button type="button" className="btn primary" onClick={() => setEditing(true)}>Change daily budget</button>
                <button type="button" className="btn" onClick={() => go('routines')}>Open Routines</button>
                <button type="button" className="btn" onClick={() => go('usage')}>Open Usage</button>
              </div>
            )}
          </div>
        </div>
      )}
    </SidePanel>
    </>
  )
}
