import { describe, expect, it } from 'vitest'
import { constellation, nodeTone } from './constellation'
import type { BrainProgress } from '../brain-progress'
import type { SpecialistUI } from '../../stores/specialists'

const task = (over: Partial<BrainProgress> = {}): BrainProgress => ({
  taskId: 't1',
  kind: 'job',
  title: 'Check diff',
  stage: 'thinking',
  agent: 'claude',
  model: 'sonnet',
  tier: 'deep',
  startedAt: 1000,
  updatedAt: 1000,
  log: [],
  ...over,
})

const specialist = (over: Partial<SpecialistUI> = {}): SpecialistUI => ({
  id: 'sp_1',
  name: 'Code reviewer',
  initials: 'CR',
  goodAt: 'Reviews diffs',
  instructions: 'Review it',
  agent: 'claude',
  model: 'sonnet',
  effort: 'default',
  permission: 'readonly',
  folders: [],
  connectors: [],
  skills: [],
  enabled: true,
  source: null,
  createdAt: 0,
  updatedAt: 0,
  changedBy: 'user',
  ...over,
})

describe('constellation', () => {
  it("names a specialist run by its specialist and a think as Yuri's brain", () => {
    const tSpec = task({ taskId: 't_spec', specialistId: 'sp_1' })
    const tThink = task({ taskId: 't_think', kind: 'think', title: 'Plan something' })
    const sp = specialist({ id: 'sp_1', name: 'Code reviewer', initials: 'CR' })

    const { nodes } = constellation({
      tasks: [tSpec, tThink],
      specialists: [sp],
      now: 1000,
    })

    const specNode = nodes.find((n) => n.id === 't_spec')
    expect(specNode).toBeDefined()
    expect(specNode?.label).toBe('Code reviewer')
    expect(specNode?.initials).toBe('CR')

    const thinkNode = nodes.find((n) => n.id === 't_think')
    expect(thinkNode).toBeDefined()
    expect(thinkNode?.label).toBe("Yuri's brain")
    expect(thinkNode?.initials).toBe('Y')
  })

  it('three concurrent runs make three nodes keyed by taskId', () => {
    const t1 = task({ taskId: 't1' })
    const t2 = task({ taskId: 't2' })
    const t3 = task({ taskId: 't3' })

    const { nodes } = constellation({
      tasks: [t1, t2, t3],
      specialists: [],
      now: 1000,
    })

    expect(nodes).toHaveLength(3)
    expect(nodes.map((n) => n.id)).toEqual(['t1', 't2', 't3'])
  })

  it('a finished run stays as done until 10 min then drops', () => {
    const now = 1_000_000
    const finishedFresh = task({ taskId: 't_fresh', stage: 'done', updatedAt: now - 5 * 60_000 })
    const finishedOld = task({ taskId: 't_old', stage: 'done', updatedAt: now - 11 * 60_000 })
    const running = task({ taskId: 't_run', stage: 'thinking', updatedAt: now })

    const { nodes } = constellation({
      tasks: [finishedFresh, finishedOld, running],
      specialists: [],
      now,
    })

    expect(nodes.map((n) => n.id)).toEqual(['t_fresh', 't_run'])
    const freshNode = nodes.find((n) => n.id === 't_fresh')
    expect(freshNode?.tone).toBe('done')
  })

  it('needs beats working; failed beats done', () => {
    expect(nodeTone({ stage: 'thinking', needs: 'approval' })).toBe('needs')
    expect(nodeTone({ stage: 'waiting_approval' })).toBe('needs')
    expect(nodeTone({ stage: 'waiting_answer' })).toBe('needs')
    expect(nodeTone({ stage: 'failed' })).toBe('failed')
    expect(nodeTone({ stage: 'done' })).toBe('done')
    expect(nodeTone({ stage: 'blocked' })).toBe('needs')
    expect(nodeTone({ stage: 'thinking' })).toBe('working')
  })

  it('ninth node goes to orbit 2', () => {
    const tasks = Array.from({ length: 10 }, (_, i) => task({ taskId: `t_${i}` }))
    const { nodes } = constellation({
      tasks,
      specialists: [],
      now: 1000,
    })

    expect(nodes).toHaveLength(10)
    const orbit1Nodes = nodes.filter((n) => n.orbit === 1)
    const orbit2Nodes = nodes.filter((n) => n.orbit === 2)
    expect(orbit1Nodes).toHaveLength(8)
    expect(orbit2Nodes).toHaveLength(2)
  })

  it('roster lists enabled specialists not running', () => {
    const sp1 = specialist({ id: 'sp_1', name: 'Busy spec', enabled: true })
    const sp2 = specialist({ id: 'sp_2', name: 'Idle spec', enabled: true })
    const sp3 = specialist({ id: 'sp_3', name: 'Disabled spec', enabled: false })

    const t = task({ specialistId: 'sp_1' })

    const { roster } = constellation({
      tasks: [t],
      specialists: [sp1, sp2, sp3],
      now: 1000,
    })

    expect(roster).toHaveLength(1)
    expect(roster[0].id).toBe('sp_2')
  })
})
