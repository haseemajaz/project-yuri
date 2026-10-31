// Layer 0-live: Yuri's REAL behaviour with real Gemini Live and typed text (no audio), opt-in.
//   YURI_E2E_LIVE=1 pnpm --filter @yuri/e2e e2e:live
// Spends three Live turns per run (a separate bucket from the cheap flash models, CLAUDE.md §6). The fake brain
// still does the work, so nothing else is paid for. Assertions are on what she DID — which tool, which specialist,
// which group — and the state that followed, never on her wording.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startDaemon, type Daemon } from '../../harness/daemon'
import type { Msg } from '../../harness/client'

const LIVE = process.env.YURI_E2E_LIVE === '1'
// A Live turn's tool call usually lands in 3–10 s; give the model room without hiding a hang.
const TURN_MS = 45_000

const base = { instructions: 'Review carefully and report findings.', agent: 'opencode', model: 'e2e/scripted', effort: 'default', permission: 'readonly', folders: [], connectors: [], skills: [] }
const frontend = { ...base, name: 'Frontend reviewer', goodAt: 'Reviews React/TypeScript UI code: components, styling, accessibility' }
const backend = { ...base, name: 'Backend reviewer', goodAt: 'Reviews server code: APIs, databases, SQL migrations, security' }

let d: Daemon

/** Sends a typed turn and collects the dispatch_subagent calls she makes for it. */
async function turn(text: string, expectCalls: number): Promise<Array<Record<string, any>>> {
  const from = d.client.received.length
  d.client.send({ type: 'user_text', text })
  const calls = () => d.client.received.slice(from).filter((m: Msg) => m.type === 'backend_tool_start' && m.call?.name === 'dispatch_subagent')
  const deadline = Date.now() + TURN_MS
  while (calls().length < expectCalls && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250))
  // A moment more, so a surplus call (one she should not have made) is caught too.
  await new Promise((r) => setTimeout(r, 2_000))
  return calls().map((m) => m.call.args ?? {})
}

const named = (args: Record<string, any>, who: string) => String(args.specialist ?? '').toLowerCase().includes(who)

describe.skipIf(!LIVE)('Yuri with real Gemini (typed text)', () => {
  beforeAll(async () => {
    d = await startDaemon({
      live: true,
      scripts: [
        { match: 'Your role: Frontend reviewer', steps: [{ stage: 'thinking', log: 'Reading components' }, { delay: 200 }, { answer: 'Frontend: two contrast issues.' }] },
        { match: 'Your role: Backend reviewer', steps: [{ stage: 'thinking', log: 'Reading migrations' }, { delay: 200 }, { answer: 'Backend: one missing index.' }] },
      ],
    })
    for (const input of [frontend, backend]) {
      const res = await d.client.request({ type: 'create_specialist', input }, 'specialist_op_result')
      expect(res.ok, JSON.stringify(res.errors)).toBe(true)
    }
    d.client.send({ type: 'start_session' })
    await d.client.waitFor('session', (m) => m.active === true, 30_000)
  }, 90_000)

  afterAll(async () => {
    d?.client.send({ type: 'stop_session' })
    await d?.stop()
  })

  it('hands work to the specialist the user names', async () => {
    const calls = await turn('Ask the frontend reviewer to review the settings page components for accessibility problems.', 1)
    expect(calls).toHaveLength(1)
    expect(named(calls[0]!, 'frontend')).toBe(true)
    await d.client.waitFor('brain_tasks', (m) => m.tasks?.some((t: any) => !!t.specialistId && t.stage === 'done'), 30_000)
  }, 90_000)

  it('picks the specialist by its good-at line when none is named', async () => {
    const calls = await turn('Can someone check our new SQL migrations for problems before I merge them?', 1)
    expect(calls).toHaveLength(1)
    expect(named(calls[0]!, 'backend')).toBe(true)
  }, 90_000)

  it('splits a request across two specialists as one group', async () => {
    const calls = await turn('Review the login change with both the frontend reviewer and the backend reviewer, and give me one combined answer.', 2)
    expect(calls).toHaveLength(2)
    expect(calls.some((a) => named(a, 'frontend'))).toBe(true)
    expect(calls.some((a) => named(a, 'backend'))).toBe(true)
    const groups = calls.map((a) => String(a.group ?? ''))
    expect(groups[0]).not.toBe('')
    expect(groups[0]).toBe(groups[1])
  }, 90_000)
})
