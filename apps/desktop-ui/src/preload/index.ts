import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('yuri', {
  /** From ~/.yuri/config.json via main (Settings → Advanced), not an env var. */
  getDaemonPort: (): number => ipcRenderer.sendSync('daemon-port'),
  openFullDashboard: () => {
    ipcRenderer.send('open-full-dashboard')
  },
  showMiniWindow: () => {
    ipcRenderer.send('show-mini-window')
  },
  getPlatform: (): string => {
    return process.platform
  },
  /** Whether a Gemini key is configured, read from ~/.yuri/config.json. Asked
   *  here rather than over the daemon socket: connecting would make the daemon
   *  open a Live session, so a readiness check would cost voice quota. */
  getSetupState: (): Promise<{ hasKey: boolean; keyCount: number }> =>
    ipcRenderer.invoke('setup-state'),
  /** Current OS permission state, for the setup flow. Non-macOS reports granted:
   *  nothing gates these there, and a permanent "not granted" would be a lie. */
  getMediaPermission: (kind: 'microphone' | 'screen'): Promise<string> =>
    ipcRenderer.invoke('media-permission', kind),
  /** Trigger the OS microphone prompt. Resolves to whether access was granted. */
  requestMicrophone: (): Promise<boolean> => ipcRenderer.invoke('request-microphone'),
  /** Open System Settings at the relevant privacy pane — the only route left
   *  once macOS has already asked and been told no. */
  openPrivacySettings: (kind: 'microphone' | 'screen'): Promise<boolean> =>
    ipcRenderer.invoke('open-privacy-settings', kind),
  /** Whether THIS window is on screen, pushed by main. `document.hidden` cannot
   *  answer it: a BrowserWindow created with `show: false` and never shown
   *  reports visibilityState 'visible', so every animation in it runs at full
   *  rate against a window nobody can see. Main owns the truth; it sends the
   *  current value once the page loads and again on every show/hide.
   *  Returns an unsubscribe. */
  /** Reveal a log under ~/.yuri in Finder (the Activity view's "Show log").
   *  Resolves false for anything outside ~/.yuri or a file that is gone. */
  revealLog: (path: string): Promise<boolean> => ipcRenderer.invoke('reveal-log', path),
  /** Open opencode's web UI in its own window (see main's openOpencodeWindow). */
  openOpencode: (args: { url: string; username: string; password: string; path?: string }): Promise<boolean> =>
    ipcRenderer.invoke('open-opencode', args),
  onWindowVisibility: (cb: (visible: boolean) => void): (() => void) => {
    const handler = (_e: unknown, visible: boolean) => cb(visible)
    ipcRenderer.on('window-visibility', handler)
    return () => { ipcRenderer.off('window-visibility', handler) }
  },
})