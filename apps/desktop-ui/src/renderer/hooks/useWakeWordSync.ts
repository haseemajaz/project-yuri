import { useEffect } from 'react'
import { useAudioStore } from '../stores/audio'
import { post, subscribe } from '../lib/bus'

/**
 * Keeps wake-word state coherent across the two always-alive windows.
 *
 * Only ONE window may run the wake-word listener, otherwise both would grab the mic
 * and fight over it. The mini (tray) window is the **host**; the main dashboard is the
 * **control** surface where settings live.
 *
 *   - control → host:  config changes (enabled toggle)
 *   - host → control:  listener status (loading / listening / error) for display
 *
 * Each window also seeds its own store from localStorage on init, so this channel
 * only carries *live* changes while both windows are open.
 *
 * The channel comes from lib/bus so it survives StrictMode's double-mount — this
 * hook used to create one during render and close it in a cleanup, which left it
 * permanently dead in dev after the second mount.
 */
type WakeWordMessage =
  | { type: 'config'; enabled: boolean }
  | { type: 'status'; status: 'idle' | 'loading' | 'listening' | 'error'; error: string | null }

export function useWakeWordSync(role: 'host' | 'control') {
  const setWakeWordEnabled = useAudioStore((s) => s.setWakeWordEnabled)
  const setWakeWordStatus = useAudioStore((s) => s.setWakeWordStatus)
  const setWakeWordError = useAudioStore((s) => s.setWakeWordError)
  const enabled = useAudioStore((s) => s.wakeWordEnabled)
  const status = useAudioStore((s) => s.wakeWordStatus)
  const error = useAudioStore((s) => s.wakeWordError)

  useEffect(() => {
    return subscribe<WakeWordMessage>('yuri-wakeword', (msg) => {
      if (role === 'host' && msg.type === 'config') {
        // Applying remote config does not re-broadcast: the host never sends 'config'.
        setWakeWordEnabled(msg.enabled)
      } else if (role === 'control' && msg.type === 'status') {
        setWakeWordStatus(msg.status)
        setWakeWordError(msg.error)
      }
    })
  }, [role, setWakeWordEnabled, setWakeWordStatus, setWakeWordError])

  // Control broadcasts config changes to the host.
  useEffect(() => {
    if (role !== 'control') return
    post<WakeWordMessage>('yuri-wakeword', { type: 'config', enabled })
  }, [role, enabled])

  // Host broadcasts engine status to the control window for display.
  useEffect(() => {
    if (role !== 'host') return
    post<WakeWordMessage>('yuri-wakeword', { type: 'status', status, error })
  }, [role, status, error])
}
