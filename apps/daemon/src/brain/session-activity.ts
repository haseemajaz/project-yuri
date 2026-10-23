// apps/daemon/src/brain/session-activity.ts
//
// When is a think attempt really hung? `session.prompt` only returns once opencode's
// whole turn is done — every tool call included. With connectors a normal turn can
// fetch from Notion or Gmail several times and run past a minute while working fine,
// so a cap on total time abandoned healthy turns (and, since aborting our request does
// not stop opencode, ran the same work twice on the fallback model). A route is hung
// only when its session has gone QUIET: no event for it at all for the idle budget.

/** The session an opencode event belongs to, or null for global events. */
export function eventSessionId(payload: unknown): string | null {
  // v2 events carry their body in `data` (a form's session is at data.form.sessionID).
  const d = (payload as { data?: { sessionID?: unknown; form?: { sessionID?: unknown } } } | null)?.data;
  if (typeof d?.sessionID === 'string') return d.sessionID;
  if (typeof d?.form?.sessionID === 'string') return d.form.sessionID;
  const p = (payload as { properties?: Record<string, unknown> } | null)?.properties;
  if (!p || typeof p !== 'object') return null;
  const direct = p.sessionID;
  if (typeof direct === 'string') return direct;
  for (const key of ['part', 'info'] as const) {
    const sid = (p[key] as { sessionID?: unknown } | undefined)?.sessionID;
    if (typeof sid === 'string') return sid;
  }
  return null;
}

/**
 * Should a running think attempt be stopped, and why? A busy turn (connector calls,
 * several steps) may run past the think's normal budget up to `hardDeadline`; only
 * silence (`idleMs` with no event) or the hard cap ends it.
 */
export function attemptVerdict(a: {
  now: number; attemptStart: number; lastActivity?: number; idleMs: number; hardDeadline: number;
}): 'ok' | 'stalled' | 'out_of_time' {
  if (a.now >= a.hardDeadline) return 'out_of_time';
  return attemptStalled(a) ? 'stalled' : 'ok';
}

/** True when nothing has happened in the attempt's session for `idleMs`. */
export function attemptStalled(a: { now: number; attemptStart: number; lastActivity?: number; idleMs: number }): boolean {
  const since = Math.max(a.attemptStart, a.lastActivity ?? 0);
  return a.now - since >= a.idleMs;
}
