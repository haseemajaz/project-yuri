import { create } from 'zustand'

/** The VOICE session (what the pill, orb, mic and composer show) — not the socket. */
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error'
/** The window's data link to the daemon. Always held, voice on or off; every
 *  page that reads daemon data waits on this, never on `status`. */
export type LinkStatus = 'down' | 'connecting' | 'up'
export type DaemonState = 'idle' | 'listening' | 'thinking' | 'speaking'
export type DisplayState = 'disconnected' | 'connecting' | 'listening' | 'speaking' | 'watching'

interface ConnectionState {
  status: ConnectionStatus
  link: LinkStatus
  daemonState: DaemonState
  error: string | null
  retryCount: number
  /** This window owns audio I/O for the shared session: it plays Yuri's voice,
   *  feeds the mic, and is the one window that EXECUTES a browser tool. The
   *  daemon decides (it follows window focus via `claim_session`) and tells each
   *  window directly — never inferred locally, or two windows could both believe
   *  it and run the same tool twice. */
  isPrimary: boolean
  setStatus: (status: ConnectionStatus) => void
  setLink: (link: LinkStatus) => void
  setPrimary: (isPrimary: boolean) => void
  setDaemonState: (state: DaemonState) => void
  setError: (error: string | null) => void
  setRetryCount: (count: number) => void
  clearError: () => void
  reset: () => void
}

export const useConnectionStore = create<ConnectionState>((set) => ({
  status: 'disconnected',
  // Opened at launch: start as 'connecting' so a page does not flash
  // "can't reach the daemon" in the moment before the first attempt.
  link: 'connecting',
  daemonState: 'idle',
  error: null,
  retryCount: 0,
  isPrimary: false,

  setStatus: (status) => set({ status }),
  setLink: (link) => set({ link }),
  setPrimary: (isPrimary) => set({ isPrimary }),
  setDaemonState: (daemonState) => set({ daemonState }),
  setError: (error) => set({ error }),
  setRetryCount: (retryCount) => set({ retryCount }),
  clearError: () => set({ error: null }),

  reset: () => set({
    status: 'disconnected',
    daemonState: 'idle',
    error: null,
    retryCount: 0,
    isPrimary: false,
  }),
}))
