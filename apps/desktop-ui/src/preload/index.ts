import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('yuri', {
  getDaemonPort: (): number => {
    return parseInt(process.env.YURI_PORT || '9600', 10)
  },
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
})