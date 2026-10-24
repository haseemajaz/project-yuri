/**
 * The BroadcastChannels the two windows talk over.
 *
 * Channels are process-lifetime singletons, created lazily and never closed.
 * That is deliberate: the previous shape created one during render and closed it
 * in a `[]`-deps cleanup, which React's StrictMode double-mount kills outright —
 * the cleanup closes the channel and nulls the ref, and since creation happened
 * during render (which does not run again), nothing ever recreates it. The hook
 * silently stops working for the rest of the session, in dev only, which is the
 * worst possible way for a bug like this to behave.
 *
 * A window living as long as the app does not need to close these; the browser
 * reclaims them when it unloads. Hooks add and remove their own listeners.
 */
const channels = new Map<string, BroadcastChannel>()

export type BusName = 'yuri-session' | 'yuri-mute' | 'yuri-wakeword' | 'yuri-appearance' | 'yuri-quick-actions'

/** The shared channel for `name`, or null where BroadcastChannel is unavailable. */
export function bus(name: BusName): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  let ch = channels.get(name)
  if (!ch) {
    ch = new BroadcastChannel(name)
    channels.set(name, ch)
  }
  return ch
}

/** Subscribe to `name`; returns the unsubscribe. Safe to call from an effect. */
export function subscribe<T>(name: BusName, onMessage: (data: T) => void): () => void {
  const ch = bus(name)
  if (!ch) return () => {}
  const handler = (event: MessageEvent<T>) => onMessage(event.data)
  ch.addEventListener('message', handler)
  return () => ch.removeEventListener('message', handler)
}

/** Post to `name`. A no-op where BroadcastChannel is unavailable. */
export function post<T>(name: BusName, data: T): void {
  bus(name)?.postMessage(data)
}
