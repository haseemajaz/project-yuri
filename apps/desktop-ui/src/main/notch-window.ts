import { BrowserWindow, globalShortcut, ipcMain, screen } from 'electron'
import {
  applyShortcut,
  chooseNotchDisplay,
  computeNotchLayout,
  foldedWidth,
  notchPlacement,
  type DisplayLike,
  type NotchLayout,
  type NotchSettings,
} from '@yuri/agent-watch'

/**
 * The notch: one fixed-size, transparent, always-on-top panel spanning the full width of the
 * built-in display, at its top edge. It never resizes or moves — the renderer draws the folded strip or the open
 * panel inside it — and it ignores the mouse except over what it draws (the renderer
 * says when, from forwarded mouse moves). It is shown inactive and takes focus only
 * when asked to (the shortcut, or a click into it), so it never steals the active app.
 */

export type NotchCommand = 'toggle' | 'open' | 'fold'

export interface NotchWindowDeps {
  preload: string
  /** Dev server URL from electron-vite, or undefined in a build. */
  rendererDevURL?: string
  rendererFile: string
  /** The shared per-window setup in main (visibility tracking, context menu, link rules). */
  prepare(win: BrowserWindow): void
  /** Persist the dragged-to positions (display id → fraction); absent when the host cannot save. */
  savePosition?(position: Record<string, number>): void
}

let win: BrowserWindow | null = null
let layout: NotchLayout | null = null
let activeShortcut: string | null = null
let current: NotchSettings | null = null
let savePositionDep: NotchWindowDeps['savePosition']
let chosenDisplay: DisplayLike | null = null
/** Set when no shortcut could be registered at all (taken at launch, say); shown in settings. */
let shortcutError: string | null = null

export function notchWindow(): BrowserWindow | null {
  return win && !win.isDestroyed() ? win : null
}

function currentLayout(): NotchLayout {
  const displays = screen.getAllDisplays().map((d) => ({ id: d.id, internal: d.internal, bounds: d.bounds, workArea: d.workArea }))
  const d = chooseNotchDisplay(displays, screen.getPrimaryDisplay().id)
  chosenDisplay = d
  return computeNotchLayout(d, current?.position?.[String(d.id)])
}

/** Set the window to span its display and tell the renderer where the shapes sit inside it. */
function apply(l: NotchLayout): void {
  const w = notchWindow()
  if (!w) return
  layout = l
  w.setBounds(l.window)
  w.webContents.send('notch-layout', l)
}

function savePosition(next: Record<string, number> | undefined): void {
  if (!current) return
  current = { ...current, position: next }
  savePositionDep?.(next ?? {})
}

function place(): void {
  const w = notchWindow()
  if (!w || !current) return
  apply(currentLayout())
  if (!layout) return
  if (!layout.hasNotch && !current.pillWithoutNotch) w.hide()
  else if (!w.isVisible()) w.showInactive()
}

export function sendNotchCommand(command: NotchCommand): void {
  const w = notchWindow()
  if (!w) return
  // The renderer decides focus: it knows whether this opened or folded the notch.
  w.webContents.send('notch-command', command)
}

function onShortcut(): void {
  sendNotchCommand('toggle')
}

const shortcutApi = {
  register: (acc: string, cb: () => void) => globalShortcut.register(acc, cb),
  unregister: (acc: string) => globalShortcut.unregister(acc),
}

/** Returns the shortcut actually in force, and why the requested one is not (if so). */
export function createNotchWindow(settings: NotchSettings, deps: NotchWindowDeps): { activeShortcut: string | null; shortcutError?: string } {
  current = settings
  savePositionDep = deps.savePosition
  win = new BrowserWindow({
    type: 'panel',
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    // Without this macOS clamps the window below the menu bar (asked for y=0, got y=30),
    // so it hangs over a full-screen app's content instead of sitting at the top edge.
    // Electron passes a frameless window's frame through unclamped when this is set.
    enableLargerThanScreen: true,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: { preload: deps.preload, sandbox: false },
  })
  deps.prepare(win)
  // ⌘W must not destroy it: with the tray gone it is the only way back. Quitting and
  // turning the notch off use destroy(), which skips this.
  win.on('close', (e) => e.preventDefault())
  win.webContents.on('render-process-gone', () => { notchWindow()?.reload() })
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: settings.showOverFullScreen })
  // An overlay, not a window the user switches to: keep it out of Mission Control / Exposé,
  // where its transparent 960×660 frame showed as an empty "Yuri" window.
  win.setHiddenInMissionControl(true)
  win.setIgnoreMouseEvents(true, { forward: true })

  if (deps.rendererDevURL) void win.loadURL(`${deps.rendererDevURL}/#/notch`)
  else void win.loadFile(deps.rendererFile, { hash: '/notch' })
  win.webContents.once('did-finish-load', place)

  screen.on('display-added', place)
  screen.on('display-removed', place)
  screen.on('display-metrics-changed', place)

  const r = applyShortcut(shortcutApi, null, settings.shortcut, onShortcut)
  activeShortcut = r.active
  shortcutError = r.active === null ? r.error ?? null : null
  return { activeShortcut, shortcutError: r.error }
}

export function destroyNotchWindow(): void {
  screen.off('display-added', place)
  screen.off('display-removed', place)
  screen.off('display-metrics-changed', place)
  if (activeShortcut) globalShortcut.unregister(activeShortcut)
  activeShortcut = null
  notchWindow()?.destroy()
  win = null
  layout = null
  current = null
  chosenDisplay = null
}

/** A settings change while the notch is up. */
export function updateNotchWindow(next: NotchSettings): { activeShortcut: string | null; shortcutError?: string } {
  const w = notchWindow()
  current = next
  if (!w) return { activeShortcut }
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: next.showOverFullScreen })
  place()
  const r = applyShortcut(shortcutApi, activeShortcut, next.shortcut, onShortcut)
  activeShortcut = r.active
  shortcutError = r.active === null ? r.error ?? null : null
  return { activeShortcut, shortcutError: r.error }
}

/** Channels the notch renderer uses; registered once, harmless while there is no notch. */
export function registerNotchIpc(): void {
  ipcMain.handle('notch-layout-get', () => layout ?? (notchWindow() ? currentLayout() : null))
  ipcMain.on('notch-interactive', (e, interactive: unknown) => {
    const w = notchWindow()
    if (!w || e.sender !== w.webContents) return
    w.setIgnoreMouseEvents(interactive !== true, { forward: true })
  })
  // A dragged notch was dropped: the renderer moved the shape itself (the window never
  // moves, or macOS reads it as a window dragged to the top edge and opens Mission
  // Control) and sends the final fraction once. Re-clamped here: the renderer is not trusted.
  ipcMain.on('notch-position-set', (e, payload: unknown) => {
    const w = notchWindow()
    const raw = (payload as { fraction?: unknown } | null)?.fraction
    if (!w || e.sender !== w.webContents || !chosenDisplay || !layout || typeof raw !== 'number' || !Number.isFinite(raw)) return
    const p = notchPlacement(chosenDisplay, raw, { foldedWidth: foldedWidth(layout.hasNotch, layout.notchWidth) })
    savePosition({ ...current?.position, [String(chosenDisplay.id)]: p.fraction })
    apply(computeNotchLayout(chosenDisplay, p.fraction))
  })
  // Double-click the folded notch: back to centre.
  ipcMain.on('notch-position-reset', (e) => {
    const w = notchWindow()
    if (!w || e.sender !== w.webContents || !chosenDisplay) return
    const rest = { ...current?.position }
    delete rest[String(chosenDisplay.id)]
    savePosition(Object.keys(rest).length ? rest : undefined)
    place()
  })
  ipcMain.on('notch-focus', (e) => {
    const w = notchWindow()
    if (w && e.sender === w.webContents) w.focus()
  })
  // Folding hands the keyboard back, so typing never goes into an invisible window.
  ipcMain.on('notch-blur', (e) => {
    const w = notchWindow()
    if (!w || e.sender !== w.webContents) return
    w.setIgnoreMouseEvents(true, { forward: true })
    if (w.isFocused()) w.blur()
  })
  ipcMain.handle('notch-shortcut-error-get', () => shortcutError)
}
