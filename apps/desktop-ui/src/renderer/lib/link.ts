/**
 * The always-on daemon link (the window's WebSocket, voice or not).
 *
 * Every page reads through this link, so it is opened at launch and reopened
 * whenever it drops. The daemon is usually just starting — the packaged app
 * forks it at the same moment the windows load — so the first retries are quick;
 * after that it backs off so a daemon that is really gone is not hammered.
 */
/**
 * The daemon socket URL, carrying this launch's token: the daemon refuses an
 * upgrade without it (its socket-auth.ts — any web page can reach loopback).
 */
export function daemonSocketUrl(port: number, token: string, params: Record<string, string> = {}): string {
  const q = new URLSearchParams({ ...params, token })
  return `ws://localhost:${port}/?${q.toString()}`
}

/** daemonSocketUrl with the token asked of main now, so a reconnect picks up a restarted daemon's new one. */
export function daemonUrl(port: number, params: Record<string, string> = {}): string {
  const token = (window as { yuri?: { getDaemonToken?: () => string } }).yuri?.getDaemonToken?.() ?? ''
  return daemonSocketUrl(port, token, params)
}

export function linkRetryDelayMs(attempt: number): number {
  const n = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0
  return Math.min(500 * 2 ** n, 10_000)
}

/**
 * Queue a message for the link while it is not open. Kept across a drop and
 * flushed on the next open: the daemon only starts listening after indexing the
 * vault, so the link cycles at startup, and a setup "Check this key" or Save sent
 * then must not vanish. Capped (oldest dropped) so a long outage cannot grow it
 * without bound.
 */
export function enqueue(queue: readonly string[], message: string, cap = 100): string[] {
  const next = [...queue, message]
  return next.length > cap ? next.slice(next.length - cap) : next
}

/**
 * What a page should be told after a failed attempt. Quick early failures are
 * normal (the daemon is starting), and flipping to "down" on each one made the
 * Memory view flicker between "can't reach" and "gathering" — so it is only
 * called down after 3 failures in a row, or 5s of them.
 */
export function linkStateAfterFailure(consecutiveFailures: number, msSinceFirstFailure: number): 'connecting' | 'down' {
  return consecutiveFailures >= 3 || msSinceFirstFailure >= 5000 ? 'down' : 'connecting'
}

/**
 * What a link drop means for voice in this window.
 *
 * - `lost`: voice was up on that link (start_session went out) — the daemon's
 *   session is gone with it, so say so and turn voice off.
 * - `unreachable`: Connect was pressed but the link never opened, and it is now
 *   reported down — stop waiting.
 * - `keep`: voice is off, or Connect was pressed while the daemon is still
 *   starting; the normal backoff reopens the link and onopen starts voice.
 */
export function voiceAfterLinkDrop(s: { wanted: boolean; begun: boolean; link: 'connecting' | 'down' }): 'keep' | 'lost' | 'unreachable' {
  if (!s.wanted) return 'keep'
  if (s.begun) return 'lost'
  return s.link === 'down' ? 'unreachable' : 'keep'
}
