import { create } from 'zustand'

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error'
export type DaemonState = 'idle' | 'listening' | 'thinking' | 'speaking'
export type DisplayState = 'disconnected' | 'connecting' | 'listening' | 'speaking' | 'watching'

interface ConnectionState {
  status: ConnectionStatus
  daemonState: DaemonState
  error: string | null
  retryCount: number
  setStatus: (status: ConnectionStatus) => void
  setDaemonState: (state: DaemonState) => void
  setError: (error: string | null) => void
  setRetryCount: (count: number) => void
  clearError: () => void
  reset: () => void
}

export const useConnectionStore = create<ConnectionState>((set) => ({
  status: 'disconnected',
  daemonState: 'idle',
  error: null,
  retryCount: 0,

  setStatus: (status) => set({ status }),
  setDaemonState: (daemonState) => set({ daemonState }),
  setError: (error) => set({ error }),
  setRetryCount: (retryCount) => set({ retryCount }),
  clearError: () => set({ error: null }),

  reset: () => set({
    status: 'disconnected',
    daemonState: 'idle',
    error: null,
    retryCount: 0,
  }),
}))
