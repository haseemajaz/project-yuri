import { create } from 'zustand'
import { isOptionalSeen, markOptionalSeen, shouldShowSetupGate } from '../lib/setup-step'

/**
 * Whether this install can actually work, and what is missing.
 *
 * Readiness has two halves that nothing else joins: the daemon owns the API key,
 * and the OS owns microphone and screen permission. Neither can see the other,
 * so the store holds both and derives the answer.
 *
 * Only two things BLOCK: a key and a microphone. Everything else — screen sight,
 * opencode, speaker recognition — makes Yuri better without being required, and
 * must never stand between a new user and talking to her.
 */
export type Permission = 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown'

interface SetupState {
  /** Populated from the daemon's `setup_status`; null until it says. */
  hasKey: boolean | null
  keyCount: number
  /** The daemon's `setup_status` (part of its join snapshot) has arrived on this window's link.
   *  Unlike hasKey, main's own config.json read never sets it; the boot screen waits on it. */
  daemonReported: boolean
  micPermission: Permission
  screenPermission: Permission
  /** 0-100 while the speaker model downloads, null when not downloading. */
  modelProgress: number | null
  modelReady: boolean
  /** The user chose to finish setup later; suppresses the gate for this run. */
  dismissed: boolean
  /** Whether the gate has been shown in this launch session (e.g. because app was not ready). */
  wasEverShownThisLaunch: boolean
  /** Whether optional setup permissions step was completed/skipped. */
  optionalSeen: boolean
  /** Result of the last key check. `ok: null` while in flight. */
  keyCheck: { pending: boolean; ok: boolean | null; error?: string }

  setDaemonStatus: (status: { hasKey: boolean; keyCount: number }) => void
  setMicPermission: (p: Permission) => void
  setScreenPermission: (p: Permission) => void
  setModelProgress: (percent: number | null) => void
  setModelReady: (ready: boolean) => void
  startKeyCheck: () => void
  finishKeyCheck: (ok: boolean, error?: string) => void
  resetKeyCheck: () => void
  dismiss: () => void
  completeOptional: () => void
}

export const useSetupStore = create<SetupState>((set) => ({
  hasKey: null,
  daemonReported: false,
  keyCount: 0,
  micPermission: 'unknown',
  screenPermission: 'unknown',
  modelProgress: null,
  modelReady: false,
  dismissed: false,
  wasEverShownThisLaunch: false,
  optionalSeen: isOptionalSeen(),
  keyCheck: { pending: false, ok: null },

  setDaemonStatus: ({ hasKey, keyCount }) =>
    set((state) => {
      const ready = isReady({ hasKey, micPermission: state.micPermission })
      return {
        hasKey,
        keyCount,
        daemonReported: true,
        wasEverShownThisLaunch: state.wasEverShownThisLaunch || !ready,
      }
    }),
  setMicPermission: (micPermission) =>
    set((state) => {
      const ready = isReady({ hasKey: state.hasKey, micPermission })
      return {
        micPermission,
        wasEverShownThisLaunch: state.wasEverShownThisLaunch || !ready,
      }
    }),
  setScreenPermission: (screenPermission) => set({ screenPermission }),
  setModelProgress: (modelProgress) => set({ modelProgress }),
  setModelReady: (modelReady) => set({ modelReady }),
  startKeyCheck: () => set({ keyCheck: { pending: true, ok: null } }),
  finishKeyCheck: (ok, error) => set({ keyCheck: { pending: false, ok, error } }),
  resetKeyCheck: () => set({ keyCheck: { pending: false, ok: null } }),
  dismiss: () => set({ dismissed: true }),
  completeOptional: () => {
    markOptionalSeen()
    set({ optionalSeen: true })
  },
}))

/**
 * Can Yuri work?
 *
 * `hasKey === null` means the daemon has not reported yet — treated as ready so
 * the gate never flashes over a working install during the first moments of a
 * connection. The gate is for people who genuinely have nothing set up.
 */
export function isReady(s: Pick<SetupState, 'hasKey' | 'micPermission'>): boolean {
  const keyOk = s.hasKey !== false
  // 'granted' is the only affirmative state. 'not-determined' deliberately
  // BLOCKS: the OS has not asked yet, and getting it asked is exactly what the
  // mic step is for — letting it through would just defer the prompt to the
  // moment the user first tries to talk, which is what setup exists to avoid.
  //
  // 'unknown' passes because it means we could not ask at all (no Electron
  // bridge — the browser dev server), and blocking on a question we cannot put
  // to anyone would wedge the app shut.
  const micOk = s.micPermission === 'granted' || s.micPermission === 'unknown'
  return keyOk && micOk
}
