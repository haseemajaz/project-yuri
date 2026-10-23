// Standalone Agent Notch, main process. Runs the agent-watch WatchEngine on its own and shows the
// notch window; there is no Yuri daemon, no voice and no memory, and ~/.yuri is never touched
// (settings live in ~/Library/Application Support/AgentNotch/settings.json).
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import {
  AgentNotchBusy, WatchEngine, agentNotchDir, capabilitiesFor, loadNotchSettings, saveNotchSettings,
  type WatchedAgent,
} from '@yuri/agent-watch/node'
import { mergeNotchSettings, type NotchSettings } from '@yuri/agent-watch'
// desktop-ui's window module is pure Electron + agent-watch geometry; reused in place, not copied.
import {
  createNotchWindow, destroyNotchWindow, notchWindow, registerNotchIpc, sendNotchCommand, updateNotchWindow,
} from '../../../desktop-ui/src/main/notch-window'
import { AGENT_IDS, standaloneStatus, type AgentId, type WireRequest, type WireStatus } from '../shared/engineToHost'
import type { EngineState } from '../shared/api'

const SETTINGS_PATH = join(agentNotchDir(), 'settings.json')
const BIND_RETRY_MS = 30_000
const STATE_DEBOUNCE_MS = 100
const rendererDevURL = process.env['ELECTRON_RENDERER_URL']

const isAgent = (v: unknown): v is AgentId => typeof v === 'string' && (AGENT_IDS as readonly string[]).includes(v)

/** This app is the notch, so its master switch is not the user's to turn off. */
const forceEnabled = (s: NotchSettings): NotchSettings => (s.enabled ? s : { ...s, enabled: true })

let settings: NotchSettings = forceEnabled(loadNotchSettings(SETTINGS_PATH))
let bound = false
let bindError: string | undefined
let bindTimer: ReturnType<typeof setInterval> | null = null
let stateTimer: ReturnType<typeof setTimeout> | null = null
const engine = new WatchEngine()

function snapshot(): EngineState {
  return {
    sessions: engine.sessions(),
    requests: engine.pending() as WireRequest[],
    bound,
    ...(bindError ? { error: bindError } : {}),
  }
}

function pushState(): void {
  if (stateTimer) return
  stateTimer = setTimeout(() => {
    stateTimer = null
    notchWindow()?.webContents.send('agent-notch-state', snapshot())
  }, STATE_DEBOUNCE_MS)
}

async function startEngine(): Promise<void> {
  try {
    await engine.start(settings)
    bound = true
    bindError = undefined
    if (bindTimer) clearInterval(bindTimer)
    bindTimer = null
  } catch (err) {
    bound = false
    // Another notch (Yuri's) holds AgentNotch/hook.sock: keep trying, the other app may quit.
    bindError = err instanceof AgentNotchBusy ? 'Another app is already watching your agents.' : err instanceof Error ? err.message : String(err)
    if (!bindTimer) {
      bindTimer = setInterval(() => { void startEngine() }, BIND_RETRY_MS)
      bindTimer.unref?.()
    }
  }
  pushState()
}

async function statusWire(): Promise<WireStatus> {
  const s = await engine.status()
  const out = {} as WireStatus
  for (const id of AGENT_IDS) out[id] = { ...s[id], capabilities: capabilitiesFor(id) }
  return standaloneStatus(out)
}

function registerIpc(): void {
  registerNotchIpc()
  ipcMain.handle('agent-notch-state-get', () => snapshot())
  ipcMain.handle('agent-notch-status-get', () => statusWire())
  ipcMain.handle('agent-notch-plan', (_e, agent: unknown) => {
    if (!isAgent(agent)) return null
    try { return engine.plan(agent as WatchedAgent) } catch { return null }
  })
  ipcMain.handle('agent-notch-install', async (_e, agent: unknown) => {
    if (isAgent(agent)) { try { engine.install(agent as WatchedAgent) } catch (err) { console.error('[notch] install failed:', err) } }
    return statusWire()
  })
  ipcMain.handle('agent-notch-remove', async (_e, agent: unknown) => {
    if (isAgent(agent)) { try { engine.remove(agent as WatchedAgent) } catch (err) { console.error('[notch] remove failed:', err) } }
    return statusWire()
  })
  ipcMain.on('agent-notch-answer', (_e, id: unknown, choiceId: unknown) => {
    if (typeof id !== 'string' || typeof choiceId !== 'string') return
    if (choiceId === 'release') engine.answer(id, { release: true })
    else if (choiceId === 'once' || choiceId === 'always' || choiceId === 'reject') engine.answer(id, { reply: choiceId })
  })
  ipcMain.on('agent-notch-answer-question', (_e, id: unknown, answers: unknown) => {
    if (typeof id !== 'string' || typeof answers !== 'object' || answers === null || Array.isArray(answers)) return
    const a: Record<string, string> = {}
    for (const [k, v] of Object.entries(answers)) if (typeof v === 'string') a[k] = v
    engine.answer(id, { answers: a })
  })
  ipcMain.handle('notch-settings-get', () => settings)
  ipcMain.handle('notch-settings-set', (_e, patch: unknown) => {
    const next = forceEnabled(mergeNotchSettings(settings, typeof patch === 'object' && patch !== null ? patch as Partial<NotchSettings> : {}))
    const r = updateNotchWindow(next)
    // A shortcut another app owns is not saved; the one still in force is.
    settings = r.shortcutError ? { ...next, shortcut: r.activeShortcut ?? settings.shortcut } : next
    saveNotchSettings(settings, SETTINGS_PATH)
    engine.update(settings)
    notchWindow()?.webContents.send('notch-settings-changed', settings)
    pushState()
    return { settings, ...(r.shortcutError ? { shortcutError: r.shortcutError } : {}) }
  })
}

function openNotch(): void {
  createNotchWindow(settings, {
    preload: join(__dirname, '../preload/index.js'),
    rendererDevURL,
    rendererFile: join(__dirname, '../renderer/index.html'),
    prepare(win: BrowserWindow) {
      // Links leave for the browser; the notch never navigates.
      win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: 'deny' } })
      win.webContents.on('will-navigate', (e, url) => { if (url !== win.webContents.getURL()) e.preventDefault() })
    },
  })
}

// Second launch: bring the notch up instead of fighting over the socket.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => sendNotchCommand('open'))
  app.whenReady().then(async () => {
    app.dock?.hide()
    registerIpc()
    engine.on('sessions', pushState)
    engine.on('request', pushState)
    engine.on('resolved', pushState)
    openNotch()
    await startEngine()
  }).catch((err) => { console.error('[notch] failed to start:', err); app.quit() })
}

// The notch is the whole app: no windows is normal, so never quit on it.
app.on('window-all-closed', () => { /* stay */ })
app.on('before-quit', () => {
  if (bindTimer) clearInterval(bindTimer)
  destroyNotchWindow()
  void engine.stop()
})
