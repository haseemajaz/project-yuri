import type { BrainProgress } from './brain-progress'
import type { SpecialistUI } from '../stores/specialists'
import { isFinished, isWaiting } from './brain-progress'
import { taskLabelAndInitials } from './team/constellation'

export interface Satellite {
  id: string
  initials: string
  tone: 'working' | 'needs' | 'failed'
  x: number
  y: number
  title: string
  pulseAt: number
}

function satelliteTone(t: Pick<BrainProgress, 'stage' | 'needs'>): Satellite['tone'] {
  if (t.stage === 'blocked' || t.needs || isWaiting(t)) return 'needs'
  if (t.stage === 'failed') return 'failed'
  return 'working'
}

export function satellites(q: {
  tasks: BrainProgress[]
  specialists: SpecialistUI[]
  orb: { x: number; y: number; r: number }
  t: number
  speaking: boolean
  reduced: boolean
  corner: boolean
}): { dots: Satellite[]; overflow: number } {
  // Unfinished tasks only
  const activeTasks = q.tasks.filter((task) => !isFinished(task) || task.stage === 'blocked')

  const maxDots = 6
  const shownTasks = activeTasks.slice(0, maxDots)
  const overflow = Math.max(0, activeTasks.length - maxDots)

  const radius = q.corner ? q.orb.r + 14 : q.orb.r + 26
  const count = shownTasks.length

  const rotationOffset = q.reduced || q.speaking ? 0 : (q.t / 40_000) * 2 * Math.PI

  const dots: Satellite[] = shownTasks.map((task, i) => {
    const baseAngle = -Math.PI / 2 + (2 * Math.PI / Math.max(1, count)) * i
    const angle = baseAngle + rotationOffset

    const x = q.orb.x + radius * Math.cos(angle)
    const y = q.orb.y + radius * Math.sin(angle)

    const { label, initials } = taskLabelAndInitials(task, q.specialists)
    const lastLine = task.log.length > 0 ? task.log[task.log.length - 1].text : ''
    const title = lastLine ? `${label} · ${lastLine}` : label
    const pulseAt = task.log.length > 0 ? task.log[task.log.length - 1].at : task.updatedAt

    return {
      id: task.taskId,
      initials,
      tone: satelliteTone(task),
      x,
      y,
      title,
      pulseAt,
    }
  })

  return { dots, overflow }
}
