import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, X } from 'lucide-react'
import { useActivityStore, type ActivityEvent } from '../stores/activity'

interface Toast {
  id: string
  title: string
  detail?: string
}

const AUTO_DISMISS_MS = 12000

/**
 * Surfaces daemon-side problems (Gemini quota/rate-limits, MCP connection
 * failures, voice-model load errors, …) as dismissible toasts, so the user sees
 * what's wrong without opening the Activity Log. Driven off the activity store:
 * any event with status 'failed' or kind 'error' that arrives after mount pops
 * a toast. Historical snapshot events (older than mount) are ignored.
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

  return (
    <div className="fixed top-4 right-4 z-[60] flex flex-col gap-2 w-[330px] max-w-[calc(100vw-2rem)] pointer-events-none">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            initial={{ opacity: 0, x: 40, scale: 0.96 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 40, scale: 0.96 }}
            transition={{ type: 'spring', damping: 26, stiffness: 320 }}
            className="pointer-events-auto bg-[#1a0e10]/95 backdrop-blur-xl border border-rose-500/30 rounded-xl p-3 shadow-2xl flex items-start gap-2.5"
          >
            <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-black uppercase tracking-wider text-rose-200">{t.title}</p>
              {t.detail && <p className="text-[10px] text-white/60 leading-normal mt-0.5">{t.detail}</p>}
            </div>
            <button
              onClick={() => dismiss(t.id)}
              className="p-0.5 rounded hover:bg-white/10 text-white/40 hover:text-white/80 transition-all flex-shrink-0"
              title="Dismiss"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
