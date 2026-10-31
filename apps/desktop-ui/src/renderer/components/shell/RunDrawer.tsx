import { useEffect, useRef, useState } from 'react'
import { useBrainTasksStore } from '../../stores/brainTasks'
import { useRunDrawerStore } from '../../stores/runDrawer'
import { useSpecialistsStore } from '../../stores/specialists'
import { useUIStore } from '../../stores/ui'
import RunPanel from '../views/team/RunPanel'

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

export default function RunDrawer({ onSend }: { onSend: (msg: Record<string, unknown>) => void }) {
  const taskId = useRunDrawerStore((s) => s.taskId)
  const close = useRunDrawerStore((s) => s.close)
  const tasks = useBrainTasksStore((s) => s.tasks)
  const specialists = useSpecialistsStore((s) => s.specialists)
  const panelRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)

  // Track the task to render: keep rendering the last taskId while sliding out
  const [activeTaskId, setActiveTaskId] = useState<string | null>(taskId)
  // Animation open state driving data-open
  const [isOpen, setIsOpen] = useState(false)

  useEffect(() => {
    if (taskId) {
      setActiveTaskId(taskId)
      // Open transition: mount activeTaskId, then toggle data-open in next frame so CSS transition triggers
      if (prefersReducedMotion()) {
        setIsOpen(true)
      } else {
        const raf = requestAnimationFrame(() => {
          setIsOpen(true)
        })
        return () => cancelAnimationFrame(raf)
      }
    } else {
      // Close transition
      if (prefersReducedMotion()) {
        setIsOpen(false)
        setActiveTaskId(null)
      } else {
        setIsOpen(false)
      }
    }
  }, [taskId])

  // Unmount activeTaskId after close transition ends
  useEffect(() => {
    if (isOpen || !activeTaskId) return

    let fallbackTimer: ReturnType<typeof setTimeout> | null = null

    const handleTransitionEnd = (e: TransitionEvent) => {
      if (e.target === panelRef.current && e.propertyName === 'transform') {
        setActiveTaskId(null)
      }
    }

    const panel = panelRef.current
    if (panel) {
      panel.addEventListener('transitionend', handleTransitionEnd)
      fallbackTimer = setTimeout(() => {
        setActiveTaskId(null)
      }, 250)
    } else {
      setActiveTaskId(null)
    }

    return () => {
      if (panel) panel.removeEventListener('transitionend', handleTransitionEnd)
      if (fallbackTimer) clearTimeout(fallbackTimer)
    }
  }, [isOpen, activeTaskId])

  useEffect(() => {
    if (taskId && !wasOpenRef.current) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      requestAnimationFrame(() => panelRef.current?.querySelector<HTMLElement>('button')?.focus())
      wasOpenRef.current = true
    } else if (!taskId && wasOpenRef.current) {
      returnFocusRef.current?.focus()
      returnFocusRef.current = null
      wasOpenRef.current = false
    }
  }, [taskId])

  useEffect(() => {
    if (!taskId) return
    const onKeyDown = (event: KeyboardEvent) => {
      // Every overlay listens on window, so stopPropagation there stops nothing: one Escape closed the drawer
      // and the modal over it. A modal (or a picker that already took the key) owns Escape; the drawer only
      // closes when it is the top layer.
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[aria-modal="true"]')) return
      close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [taskId, close])

  // Hand the specialist to the Team page through the store; TeamView switches tab and opens the form.
  const openSpecialist = (specialistId: string) => {
    close()
    useSpecialistsStore.getState().requestEdit(specialistId)
    useUIStore.getState().setView('team')
  }

  const renderedTaskId = taskId || activeTaskId
  const task = renderedTaskId ? tasks.find((item) => item.taskId === renderedTaskId) : undefined
  const specialist = task?.specialistId ? specialists.find((item) => item.id === task.specialistId) : undefined
  const title = specialist?.name ?? (task?.kind === 'think' ? "Yuri's brain" : task?.title || task?.kind || 'Run details')

  return (
    <div className="run-drawer" data-open={isOpen} aria-hidden={!isOpen}>
      {activeTaskId && (
        <div ref={panelRef} className="run-drawer-panel" role="dialog" aria-modal="false" aria-labelledby="run-drawer-title">
          {task ? (
            <RunPanel
              taskId={renderedTaskId!}
              onClose={close}
              onSend={onSend}
              titleId="run-drawer-title"
              onOpenEditSpecialist={openSpecialist}
            />
          ) : (
            <div className="run-drawer-missing">
              <h3 id="run-drawer-title">Run details</h3>
              <p>This run is no longer available.</p>
              <button type="button" className="btn" onClick={close}>Close</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
