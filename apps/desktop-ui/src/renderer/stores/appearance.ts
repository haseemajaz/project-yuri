import { create } from 'zustand'
import { post, subscribe } from '../lib/bus'

/**
 * How Yuri looks on screen: the particle orb, Mochi (the companion avatar), or
 * Mochi Peach (Mochi drawn as the mascot-showcase art, with a scene per state).
 * Changed on Settings → Appearance.
 *
 * A renderer-only preference, like the wake-word toggle: it has nothing to do
 * with the daemon, so it lives in localStorage rather than config.json. Both
 * windows seed from that on load, and the `yuri-appearance` bus carries live
 * changes so the tray follows the dashboard without a reload.
 */
export type AvatarKind = 'orb' | 'mochi' | 'peach'

export const AVATAR_KEY = 'yuri_avatar'

/** Anything unrecognised — an old value, a hand-edited one — is the orb. */
export function parseAvatar(v: unknown): AvatarKind {
  return v === 'mochi' || v === 'peach' ? v : 'orb'
}

interface AppearanceState {
  avatar: AvatarKind
  setAvatar: (avatar: AvatarKind) => void
}

interface AppearanceMessage { avatar: AvatarKind }

export const useAppearanceStore = create<AppearanceState>((set) => ({
  avatar: (() => {
    try { return parseAvatar(localStorage.getItem(AVATAR_KEY)) } catch { return 'orb' }
  })(),
  setAvatar: (avatar) => {
    try { localStorage.setItem(AVATAR_KEY, avatar) } catch {}
    set({ avatar })
    post<AppearanceMessage>('yuri-appearance', { avatar })
  },
}))

// Subscribed once at module scope, like lib/visibility: it is a per-window fact
// and must not be torn down by StrictMode's double-mount. Applied with setState
// rather than setAvatar so a received change is not posted straight back.
subscribe<AppearanceMessage>('yuri-appearance', (msg) => {
  useAppearanceStore.setState({ avatar: parseAvatar(msg?.avatar) })
})
