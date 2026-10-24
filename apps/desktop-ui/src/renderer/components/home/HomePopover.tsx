import { useEffect, useRef, useState } from 'react'
import type { DialAction, DialPopover, DialTarget } from '../../lib/home/dial-popover'

const SUGGESTIONS: { label: string; text: string }[] = [
  { label: 'Remind me…', text: 'Remind me to ' },
  { label: 'Check my inbox', text: 'Check my inbox' },
  { label: 'Summarise my day', text: 'Summarise my day' },
]

interface HomePopoverProps {
  target: DialTarget
  model: DialPopover
  left: number
  top: number
  /** The daemon refused what was sent from here (a duplicate, a bad time…). */
  error: string | null
  /** An action was sent and needs no answer unless it fails. */
  sent: boolean
  busy: boolean
  onAction: (id: DialAction, text?: string) => void
  onClose: () => void
}

/** The day dial's popover: one routine, event, "now" or an empty hour to schedule. */
export default function HomePopover({ target, model, left, top, error, sent, busy, onAction, onClose }: HomePopoverProps) {
  const [text, setText] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const isEmpty = target.kind === 'empty'
  const key = isEmpty ? `empty:${target.h}` : ''

  // A new empty hour starts a fresh question.
  useEffect(() => { setText(''); input.current?.focus() }, [key])

  const needsText = (id: DialAction) => id === 'schedule' || id === 'repeat_daily'

  return (
    <section className="hpop rpop" role="dialog" aria-label="Day dial" style={{ left, top }}>
      <div className="ghead">
        <span className="rk">{model.kicker}</span>
        <button type="button" className="x" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <div className="pop-body">
        <div className="rt">{model.title}</div>
        {isEmpty && (
          <>
            <input
              ref={input}
              className="rq"
              value={text}
              maxLength={500}
              placeholder="e.g. check the build and tell me"
              aria-label="What Yuri should do"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && text.trim() && !busy) { e.preventDefault(); onAction('schedule', text.trim()) }
              }}
            />
            <div className="rsugg">
              {SUGGESTIONS.map((s) => (
                <button type="button" className="hchip" key={s.label} onClick={() => { setText(s.text); input.current?.focus() }}>
                  {s.label}
                </button>
              ))}
            </div>
          </>
        )}
        {model.sub && <div className={isEmpty ? 'rs rs-note' : 'rs'}>{model.sub}</div>}
        {error && <div className="rerr" role="alert">{error}</div>}
        {!error && sent && <div className="rs rs-note" role="status">Sent.</div>}
      </div>
      {model.actions.length > 0 && (
        <div className="hpop-acts">
          {model.actions.map((a, i) => (
            <button
              type="button"
              key={a.id}
              className={i === 0 ? 'hbtn hbtn-pri' : 'hbtn'}
              disabled={busy || (needsText(a.id) && !text.trim())}
              onClick={() => onAction(a.id, needsText(a.id) ? text.trim() : undefined)}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
