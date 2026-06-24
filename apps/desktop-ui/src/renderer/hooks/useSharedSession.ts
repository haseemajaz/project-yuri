import { useCallback, useEffect, useRef } from 'react'
import { useConnectionStore, type ConnectionStatus, type DaemonState } from '../stores/connection'
import { useConversationStore } from '../stores/conversation'

/**
 * Makes the tray window and the main dashboard behave as ONE assistant.
 *
 * The two windows are separate renderer processes with separate stores and separate
 * daemon sockets, and the daemon only tracks a single live session — so without this,
 * waking from the tray leaves the dashboard showing "disconnected" (and vice versa), and
 * connecting from both would clobber the daemon's session.
 *
 * Model: exactly one window OWNS the live session (holds the real WebSocket + mic). The
 * owner broadcasts its session state over a BroadcastChannel; the other window mirrors it
 * into its own stores so both UIs match. A viewer never opens its own socket — its
 * connect/disconnect are routed to the owner.
 *
 * Wrap the raw daemon connect/disconnect with this and use the returned versions instead.
 */
type SessionMessage =
  | {
      type: 'state'
      ownerId: string
      status: ConnectionStatus
      daemonState: DaemonState
      userTranscript: string
      yuriTranscript: string
    }
  | { type: 'intent'; action: 'disconnect' }

const asText = (v: unknown): string => (typeof v === 'string' ? v : '')

export function useSharedSession(connect: () => void, disconnect: () => void) {
  const windowIdRef = useRef(Math.random().toString(36).slice(2))
  const isOwnerRef = useRef(false)
  const remoteActiveRef = useRef(false)

  const channelRef = useRef<BroadcastChannel | null>(null)
  if (channelRef.current === null && typeof BroadcastChannel !== 'undefined') {
    channelRef.current = new BroadcastChannel('yuri-session')
  }

  const status = useConnectionStore((s) => s.status)
  const daemonState = useConnectionStore((s) => s.daemonState)
  const setStatus = useConnectionStore((s) => s.setStatus)
  const setDaemonState = useConnectionStore((s) => s.setDaemonState)
  const userTranscript = useConversationStore((s) => s.userTranscript)
  const yuriTranscript = useConversationStore((s) => s.yuriTranscript)
  const setUserTranscript = useConversationStore((s) => s.setUserTranscript)
  const setYuriTranscript = useConversationStore((s) => s.setYuriTranscript)

  const connectRef = useRef(connect)
  connectRef.current = connect
  const disconnectRef = useRef(disconnect)
  disconnectRef.current = disconnect

  // Owner: broadcast a state snapshot whenever the session changes.
  useEffect(() => {
    if (!isOwnerRef.current) return
    channelRef.current?.postMessage({
      type: 'state',
      ownerId: windowIdRef.current,
      status,
      daemonState,
      userTranscript: asText(userTranscript),
      yuriTranscript: asText(yuriTranscript),
    } as SessionMessage)
    if (status === 'disconnected') isOwnerRef.current = false
  }, [status, daemonState, userTranscript, yuriTranscript])

  // Receive: viewers mirror the owner's state; the owner executes remote intents.
  useEffect(() => {
    const channel = channelRef.current
    if (!channel) return
    const onMessage = (event: MessageEvent<SessionMessage>) => {
      const msg = event.data
      if (msg.type === 'state') {
        if (isOwnerRef.current) return // I'm the source of truth; ignore.
        remoteActiveRef.current = msg.status === 'connected' || msg.status === 'connecting'
        setStatus(msg.status)
        setDaemonState(msg.daemonState)
        setUserTranscript(msg.userTranscript)
        setYuriTranscript(msg.yuriTranscript)
        if (msg.status === 'disconnected') remoteActiveRef.current = false
      } else if (msg.type === 'intent' && msg.action === 'disconnect') {
        if (isOwnerRef.current) disconnectRef.current()
      }
    }
    channel.addEventListener('message', onMessage)
    return () => channel.removeEventListener('message', onMessage)
  }, [setStatus, setDaemonState, setUserTranscript, setYuriTranscript])

  const sharedConnect = useCallback(() => {
    // A session already owned by the other window — we're just a viewer of it.
    if (remoteActiveRef.current && !isOwnerRef.current) return
    isOwnerRef.current = true
    connectRef.current()
  }, [])

  const sharedDisconnect = useCallback(() => {
    if (isOwnerRef.current) {
      disconnectRef.current()
      isOwnerRef.current = false
    } else if (remoteActiveRef.current) {
      // Ask the owning window to end the shared session.
      channelRef.current?.postMessage({ type: 'intent', action: 'disconnect' } as SessionMessage)
    }
  }, [])

  useEffect(() => {
    return () => {
      channelRef.current?.close()
      channelRef.current = null
    }
  }, [])

  return { sharedConnect, sharedDisconnect, isOwnerRef }
}
