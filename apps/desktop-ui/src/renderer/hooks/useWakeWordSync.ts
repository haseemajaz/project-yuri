import { useEffect, useRef } from 'react'
import { useAudioStore } from '../stores/audio'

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

  const channelRef = useRef<BroadcastChannel | null>(null)
  if (channelRef.current === null && typeof BroadcastChannel !== 'undefined') {
    channelRef.current = new BroadcastChannel('yuri-wakeword')
  }

  useEffect(() => {
    const channel = channelRef.current
    if (!channel) return
    const onMessage = (event: MessageEvent<WakeWordMessage>) => {
      const msg = event.data
      if (role === 'host' && msg.type === 'config') {
        // Applying remote config does not re-broadcast: the host never sends 'config'.
        setWakeWordEnabled(msg.enabled)
      } else if (role === 'control' && msg.type === 'status') {
        setWakeWordStatus(msg.status)
        setWakeWordError(msg.error)
      }
    }
    channel.addEventListener('message', onMessage)
    return () => channel.removeEventListener('message', onMessage)
  }, [role, setWakeWordEnabled, setWakeWordStatus, setWakeWordError])

  // Control broadcasts config changes to the host.
  useEffect(() => {
    if (role !== 'control') return
    channelRef.current?.postMessage({ type: 'config', enabled } as WakeWordMessage)
  }, [role, enabled])

  // Host broadcasts engine status to the control window for display.
  useEffect(() => {
    if (role !== 'host') return
    channelRef.current?.postMessage({ type: 'status', status, error } as WakeWordMessage)
  }, [role, status, error])

  useEffect(() => {
    return () => {
      channelRef.current?.close()
      channelRef.current = null
    }
  }, [])
}
