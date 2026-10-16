import { useCallback, useEffect } from 'react'
import { useConnectionStore } from '../stores/connection'
import { post, subscribe } from '../lib/bus'

/**
 * Makes the tray window and the dashboard behave as ONE assistant.
 *
 * The daemon was built for this: `clients` is a set, every state message is
 * broadcast to all of them, and a joining window is sent a full snapshot. BOTH
 * windows hold their own daemon link from launch, voice on or off, and both get
 * everything — activity, tool calls, memory, MCP, usage, models, transcripts.
 * The single Gemini Live session is separate: a window joins it with
 * `start_session` and leaves with `stop_session`, and it ends when the last
 * voice window leaves.
 *
 * This hook therefore syncs VOICE *intent*, not state: turning voice on or off
 * in either window does the same in the other, so the two can never disagree
 * about whether Yuri is awake. (The links are never synced — each window always
 * holds its own.) State itself comes from the daemon, which is the only thing
 * that actually knows it.
 *
 * (It used to elect one "owner" window that alone held a socket, and mirror four
 * fields to the other. That left the second window blind to everything else —
 * and, worse, silently swallowed everything it tried to SEND, because it had no
 * socket: a settings or model change made in the dashboard while the tray held
 * the session was dropped, while the UI showed it applied.)
 */
type SessionMessage =
  | { type: 'intent'; action: 'connect' | 'disconnect' }
  /** A window that just opened, asking whether a session is already up. */
  | { type: 'hello' }

export function useSharedSession(connect: () => void, disconnect: () => void) {
  useEffect(() => {
    const off = subscribe<SessionMessage>('yuri-session', (msg) => {
      if (msg.type === 'intent') {
        // Both are idempotent (connect no-ops when voice is already on here,
        // disconnect when it is off), so a window already in the right state
        // does nothing.
        if (msg.action === 'connect') connect()
        else disconnect()
      } else if (msg.type === 'hello') {
        // Someone just opened. If we are live, tell them to join — otherwise the
        // dashboard opened from the tray sits there showing "asleep" next to a
        // Yuri who is mid-sentence.
        if (useConnectionStore.getState().status !== 'disconnected') {
          post<SessionMessage>('yuri-session', { type: 'intent', action: 'connect' })
        }
      }
    })
    post<SessionMessage>('yuri-session', { type: 'hello' })
    return off
    // connect/disconnect are stable useCallbacks from useDaemonSocket; listing
    // them keeps the subscription honest if that ever stops being true.
  }, [connect, disconnect])

  const sharedConnect = useCallback(() => {
    connect()
    post<SessionMessage>('yuri-session', { type: 'intent', action: 'connect' })
  }, [connect])

  const sharedDisconnect = useCallback(() => {
    disconnect()
    post<SessionMessage>('yuri-session', { type: 'intent', action: 'disconnect' })
  }, [disconnect])

  return { sharedConnect, sharedDisconnect }
}
