// Pure helper for the daemon's `session_role` message. Only the primary window
// plays her voice; if primary moves away, this window must stop whatever audio
// it had already queued, or two windows speak at once.
export function lostPrimary(wasPrimary: boolean, nowPrimary: boolean): boolean {
  return wasPrimary && !nowPrimary
}
