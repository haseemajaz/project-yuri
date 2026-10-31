// apps/e2e/harness/app.ts
//
// Layer 1: launches the built Electron app (apps/desktop-ui/out) against a test daemon from harness/daemon.ts.
// Nothing in the app changes for this: run unpackaged, main never forks a daemon of its own and reads the port and
// token from ~/.yuri (setup-state.ts) — with HOME set to the daemon's temp home, that is the test daemon.

import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Daemon } from './daemon'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const DESKTOP = path.join(REPO, 'apps/desktop-ui')
const MAIN = path.join(DESKTOP, 'out/main/index.js')

export interface App {
  app: ElectronApplication
  /** The main window (the one with the rail), not the hidden tray or notch windows. */
  page: Page
  close(): Promise<void>
}

/** Electron's own binary, as the desktop app depends on it. */
function electronBinary(): string {
  const req = createRequire(path.join(DESKTOP, 'package.json'))
  try {
    return req('electron') as unknown as string
  } catch {
    // A fresh worktree install can leave electron's path.txt unwritten while dist/ is complete; the binary's
    // place inside dist is fixed on macOS.
    const bin = path.join(path.dirname(req.resolve('electron/package.json')), 'dist/Electron.app/Contents/MacOS/Electron')
    if (fs.existsSync(bin)) return bin
    throw new Error('Electron is not installed: run `pnpm install` (or rebuild the electron package).')
  }
}

export async function launchApp(daemon: Daemon, size = { width: 1440, height: 900 }): Promise<App> {
  if (!fs.existsSync(MAIN)) throw new Error(`No app build at ${MAIN}: run \`pnpm --filter @yuri/desktop-ui build\` first.`)
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || /^(YURI_|GEMINI_|GOOGLE_|ANTHROPIC_|OPENAI_|OPENCODE_|ELECTRON_RENDERER_URL)/.test(k)) continue
    env[k] = v
  }
  const app = await electron.launch({
    executablePath: electronBinary(),
    args: [MAIN],
    cwd: daemon.home,
    env: { ...env, HOME: daemon.home, NODE_ENV: 'production' },
  })

  // The setup gate waits on the OS microphone answer (main's `media-permission` handler →
  // systemPreferences). Answer "granted" inside this test app's main process only, then reload.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('media-permission')
    ipcMain.handle('media-permission', () => 'granted')
  })

  const page = await mainWindow(app)
  await page.setViewportSize(size)
  // Orbs and satellites draw one still each under reduced motion, so screenshots are stable.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await page.locator('nav.rail').waitFor({ timeout: 20_000 })

  return {
    app,
    page,
    async close() {
      await app.close().catch(() => {})
    },
  }
}

async function mainWindow(app: ElectronApplication): Promise<Page> {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    for (const p of app.windows()) {
      if (await p.locator('nav.rail').count().catch(() => 0)) return p
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`No main window with the rail. Windows: ${app.windows().map((w) => w.url()).join(', ')}`)
}
