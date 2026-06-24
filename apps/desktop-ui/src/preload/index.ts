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
})