import { contextBridge, ipcRenderer } from 'electron'
import type { AgentNotchApi } from '../shared/api'

const on = <T>(channel: string, cb: (v: T) => void): (() => void) => {
  const h = (_e: unknown, v: T): void => cb(v)
  ipcRenderer.on(channel, h)
  return () => { ipcRenderer.off(channel, h) }
}

const api: AgentNotchApi = {
  getState: () => ipcRenderer.invoke('agent-notch-state-get'),
  onState: (cb) => on('agent-notch-state', cb),
  getStatus: () => ipcRenderer.invoke('agent-notch-status-get'),
  getPlan: (agent) => ipcRenderer.invoke('agent-notch-plan', agent),
  install: (agent) => ipcRenderer.invoke('agent-notch-install', agent),
  remove: (agent) => ipcRenderer.invoke('agent-notch-remove', agent),
  answer: (id, choiceId) => { ipcRenderer.send('agent-notch-answer', id, choiceId) },
  answerQuestion: (id, answers) => { ipcRenderer.send('agent-notch-answer-question', id, answers) },
  getSettings: () => ipcRenderer.invoke('notch-settings-get'),
  setSettings: (patch) => ipcRenderer.invoke('notch-settings-set', patch),
  onSettings: (cb) => on('notch-settings-changed', cb),
  getShortcutError: () => ipcRenderer.invoke('notch-shortcut-error-get'),
  getLayout: () => ipcRenderer.invoke('notch-layout-get'),
  onLayout: (cb) => on('notch-layout', cb),
  onCommand: (cb) => on('notch-command', cb),
  setInteractive: (b) => { ipcRenderer.send('notch-interactive', b) },
  focus: () => { ipcRenderer.send('notch-focus') },
  blur: () => { ipcRenderer.send('notch-blur') },
}
contextBridge.exposeInMainWorld('agentNotch', api)
