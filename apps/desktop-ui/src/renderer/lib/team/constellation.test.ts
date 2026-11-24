import { describe, expect, it } from 'vitest'
import { consSizes, constellation, layoutConstellation, nodeTone, routineName } from './constellation'
import type { BrainProgress } from '../brain-progress'
import type { SpecialistUI } from '../../stores/specialists'
import type { AgentInfo } from '../brain-choice'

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
  color: 'teal', timeLimitMin: 60,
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

  it('names a routine run by the routine, not its prompt', () => {
    const t = task({
      kind: 'routine',
      title: 'This runs unattended for the routine "Morning briefing" — nobody is watching, so stay read-only',
    })
    const { nodes } = constellation({ tasks: [t], specialists: [], now: 1000 })
    expect(nodes[0].label).toBe('Morning briefing')
    expect(nodes[0].initials).toBe('RT')
    expect(nodes[0].kind).toBe('worker')
    expect(routineName('no quotes here')).toBeNull()
  })

  it('gives each node a stage line and an agent line', () => {
    const t = task({ stage: 'waiting_approval', specialistId: 'sp_1' })
    const { nodes } = constellation({ tasks: [t], specialists: [specialist()], now: 1000 })
    expect(nodes[0].stage).toBe('Waiting for your OK')
    expect(nodes[0].sub).toBe('Claude Code · sonnet')
    expect(nodes[0].kind).toBe('spec')
  })

  it('uses model display name when agents are provided, falling back to the last segment otherwise', () => {
    const agents: AgentInfo[] = [{
      agent: 'opencode',
      status: { state: 'ready' },
      capabilities: { toolFreeRuns: true, approvals: 'cards' },
      models: [{ model: 'e2e/scripted', label: 'Scripted (e2e)', efforts: [] }],
      defaults: {},
      enabled: true,
    }]
    const t = task({ agent: 'opencode', model: 'e2e/scripted' })

    const withAgents = constellation({ tasks: [t], specialists: [], now: 1000, agents })
    expect(withAgents.nodes[0].sub).toBe('opencode · Scripted (e2e)')

    const withoutAgents = constellation({ tasks: [t], specialists: [], now: 1000 })
    expect(withoutAgents.nodes[0].sub).toBe('opencode · scripted')
  })

  it("colours a specialist's node with its colour and leaves her other runs in her own", () => {
    const { nodes } = constellation({
      tasks: [task({ taskId: 't_spec', specialistId: 'sp_1' }), task({ taskId: 't_job' })],
      specialists: [specialist({ color: 'violet' })],
      now: 1000,
    })
    expect(nodes.find((n) => n.id === 't_spec')?.hue).toBe('#b38cf5')
    expect(nodes.find((n) => n.id === 't_job')?.hue).toBeUndefined()
  })

  it('grows orbs with the view and draws Yuri in while anyone works', () => {
    const small = consSizes(600, 360)
    const big = consSizes(1400, 800)
    expect(big.node).toBeGreaterThan(small.node)
    expect(small.node).toBeGreaterThanOrEqual(72)
    expect(big.node).toBeLessThanOrEqual(130)
    expect(consSizes(1400, 800, 2).core).toBeLessThan(consSizes(1400, 800, 0).core)
  })

  it('lays nodes on two arcs either side of Yuri, clear of her and inside the view', () => {
    const ids = Array.from({ length: 6 }, (_, i) => `t_${i}`)
    const w = 1100
    const h = 560
    const { cx, cy, points } = layoutConstellation(ids, w, h)
    expect(cx).toBe(550)
    expect(points).toHaveLength(6)
    expect(points.filter((p) => p.x > cx)).toHaveLength(3)
    expect(points.filter((p) => p.x < cx)).toHaveLength(3)
    expect(points.find((p) => p.id === 't_0')!.x).toBeGreaterThan(cx)
    for (const p of points) {
      expect(Math.hypot(p.x - cx, p.y - cy)).toBeGreaterThan(110)
      expect(p.x).toBeGreaterThanOrEqual(110)
      expect(p.x).toBeLessThanOrEqual(w - 110)
    }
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
