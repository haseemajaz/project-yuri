/**
 * Whether Yuri should be a regular app (Dock icon, ⌘-Tab) right now. Pure, so main's
 * one `syncDockPresence()` can apply it after anything that may have changed it.
 *
 * The dashboard is the only window the user switches to. The notch and the tray window
 * are overlays: while they are all there is, Yuri stays out of the Dock and the app
 * switcher. It has to be re-applied, not set once: on macOS `setVisibleOnAllWorkspaces`
 * flips the WHOLE process to an accessory app (visibleOnFullScreen) or back to a regular
 * one, so a notch created or updated while the dashboard is open took Yuri out of ⌘-Tab.
 */
export interface DashboardState {
    /** The dashboard BrowserWindow exists and is not destroyed. */
    exists: boolean
    visible: boolean
    minimized: boolean
}

export function dockShouldShow(d: DashboardState): boolean {
    return d.exists && d.visible && !d.minimized
}

/** The slice of Electron's `app.dock` the sync uses; injected so the sequencing is testable. */
export interface DockApi {
    isVisible(): boolean
    show(): Promise<void>
    hide(): void
}

export interface DockSyncDeps {
    dock: DockApi
    state(): DashboardState
    /** True while something hides the dashboard on purpose for a moment (the unfreeze cycle). */
    paused(): boolean
}

/**
 * The one way main changes the Dock. `dock.show()` is async and the window can change
 * while it is in flight (ready-to-show then closed), so at most one show is outstanding;
 * when it settles the sync runs again and applies whatever is wanted by then. A show that
 * settled without the Dock coming back is not retried until the next edge, so a failing
 * show cannot spin.
 */
export function createDockSync(deps: DockSyncDeps): () => void {
    let pending = false
    const sync = (afterShow = false): void => {
        if (pending || deps.paused()) return
        const { dock } = deps
        const want = dockShouldShow(deps.state())
        if (want && !dock.isVisible()) {
            if (afterShow) return
            pending = true
            void dock.show().catch(() => { }).finally(() => {
                pending = false
                sync(true)
            })
        } else if (!want && dock.isVisible()) {
            dock.hide()
        }
    }
    return () => sync()
}
