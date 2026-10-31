// Layer 0: specialists through the real daemon (fake brain, no Gemini). Mirrors docs/TESTING-specialists.md
// sections 2 (create & validate), 4–5 (dispatch), 12 (cards), 19 (groups).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startDaemon, type Daemon } from '../harness/daemon'
import type { Msg } from '../harness/client'

const reviewer = {
  name: 'Code reviewer', goodAt: 'Reviews a diff for bugs', instructions: 'Review carefully.',
  agent: 'opencode', model: 'e2e/scripted', effort: 'default', permission: 'readonly',
  folders: [], connectors: [], skills: [],
}

let d: Daemon

// Scripts match on a unique #tag: the fake brain sees the whole prompt, and a specialist's role block (its
// good-at line) would otherwise match a generic word like "review" in every run.

const taskWith = (pred: (t: any) => boolean) => (m: Msg) => Array.isArray(m.tasks) && m.tasks.some(pred)

beforeAll(async () => {
  d = await startDaemon({
    scripts: [
      { match: '#review', steps: [{ stage: 'thinking', log: 'Reading the diff' }, { delay: 50 }, { usage: { costUsd: 0.01, tokensIn: 500, tokensOut: 80 } }, { answer: 'Two issues found.' }] },
      { match: '#tidy', steps: [{ stage: 'using_tool', detail: 'edit src/a.ts' }, { permission: { kind: 'edit', target: 'src/a.ts' } }, { answer: 'Tidied.' }] },
      { match: '#slow', steps: [{ stage: 'thinking' }, { hang: true }] },
    ],
  })
})

afterAll(async () => {
  await d?.stop()
})

describe('specialists, end to end', () => {
  it('creates a specialist on opencode with Default effort (the effort check accepts it)', async () => {
    const res = await d.client.request({ type: 'create_specialist', input: reviewer }, 'specialist_op_result')
    expect(res.errors).toBeUndefined()
    expect(res.ok).toBe(true)
    await d.client.waitFor('specialists_state', (m) => m.specialists?.some((s: any) => s.name === 'Code reviewer'))
  })

  it('refuses an invalid specialist with field errors', async () => {
    const res = await d.client.request({ type: 'create_specialist', input: { ...reviewer, name: '', model: 'nope/missing' } }, 'specialist_op_result')
    expect(res.ok).toBe(false)
    expect(Object.keys(res.errors ?? {})).toEqual(expect.arrayContaining(['name']))
  })

  it('dispatches a named specialist and reports its stages to done', async () => {
    const res = await d.client.toolCall('dispatch_subagent', { agent: 'opencode', task: 'review the latest diff #review', specialist: 'Code reviewer' })
    expect(res.result?.success).toBe(true)
    const done = await d.client.waitFor('brain_tasks', taskWith((t) => !!t.specialistId && t.title?.includes('review the latest diff') && t.stage === 'done'), 20_000)
    const task = done.tasks.find((t: any) => t.title?.includes('review the latest diff'))
    expect(task.agent).toBe('opencode')
  })

  it('raises a permission card for the run and finishes once it is allowed', async () => {
    const res = await d.client.toolCall('dispatch_subagent', { agent: 'opencode', task: 'tidy up src/a.ts #tidy', specialist: 'Code reviewer' })
    expect(res.result?.success).toBe(true)
    const card = await d.client.waitFor('permission_request', (m) => String(m.request?.id ?? m.id ?? '').startsWith('fperm_'), 20_000)
    const id = card.request?.id ?? card.id
    d.client.send({ type: 'permission_reply', id, reply: 'once' })
    await d.client.waitFor('brain_tasks', taskWith((t) => t.title?.includes('tidy up') && t.stage === 'done'), 20_000)
  })

  it('cancels a running specialist job from the UI', async () => {
    await d.client.toolCall('dispatch_subagent', { agent: 'opencode', task: 'slow investigation #slow', specialist: 'Code reviewer' })
    const running = await d.client.waitFor('brain_tasks', taskWith((t) => t.title?.includes('slow investigation') && t.stage === 'thinking'), 20_000)
    const taskId = running.tasks.find((t: any) => t.title?.includes('slow investigation')).taskId
    d.client.send({ type: 'cancel_brain_task', taskId })
    await d.client.waitFor('brain_tasks', taskWith((t) => t.taskId === taskId && ['cancelled', 'failed'].includes(t.stage)), 20_000)
  })

  it('runs a group of two specialists in parallel', async () => {
    const a = await d.client.toolCall('dispatch_subagent', { agent: 'opencode', task: 'review the frontend part #review', specialist: 'Code reviewer', group: 'pr-42' })
    const b = await d.client.toolCall('dispatch_subagent', { agent: 'opencode', task: 'review the backend part #review', specialist: 'Code reviewer', group: 'pr-42' })
    expect(a.result?.result).toContain('in group "pr-42"')
    expect(b.result?.result).toContain('in group "pr-42"')
    await d.client.waitFor('brain_tasks', taskWith((t) => t.title?.includes('frontend part') && t.stage === 'done'), 20_000)
    await d.client.waitFor('brain_tasks', taskWith((t) => t.title?.includes('backend part') && t.stage === 'done'), 20_000)
  })
})
