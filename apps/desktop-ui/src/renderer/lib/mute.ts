import { useAudioStore } from '../stores/audio'
import { post, subscribe } from './bus'

/**
 * Muting the microphone, shared across windows.
 *
 * The dashboard and the tray are separate renderer processes with separate
 * stores, but they share ONE live session and only the focused window's mic is
 * accepted. So mute cannot be local state: muting from the dashboard while the
 * tray owns the mic would show a muted UI and keep sending Yuri audio anyway.
 * Every mute goes through here, which sets the local store and tells the other
 * window to do the same.
 *
 * Deliberately its own channel rather than a field on the session channel in
 * useSharedSession: mute applies whether or not this window owns the mic, and
 * folding it into session state would make a mute set in the other window lost.
 */
type MuteMessage = { muted: boolean }

/** Mute or unmute the mic in every window. The single entry point — the top-bar
 *  button, the tray button and Yuri's own `set_mute` tool all land here. */
export function setMicMutedShared(muted: boolean): void {
  useAudioStore.getState().setMicMuted(muted)
  post<MuteMessage>('yuri-mute', { muted })
}

export function toggleMicMutedShared(): boolean {
  const next = !useAudioStore.getState().micMuted
  setMicMutedShared(next)
  return next
}

/** Mirror the other window's mute into this one. Call once per window; returns
 *  the unsubscribe. */
export function subscribeMicMuted(): () => void {
  return subscribe<MuteMessage>('yuri-mute', (data) => {
    // Set on the store directly, NOT setMicMutedShared — re-posting would echo
    // the message back and the two windows would talk past each other forever.
    useAudioStore.getState().setMicMuted(!!data?.muted)
  })
}
