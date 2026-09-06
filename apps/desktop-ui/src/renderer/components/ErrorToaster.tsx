import { useEffect, useRef, useState } from 'react'
import { useActivityStore, type ActivityEvent } from '../stores/activity'
import { Icon } from './ui'

interface Toast {
  id: string
  title: string
  detail?: string
}

const AUTO_DISMISS_MS = 12000

/**
 * Surfaces daemon-side problems (Gemini quota, MCP connection failures, voice
 * model load errors, …) as dismissible toasts, so the user sees what is wrong
 * without opening the Activity view.
 *
 * Driven off the activity store: any event with status 'failed' or kind 'error'
 * arriving after mount pops a toast. Historical snapshot events are ignored —
 * a restart must not replay yesterday's failures at the user.
 */
export default function ErrorToaster() {
  const events = useActivityStore((s) => s.events)
  const [toasts, setToasts] = useState<Toast[]>([])
  const mountTs = useRef(Date.now())
  const shownIds = useRef<Set<string>>(new Set())
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const dismiss = (id: string) => {
    setToasts((t) => t.filter((x) => x.id !== id))
    const timer = timers.current.get(id)
    if (timer) { clearTimeout(timer); timers.current.delete(id) }
  }

  useEffect(() => {
    const isProblem = (e: ActivityEvent) => e.status === 'failed' || e.kind === 'error'
    const fresh = events.filter(
      (e) => isProblem(e) && e.ts >= mountTs.current && !shownIds.current.has(e.id),
    )
    if (fresh.length === 0) return

    for (const e of fresh) {
      shownIds.current.add(e.id)
      setToasts((t) => [...t.filter((x) => x.id !== e.id), { id: e.id, title: e.title, detail: e.detail }])
      const timer = setTimeout(() => dismiss(e.id), AUTO_DISMISS_MS)
      timers.current.set(e.id, timer)
    }
  }, [events])

  useEffect(() => () => { timers.current.forEach((t) => clearTimeout(t)) }, [])

  if (toasts.length === 0) return null

  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className="toast" role="alert">
          <Icon name="alert" />
          <div className="toast-main">
            <div className="toast-title">{t.title}</div>
            {t.detail && <div className="toast-detail">{t.detail}</div>}
          </div>
          <button
            type="button" className="iconbtn" onClick={() => dismiss(t.id)}
            aria-label="Dismiss" title="Dismiss"
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      ))}
    </div>
  )
}
