import { app, BrowserWindow, shell, session, Tray, Menu, nativeImage, ipcMain, desktopCapturer, systemPreferences, dialog } from 'electron'

app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer')
import { join, resolve, sep } from 'path'
import { homedir } from 'os'
import { fork, ChildProcess } from 'child_process'
import { Socket } from 'net'
import { readSetupState } from './setup-state'
import { existsSync } from 'fs'



let isQuitting = false
let tray: Tray | null = null

// Set by electron-vite dev only; absent in a packaged build, where we load from disk.
const rendererDevURL = process.env.ELECTRON_RENDERER_URL

let miniWindow: BrowserWindow | null = null
let mainWindow: BrowserWindow | null = null
let daemonProcess: ChildProcess | null = null

/** Why the daemon failed to start, for the dialog shown after waitForDaemon gives up. */
let daemonFailure: string | null = null

function spawnDaemon(): void {
    const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged

    // In dev mode, turbo dev already starts the daemon - don't spawn a second one
    if (isDev) {
        console.log('[YURI:main] Dev mode: skipping daemon spawn (turbo manages it)')
        return
    }

    // fork() takes a MODULE PATH, not a command. It used to be called as
    // fork('node', [daemonPath]), which asks Node to run a module literally named
    // `node` — so every packaged build died with
    //   Cannot find module '<cwd>/node'
    // and the app came up with no daemon at all: no ~/.yuri/config.json, no
    // SQLite, nothing persisted.
    //
    // Passing the bundle directly also drops the dependency on a system Node
    // being installed and on PATH. Electron's fork() runs the child with its own
    // binary under ELECTRON_RUN_AS_NODE, so the daemon uses the Node that ships
    // inside the app. That is why its native modules are staged against
    // Electron's ABI — see scripts/stage-daemon-deps.mjs.
    const daemonPath = join(process.resourcesPath, 'daemon', 'dist', 'index.cjs')

    if (!existsSync(daemonPath)) {
        daemonFailure = `The daemon bundle is missing from the app (${daemonPath}).`
        console.error(`[YURI:main] ${daemonFailure}`)
        return
    }

    try {
        daemonProcess = fork(daemonPath, [], {
            // cwd matters: the daemon resolves its external modules by walking up
            // from here, and Resources/daemon/node_modules is what the packaged
            // app ships.
            cwd: join(process.resourcesPath, 'daemon'),
            env: { ...process.env },
            stdio: 'pipe',
        })
    } catch (err) {
        daemonFailure = `Could not start the daemon: ${(err as Error).message}`
        console.error(`[YURI:main] ${daemonFailure}`)
        return
    }

    daemonProcess.stdout?.on('data', (data: Buffer) => {
        console.log(data.toString().trim())
    })

    // Keep the tail of stderr: when the daemon dies on startup this is the only
    // explanation anyone gets, and it is what the failure dialog shows.
    let stderrTail = ''
    daemonProcess.stderr?.on('data', (data: Buffer) => {
        const text = data.toString()
        stderrTail = (stderrTail + text).slice(-2000)
        console.error(text.trim())
    })

    // Without a listener, an 'error' here is an unhandled EventEmitter error and
    // takes the main process with it.
    daemonProcess.on('error', (err) => {
        daemonFailure = `Could not start the daemon: ${err.message}`
        console.error(`[YURI:main] ${daemonFailure}`)
        daemonProcess = null
    })

    daemonProcess.on('exit', (code) => {
        console.log(`[YURI:main] Daemon exited with code ${code}`)
        if (code !== 0 && code !== null) {
            const detail = stderrTail.trim().split('\n').slice(-4).join('\n')
            daemonFailure = `The daemon exited with code ${code}.` + (detail ? `\n\n${detail}` : '')
        }
        daemonProcess = null
    })
}

function checkPort(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = new Socket()
        socket.setTimeout(300)

        socket.on('connect', () => {
            socket.destroy()
            resolve(true)
        })

        socket.on('error', () => {
            socket.destroy()
            resolve(false)
        })

        socket.on('timeout', () => {
            socket.destroy()
            resolve(false)
        })

        socket.connect(port, 'localhost')
    })
}

function waitForDaemon(port: number, retries = 30, interval = 500): Promise<void> {
    return new Promise((resolve, reject) => {
        let attempts = 0

        const check = () => {
            attempts++
            const socket = new Socket()
            socket.setTimeout(300)

            socket.on('connect', () => {
                socket.destroy()
                resolve()
            })

            socket.on('error', () => {
                socket.destroy()
                if (attempts >= retries) {
                    reject(new Error(`Daemon did not start after ${retries} attempts`))
                } else {
                    setTimeout(check, interval)
                }
            })

            socket.on('timeout', () => {
                socket.destroy()
                if (attempts >= retries) {
                    reject(new Error(`Daemon did not start after ${retries} attempts`))
                } else {
                    setTimeout(check, interval)
                }
            })

            socket.connect(port, 'localhost')
        }

        check()
    })
}


/**
 * Tell a window whether it is actually on screen.
 *
 * Chromium's own answer is wrong for us: a BrowserWindow created with
 * `show: false` and never shown reports `document.visibilityState === 'visible'`
 * (verified on Electron 35 — `hide()`, `showInactive()+hide()` and `minimize()`
 * all leave it 'visible'; only a real `show()` followed by `hide()` flips it,
 * and that flashes the window at the user). The tray window is built at startup
 * and usually never opened, so its renderer was animating the orb at full rate
 * for the whole session — a measured ~18% CPU, plus its share of the GPU
 * process, for pixels nobody could see.
 *
 * `isVisible()` in main is authoritative, so main pushes it. The renderer
 * assumes visible until the first message, which keeps the main window drawing
 * immediately on launch; the correction arrives a frame or two later.
 */
function trackVisibility(win: BrowserWindow) {
    const push = () => {
        if (win.isDestroyed()) return
        win.webContents.send('window-visibility', win.isVisible() && !win.isMinimized())
    }
    // did-finish-load, not ready-to-show: a window that is never shown never
    // fires ready-to-show, which is precisely the case this exists for.
    win.webContents.on('did-finish-load', push)
    // Listed one by one rather than looped: BrowserWindow.on is overloaded per
    // event name, so a union of names matches no overload.
    win.on('show', push)
    win.on('hide', push)
    win.on('minimize', push)
    win.on('restore', push)
}

/**
 * Wake a window that macOS hid and Chromium never woke up.
 *
 * cmd-H correctly marks the page hidden and stops its frame loop. Coming back
 * does not reliably undo it: on Electron 35 the page can sit at
 * visibilityState 'hidden' with requestAnimationFrame dead — measured at 0
 * ticks in 2s — while main's own `isVisible()` says true. The window is on
 * screen and frozen. This predates the visibility gate: a bare
 * `document.hidden` guard was stuck exactly the same way, because the page
 * never gets told it is visible again.
 *
 * Of the repairs tried (setBackgroundThrottling, focus, moveTop, invalidate,
 * a bounds nudge, an opacity nudge) only hide-then-show actually clears it.
 * That is a visible flash, so it is spent only on a window we have PROVEN is
 * in the bad state — main says visible, the page says hidden. In the normal
 * case this costs one `document.visibilityState` read and does nothing.
 */
/** Long enough for macOS to process the hide before the show. Measured: 50ms
 *  and 150ms both wake the renderer, 0ms is a no-op (the two calls coalesce
 *  and nothing happens) and 300ms lets the hidden state reassert. */
const WAKE_CYCLE_MS = 150

const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms) })

/** Whether the RENDERER thinks it is hidden, as opposed to what main believes. */
async function pageIsHidden(win: BrowserWindow): Promise<boolean> {
    try {
        return (await win.webContents.executeJavaScript('document.visibilityState', true)) === 'hidden'
    } catch {
        return false  // window went away mid-check; nothing to repair
    }
}

let unfreezing = false
async function unfreezeIfStuck(win: BrowserWindow) {
    if (unfreezing || win.isDestroyed()) return
    if (!win.isVisible() || win.isMinimized()) return
    if (!(await pageIsHidden(win))) return
    // Re-check after the await: the user may have hidden it again since.
    if (win.isDestroyed() || !win.isVisible() || win.isMinimized()) return

    unfreezing = true
    console.log('[YURI:main] Window on screen but frozen after unhide — cycling it to wake the renderer')
    try {
        // The cycle does not always take: it landed 3 times in 4 under test, so
        // the result is verified and retried rather than assumed.
        for (let attempt = 0; attempt < 3; attempt++) {
            if (win.isDestroyed() || !win.isVisible()) break
            win.hide()
            await pause(WAKE_CYCLE_MS)
            if (win.isDestroyed()) break
            win.show()
            await pause(500)
            if (win.isDestroyed() || !(await pageIsHidden(win))) break
        }
    } finally {
        unfreezing = false
    }
}

/** macOS only: nothing else hides an app out from under its renderer. */
function watchForFrozenWindows() {
    if (process.platform !== 'darwin') return
    const wake = () => {
        // A beat for the unhide to settle, or we read a transient 'hidden'
        // and cycle a window that was about to recover on its own.
        setTimeout(() => {
            for (const w of BrowserWindow.getAllWindows()) void unfreezeIfStuck(w)
        }, 400)
    }
    app.on('did-become-active', wake)
    app.on('activate', wake)
    app.on('browser-window-focus', wake)
}

function createMiniWindow() {
    miniWindow = new BrowserWindow({
        width: 350,
        height: 450,
        show: false,
        frame: false,
        resizable: false,
        alwaysOnTop: true,
        fullscreenable: false,
        icon: join(__dirname, 'app-logo.png'),
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
        },
    })

    trackVisibility(miniWindow)

    miniWindow.on('blur', () => {
        miniWindow?.hide()
    })

    // electron-vite injects the dev server's actual URL; the port shifts when 5173 is taken
    if (rendererDevURL) {
        miniWindow.loadURL(`${rendererDevURL}/#/mini`)
    } else {
        miniWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'mini' })
    }
}

function toggleMiniWindow(bounds: any) {
    if (!miniWindow) createMiniWindow()

    if (miniWindow?.isVisible()) {
        miniWindow.hide()
        return
    }

    showMiniWindowAt(bounds)
}

function showMiniWindowAt(bounds: any) {
    if (!miniWindow) createMiniWindow()

    const { screen } = require('electron')
    const { x, y, width, height } = bounds

    // Calculate position centered on tray icon
    const winX = Math.round(x + (width / 2) - (350 / 2))
    const winY = Math.round(y + height)

    // Ensure window stays within screen bounds
    const primaryDisplay = screen.getPrimaryDisplay()
    const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize

    const finalX = Math.max(0, Math.min(winX, screenWidth - 350))
    const finalY = Math.max(0, Math.min(winY, screenHeight - 450))

    miniWindow?.setPosition(finalX, finalY, false)

    // On macOS, if main window is in fullscreen, ensure mini window appears in the correct space
    if (process.platform === 'darwin' && mainWindow?.isFullScreen()) {
        mainWindow.setFullScreen(false)
        // Small delay to allow fullscreen transition
        setTimeout(() => {
            miniWindow?.show()
            miniWindow?.focus()
            miniWindow?.setAlwaysOnTop(true, 'screen-saver')
            miniWindow?.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
        }, 150)
    } else {
        miniWindow?.show()
        miniWindow?.focus()
        if (process.platform === 'darwin') {
            miniWindow?.setAlwaysOnTop(true, 'screen-saver')
            miniWindow?.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
        }
    }
}

function createWindow(): void {
    const iconPath = join(__dirname, '..', '..', 'app-logo.png')
    mainWindow = new BrowserWindow({
        width: 1000,
        height: 700,
        minWidth: 400,
        minHeight: 500,
        title: 'Yuri',
        show: false,
        fullscreenable: true,
        icon: iconPath,
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
        },
    })

    trackVisibility(mainWindow)

    mainWindow.on('ready-to-show', () => {
        mainWindow?.show()
    })

    mainWindow.on('close', (event) => {
        if (!isQuitting) {
            event.preventDefault()
            mainWindow?.hide()
        }
    })

    if (process.platform === 'darwin') {
        mainWindow.on('enter-full-screen', () => {
            console.log('[YURI:main] Main window entered full-screen')
        })

        mainWindow.on('leave-full-screen', () => {
            console.log('[YURI:main] Main window left full-screen')
        })
    }



    mainWindow.webContents.setWindowOpenHandler((details) => {
        shell.openExternal(details.url)
        return { action: 'deny' }
    })

    if (rendererDevURL) {
        mainWindow.loadURL(rendererDevURL)
        mainWindow.webContents.openDevTools()
    } else {
        mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
    }
}

app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
        const allowed = ['media', 'mediaKeySystem', 'display-capture', 'notifications']
        callback(allowed.includes(permission))
    })

    // Electron requires a display-media handler for navigator.mediaDevices.getDisplayMedia()
    // to resolve at all — without it the renderer call silently rejects (the "Start Seeing"
    // button appears to do nothing). Auto-pick the primary screen so screen-share is one click.
    session.defaultSession.setDisplayMediaRequestHandler(
        (_request, callback) => {
            desktopCapturer
                .getSources({ types: ['screen'] })
                .then((sources) => {
                    if (!sources.length) {
                        console.error('[YURI:main] No screen sources available (check macOS Screen Recording permission).')
                        // Electron types require a video source; cast through unknown to deny cleanly.
                        callback({} as unknown as Electron.Streams)
                        return
                    }
                    console.log(`[YURI:main] Screen share → sharing "${sources[0].name}"`)
                    callback({ video: sources[0] })
                })
                .catch((err) => {
                    console.error('[YURI:main] desktopCapturer.getSources failed:', err)
                    callback({} as unknown as Electron.Streams)
                })
        },
        // Prefer the OS-native picker where the platform/Electron supports it.
        { useSystemPicker: true },
    )

    if (process.platform === 'darwin') {
        const screenAccess = systemPreferences.getMediaAccessStatus('screen')
        console.log(`[YURI:main] macOS Screen Recording permission: ${screenAccess}`)
    }
    const port = parseInt(process.env.YURI_PORT || '9600', 10)
    const alreadyRunning = await checkPort(port)

    if (!alreadyRunning) {
        spawnDaemon()
    }

    try {
        await waitForDaemon(port)
        console.log('[YURI:main] Daemon is ready')
    } catch (error) {
        // The UI still opens — the tray and settings are worth having — but a
        // window that silently cannot read your config or save anything is worse
        // than an error, so say what happened.
        console.warn('[YURI:main] Daemon not ready, starting UI anyway:', error)
        const detail = daemonFailure ?? `Nothing is listening on port ${port}.`
        dialog.showMessageBox({
            type: 'error',
            title: 'Yuri could not start her daemon',
            message: 'Yuri is running without her daemon, so she cannot read ~/.yuri/config.json, remember anything, or speak.',
            detail,
            buttons: ['Continue anyway'],
        }).catch(() => { })
    }


    createMiniWindow()

    watchForFrozenWindows()

    // Setup Tray
    const iconPath = join(__dirname, '..', '..', 'tray-login.png')
    console.log('[YURI:main] Loading tray icon from:', iconPath)
    let trayImage = nativeImage.createFromPath(iconPath)
    if (trayImage.isEmpty()) {
        console.error('[YURI:main] Failed to load tray icon image')
    }
    // Resize for tray (26x26 for macOS menubar)
    trayImage = trayImage.resize({ width: 26, height: 26 })
    // Enable template image for automatic dark/light mode adaptation on macOS
    if (process.platform === 'darwin') {
        trayImage.setTemplateImage(true)
    }
    tray = new Tray(trayImage)
    tray.setToolTip('Yuri AI')
    console.log('[YURI:main] Tray created successfully')

    const contextMenu = Menu.buildFromTemplate([
        {
            label: 'Show Full Dashboard', click: () => {
                if (!mainWindow) createWindow()
                else {
                    mainWindow.show()
                    mainWindow.focus()
                }
            }
        },
        { type: 'separator' },
        {
            label: 'Quit Yuri', click: () => {
                isQuitting = true
                app.quit()
            }
        }
    ])

    tray.on('click', (event, bounds) => {
        toggleMiniWindow(bounds)
    })
    tray.on('right-click', () => {
        tray?.popUpContextMenu(contextMenu)
    })

    /**
     * OS permissions, for the setup flow.
     *
     * The daemon cannot answer any of this — permissions belong to the app
     * bundle, not the child process — so the main process owns it and the UI
     * joins it with the daemon's half of readiness.
     */
    /**
     * Does this install have an API key yet?
     *
     * Read straight from ~/.yuri/config.json rather than asked over the daemon
     * socket. Opening a socket just to ask would make the daemon start a Gemini
     * Live session — it starts one for any client once a key exists — so merely
     * checking readiness would spend voice quota and grab the mic on every
     * launch. The file is the same source the daemon loads from.
     */
    ipcMain.handle('setup-state', () => readSetupState())

    ipcMain.handle('media-permission', (_e, kind: 'microphone' | 'screen') => {
        if (process.platform !== 'darwin') return 'granted'  // only macOS gates these
        return systemPreferences.getMediaAccessStatus(kind)
    })

    ipcMain.handle('request-microphone', async () => {
        if (process.platform !== 'darwin') return true
        try {
            return await systemPreferences.askForMediaAccess('microphone')
        } catch {
            return false
        }
    })

    /**
     * Open the relevant System Settings pane.
     *
     * macOS only ever shows its permission prompt ONCE. After a denial the app
     * can no longer ask, so the only honest thing left is to take the user to
     * the switch — screen recording never prompts at all.
     */
    ipcMain.handle('open-privacy-settings', (_e, kind: 'microphone' | 'screen') => {
        if (process.platform !== 'darwin') return false
        const pane = kind === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Microphone'
        void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`)
        return true
    })

    /**
     * Show a log file from the Activity view in Finder. Confined to ~/.yuri:
     * the path arrives from the renderer, and an unchecked one would let any
     * page script reveal (and so locate) arbitrary files.
     */
    ipcMain.handle('reveal-log', (_e, p: unknown) => {
        if (typeof p !== 'string') return false
        const root = resolve(homedir(), '.yuri') + sep
        const target = resolve(p)
        if (!target.startsWith(root) || !existsSync(target)) return false
        shell.showItemInFolder(target)
        return true
    })

    ipcMain.on('show-mini-window', () => {
        if (miniWindow?.isVisible()) {
            miniWindow.focus()
            return
        }
        // Position relative to the tray icon when we can; tray.getBounds() is reliable on
        // macOS/Windows. Fall back to a top-right anchor if bounds are unavailable.
        const bounds = tray?.getBounds()
        if (bounds && bounds.width > 0) {
            showMiniWindowAt(bounds)
        } else {
            const { screen } = require('electron')
            const { width: screenWidth } = screen.getPrimaryDisplay().workAreaSize
            showMiniWindowAt({ x: screenWidth - 200, y: 0, width: 0, height: 24 })
        }
    })

    ipcMain.on('open-full-dashboard', () => {
        miniWindow?.hide()
        if (!mainWindow) createWindow()
        else {
            if (process.platform === 'darwin' && mainWindow.isFullScreen()) {
                mainWindow.setFullScreen(false)
            }
            mainWindow.show()
            mainWindow.focus()
        }
    })

    createWindow()

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow()
        }
    })
})

app.on('window-all-closed', () => {
    // Overridden: keep app running in tray
})

app.on('before-quit', () => {
    isQuitting = true

    if (daemonProcess) {
        daemonProcess.kill()
        daemonProcess = null
    }
})