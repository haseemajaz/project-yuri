// Layer 0: the model list the app draws display names and the form's picker from.
import { afterAll, beforeAll, expect, it } from 'vitest'
import { startDaemon, type Daemon } from '../harness/daemon'

let d: Daemon
beforeAll(async () => { d = await startDaemon() })
afterAll(async () => { await d?.stop() })

it('answers get_thinker_models quickly with the stand-in opencode models, without starting opencode', async () => {
  const t0 = Date.now()
  d.client.send({ type: 'get_thinker_models' })
  const res = await d.client.next('thinker_models', () => true, 10_000)
  expect(Date.now() - t0).toBeLessThan(5_000)
  const oc = res.agents?.find((a: any) => a.agent === 'opencode')
  expect(oc?.models?.map((m: any) => m.label)).toContain('Scripted (e2e)')
  // Test mode never downloads or runs the real opencode into the temp HOME.
  const fs = await import('node:fs')
  expect(fs.existsSync(`${d.home}/.yuri/opencode`)).toBe(false)
})
