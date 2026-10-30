import type { BrainProgress } from '../brain-progress'
import type { SpecialistUI } from '../../stores/specialists'
import { isFinished, isWaiting, FINISHED_VISIBLE_MS, agentLabel } from '../brain-progress'

export interface NodeModel {
  id: string
  label: string
  initials: string
  tone: 'working' | 'needs' | 'failed' | 'done' | 'idle'
  angle: number
  orbit: 1 | 2
  flowing: boolean
  task?: BrainProgress
  specialistId?: string
}

export function nodeTone(t: Pick<BrainProgress, 'stage' | 'needs'>): NodeModel['tone'] {
  if (t.stage === 'blocked' || t.needs || isWaiting(t)) return 'needs'
  if (t.stage === 'failed') return 'failed'
  if (t.stage === 'done') return 'done'
  return 'working'
}

export function taskLabelAndInitials(
  t: BrainProgress,
  specialists: SpecialistUI[]
): { label: string; initials: string; specialistId?: string } {
  if (t.specialistId) {
    const spec = specialists.find((s) => s.id === t.specialistId)
    if (spec) {
      return { label: spec.name, initials: spec.initials, specialistId: spec.id }
    }
  }

  if (t.kind === 'think') {
    return { label: "Yuri's brain", initials: 'Y' }
  }
  if (t.kind === 'routine') {
    return { label: `Routine: ${t.title || 'sweep'}`, initials: 'RT' }
  }
  if (t.kind === 'bootstrap') {
    return { label: `Study: ${t.title || 'repo'}`, initials: 'ST' }
  }

  // Plain jobs
  return { label: `${agentLabel(t.agent)} job`, initials: t.agent === 'claude' ? 'CC' : t.agent === 'opencode' ? 'OC' : 'AG' }
}

export function constellation(q: {
  tasks: BrainProgress[]
  specialists: SpecialistUI[]
  now: number
}): { nodes: NodeModel[]; roster: SpecialistUI[] } {
  // One node per unfinished (or finished < 10 min) task
  const activeTasks = q.tasks.filter(
    (t) => !isFinished(t) || q.now - t.updatedAt < FINISHED_VISIBLE_MS
  )

  const runningSpecIds = new Set<string>()
  for (const t of activeTasks) {
    if (!isFinished(t) && t.specialistId) {
      runningSpecIds.add(t.specialistId)
    }
  }

  const roster = q.specialists.filter(
    (s) => s.enabled && !runningSpecIds.has(s.id)
  )

  const nodes: NodeModel[] = []
  const orbit1Tasks = activeTasks.slice(0, 8)
  const orbit2Tasks = activeTasks.slice(8)

  // Orbit 1: ≤ 8 nodes, evenly spaced starting from -90° (top)
  const count1 = orbit1Tasks.length
  orbit1Tasks.forEach((t, i) => {
    const angle = -90 + (360 / Math.max(1, count1)) * i
    const { label, initials, specialistId } = taskLabelAndInitials(t, q.specialists)
    const flowing = !isFinished(t) && q.now - t.updatedAt < 20_000
    nodes.push({
      id: t.taskId,
      label,
      initials,
      tone: nodeTone(t),
      angle,
      orbit: 1,
      flowing,
      task: t,
      specialistId,
    })
  })

  // Orbit 2: remaining nodes, evenly spaced starting from -90° + offset
  const count2 = orbit2Tasks.length
  orbit2Tasks.forEach((t, i) => {
    const angle = -90 + 22.5 + (360 / Math.max(1, count2)) * i
    const { label, initials, specialistId } = taskLabelAndInitials(t, q.specialists)
    const flowing = !isFinished(t) && q.now - t.updatedAt < 20_000
    nodes.push({
      id: t.taskId,
      label,
      initials,
      tone: nodeTone(t),
      angle,
      orbit: 2,
      flowing,
      task: t,
      specialistId,
    })
  })

  return { nodes, roster }
}
