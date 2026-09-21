/**
 * Whether this window can actually be seen — the one question `document.hidden`
 * cannot answer.
 *
 * An Electron BrowserWindow created with `show: false` and never shown reports
 * `visibilityState: 'visible'`, so a `document.hidden` guard around an
 * animation loop does nothing for it. The tray window is built at startup and
 * usually never opened, and its renderer was drawing the orb at full rate all
 * session for a window nobody could see. Main knows the truth and pushes it
 * (see `trackVisibility` in main/index.ts); this module holds the answer and
 * combines it with `document.hidden`, which still covers occlusion and
 * workspace switches that main does not see.
 *
 * Defaults to visible: the first message arrives a frame or two after load, and
 * a main window that started out paused would flash empty on every launch.
 */
type Listener = (visible: boolean) => void

let shownByMain = true
const listeners = new Set<Listener>()

/** True when this window is on screen AND the page is not hidden. */
export function isWindowVisible(): boolean {
  return shownByMain && !document.hidden
}

function emit() {
  const v = isWindowVisible()
  for (const l of listeners) l(v)
}

// Subscribed once at module scope rather than per component: this is a single
// per-window fact, and a listener torn down by StrictMode's double-mount would
// take the window's only source of truth with it.
;(window as any).yuri?.onWindowVisibility?.((visible: boolean) => {
  if (visible === shownByMain) return
  shownByMain = visible
  emit()
})
document.addEventListener('visibilitychange', emit)

/** Subscribe to changes. Returns an unsubscribe. */
export function onWindowVisibilityChange(cb: Listener): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}
