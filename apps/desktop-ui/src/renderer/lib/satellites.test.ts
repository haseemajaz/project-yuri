import { describe, expect, it } from 'vitest'
import { satelliteSize, satellites } from './satellites'
import type { BrainProgress } from './brain-progress'
import type { SpecialistUI } from '../stores/specialists'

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
  log: [{ at: 1000, text: 'reading src/index.ts' }],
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
  color: 'teal', timeLimitMin: 60,
  ...over,
})

describe('satellites', () => {
  it('places ≤ 6 dots just clear of her limb (r + 14 + half a dot) and reports overflow', () => {
    const tasks = Array.from({ length: 9 }, (_, i) =>
      task({ taskId: `t_${i}`, title: `Task ${i}` })
    )
    const orb = { x: 200, y: 200, r: 80 }
    const res = satellites({
      tasks,
      specialists: [],
      orb,
      t: 0,
      speaking: false,
      reduced: false,
      corner: false,
    })

    expect(res.dots).toHaveLength(6)
    expect(res.overflow).toBe(3)

    // r = 80 → a 34px dot (satelliteSize), centred 14px + half a dot beyond her edge: 80 + 14 + 17 = 111
    for (const dot of res.dots) {
      const dist = Math.hypot(dot.x - orb.x, dot.y - orb.y)
      expect(dot.size).toBe(34)
      expect(Math.round(dist)).toBe(80 + 14 + 17)
    }
  })

  it('does not rotate while speaking or under reduced motion', () => {
    const t1 = task({ taskId: 't1' })
    const orb = { x: 200, y: 200, r: 80 }

    const resT0 = satellites({
      tasks: [t1],
      specialists: [],
      orb,
      t: 0,
      speaking: false,
      reduced: false,
      corner: false,
    })

    const resSpeaking = satellites({
      tasks: [t1],
      specialists: [],
      orb,
      t: 10000,
      speaking: true,
      reduced: false,
      corner: false,
    })

    const resReduced = satellites({
      tasks: [t1],
      specialists: [],
      orb,
      t: 10000,
      speaking: false,
      reduced: true,
      corner: false,
    })

    const resRotating = satellites({
      tasks: [t1],
      specialists: [],
      orb,
      t: 10000,
      speaking: false,
      reduced: false,
      corner: false,
    })

    // Speaking or reduced: position remains same as t = 0
    expect(resSpeaking.dots[0].x).toBeCloseTo(resT0.dots[0].x, 3)
    expect(resSpeaking.dots[0].y).toBeCloseTo(resT0.dots[0].y, 3)

    expect(resReduced.dots[0].x).toBeCloseTo(resT0.dots[0].x, 3)
    expect(resReduced.dots[0].y).toBeCloseTo(resT0.dots[0].y, 3)

    // Normal non-speaking: rotates with t
    expect(resRotating.dots[0].x).not.toBeCloseTo(resT0.dots[0].x, 1)
  })

  it("draws a specialist's satellite in its colour, her other runs in her own", () => {
    const res = satellites({
      tasks: [task({ taskId: 't_spec', specialistId: 'sp_1' }), task({ taskId: 't_job' })],
      specialists: [specialist({ id: 'sp_1', color: 'rose' })],
      orb: { x: 200, y: 200, r: 80 }, t: 0, speaking: false, reduced: true, corner: false,
    })
    expect(res.dots.find((d) => d.id === 't_spec')?.hue).toBe('#f47fb0')
    expect(res.dots.find((d) => d.id === 't_job')?.hue).toBeUndefined()
  })

  it('grows satellites with her radius, within bounds, and keeps them small in the corner', () => {
    expect(satelliteSize(60, false)).toBe(32)
    expect(satelliteSize(200, false)).toBe(84)
    expect(satelliteSize(500, false)).toBe(110)
    expect(satelliteSize(220, true)).toBe(24)
  })

  it('uses r + 14 in the corner', () => {
    const t1 = task({ taskId: 't1' })
    const orb = { x: 400, y: 100, r: 40 }
    const res = satellites({
      tasks: [t1],
      specialists: [],
      orb,
      t: 0,
      speaking: false,
      reduced: false,
      corner: true,
    })

    const dist = Math.hypot(res.dots[0].x - orb.x, res.dots[0].y - orb.y)
    expect(Math.round(dist)).toBe(40 + 14)
  })

  it('tone needs for a waiting run', () => {
    const tWaitingApproval = task({ taskId: 't_wait1', stage: 'waiting_approval' })
    const tWaitingAnswer = task({ taskId: 't_wait2', stage: 'waiting_answer' })
    const tNeeds = task({ taskId: 't_needs', stage: 'thinking', needs: 'approval' })
    const tWorking = task({ taskId: 't_work', stage: 'thinking' })
    const tFailed = task({ taskId: 't_fail', stage: 'failed' })

    const orb = { x: 200, y: 200, r: 80 }
    const res = satellites({
      tasks: [tWaitingApproval, tWaitingAnswer, tNeeds, tWorking, tFailed],
      specialists: [],
      orb,
      t: 0,
      speaking: false,
      reduced: false,
      corner: false,
    })

    expect(res.dots.find((d) => d.id === 't_wait1')?.tone).toBe('needs')
    expect(res.dots.find((d) => d.id === 't_wait2')?.tone).toBe('needs')
    expect(res.dots.find((d) => d.id === 't_needs')?.tone).toBe('needs')
    expect(res.dots.find((d) => d.id === 't_work')?.tone).toBe('working')
    // A failed run is finished: satellites show unfinished work only (spec §7.2).
    expect(res.dots.find((d) => d.id === 't_fail')).toBeUndefined()
  })

  it('shows a blocked run with the needs tone', () => {
    const res = satellites({
      tasks: [task({ taskId: 't_blocked', stage: 'blocked' })],
      specialists: [], orb: { x: 100, y: 100, r: 20 }, t: 0,
      speaking: false, reduced: false, corner: false,
    })
    expect(res.dots[0]?.tone).toBe('needs')
  })
})
