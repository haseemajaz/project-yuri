// Layer 1: the Electron app's screens against a test daemon (fake brain, no Gemini). One app launch for the file;
// the tests run in order on it. Mirrors docs/TESTING-specialists.md sections 16–18 and the Live view fixes.

import { expect, test, type Page } from '@playwright/test'
import { startDaemon, type Daemon } from '../harness/daemon'
import { launchApp, type App } from '../harness/app'

test.describe.configure({ mode: 'serial' })

let d: Daemon | undefined
let a: App | undefined
let page: Page

const base = { instructions: 'Review carefully.', agent: 'opencode', model: 'e2e/scripted', effort: 'default', permission: 'readonly', folders: [], connectors: [], skills: [] }

test.beforeAll(async () => {
  // A dummy key: the setup gate wants one; nothing here starts a Live session, so it is never sent anywhere.
  d = await startDaemon({
    config: { ai: { gemini: { keys: ['e2e-dummy-key'] } } },
    scripts: [{ match: '#hold', steps: [{ stage: 'thinking', log: 'Working' }, { hang: true }] }],
  })
  for (const input of [
    { ...base, name: 'Frontend reviewer', goodAt: 'Reviews UI code' },
    { ...base, name: 'Backend reviewer', goodAt: 'Reviews server code' },
    { ...base, name: 'Principal staff platform reviewer', goodAt: 'A long name, to check the card layout' },
  ]) {
    const res = await d.client.request({ type: 'create_specialist', input }, 'specialist_op_result')
    expect(res.ok, JSON.stringify(res.errors)).toBe(true)
  }
  await d.client.toolCall('dispatch_subagent', { agent: 'opencode', task: 'check the ui #hold', specialist: 'Frontend reviewer' })
  await d.client.toolCall('dispatch_subagent', { agent: 'opencode', task: 'check the api #hold', specialist: 'Backend reviewer' })
  a = await launchApp(d)
  page = a.page
})

test.afterAll(async () => {
  // Each step on its own: a failed launch must still stop the daemon.
  await a?.close().catch(() => {})
  await d?.stop().catch(() => {})
})

// The rail's Team button toggles the view, so only press it when Team is not already open.
const openTeamTab = async (tab: string) => {
  if (!(await page.locator('#team').count())) await page.getByRole('button', { name: /^Team/ }).click()
  await page.getByRole('tab', { name: tab }).click()
}

test('Team → Live shows both working specialists, no tethers at rest', async () => {
  await openTeamTab('Live')
  const live = page.locator('.tm-live')
  await expect(page.locator('.tm-sum')).toContainText('2 working for Yuri')
  await expect(live.locator('.tm-node')).toHaveCount(2)
  // Either order: the first run goes right of Yuri, and which run is first is not part of the contract.
  for (const name of ['Backend reviewer', 'Frontend reviewer']) await expect(live.locator('.tm-nname', { hasText: name })).toHaveCount(1)
  await expect(live.locator('.tm-nstage').first()).toHaveText('Thinking')
  // Tethers show only while Yuri deals with a run directly (handing over: its first 4 s).
  await page.waitForTimeout(4_500)
  await expect(live.locator('.tm-tether[data-on="true"]')).toHaveCount(0)
  // Masked: Yuri's own core orb keeps turning even under reduced motion; the specialist orbs, labels and layout are stills.
  await expect(live).toHaveScreenshot('team-live.png', { mask: [live.locator('.tm-core')] })
})

test('the specialist card keeps a long name on one line and shows the model by name', async () => {
  await openTeamTab('Specialists')
  const card = page.locator('.sp-card', { hasText: 'Principal staff platform reviewer' })
  const name = card.locator('.tm-spec-name')
  const box = await name.boundingBox()
  expect(box?.height ?? 999).toBeLessThan(30)
  await expect(card.locator('.tm-spec-model')).toHaveText('Scripted (e2e)')
})

test('the specialist form groups models by provider and searches them', async () => {
  await page.getByRole('button', { name: 'New specialist' }).click()
  await page.locator('#f-model').click()
  await expect(page.locator('.ssel-group', { hasText: 'e2e' })).toBeVisible()
  await page.locator('.ssel-search').fill('scripted')
  await expect(page.locator('.ssel-option')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
})

test('a satellite on Home opens the run drawer on the right, Esc closes it', async () => {
  await page.getByRole('button', { name: 'Yuri — home' }).click()
  const sat = page.locator('.sat:not(.sat-overflow)').first()
  await expect(sat).toBeVisible()
  await sat.click()
  const drawer = page.locator('.run-drawer[data-open="true"] .run-drawer-panel')
  await expect(drawer).toBeVisible()
  const box = await drawer.boundingBox()
  const width = page.viewportSize()!.width
  expect(box!.x).toBeGreaterThan(width / 2)
  // Masked: the elapsed time and the log's timestamps change every run.
  const drawerBox = page.locator('.run-drawer')
  await expect(drawerBox).toHaveScreenshot('run-drawer.png', {
    mask: [drawerBox.locator('dt:has-text("Elapsed") + dd'), drawerBox.getByRole('log')],
  })
  await page.keyboard.press('Escape')
  await expect(page.locator('.run-drawer[data-open="true"]')).toHaveCount(0)
})
