/**
 * The plugin's one door into the daemon: `POST <endpoint>/plugin/<method>` on the loopback
 * endpoint, authenticated with the plugin's own bearer token. It never throws — a hook that
 * throws would fail the user's turn, so every failure comes back as `{ok:false}`.
 */

export type PluginMethod =
  | 'brief'
  | 'recall'
  | 'what_happened'
  | 'learn'
  | 'self_edit'
  | 'remember'
  | 'person'
  | 'notes.search'
  | 'note.read'
  | 'note.update'
  | 'notify'
  | 'ask'
  | 'delegate'
  | 'grant.check';

export type CallResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** What a tool says when the daemon cannot be reached (restarting, endpoint down, timeout). */
export const UNREACHABLE = 'Yuri is not reachable right now.';
/** The daemon answered, but not with JSON (a proxy page, a crash mid-reply): it is up, the reply is broken. */
export const BAD_REPLY = 'Yuri answered with something unreadable — try again.';

const DEFAULT_TIMEOUT_MS = 5_000;

/**
 * Methods that wait on a person or a job, so 5 s would always cut them off: `ask` waits for the
 * user's answer (the daemon caps it at 5 min, ASK_TIMEOUT_MS) and `delegate` waits for the
 * worker's job (capped at 10 min). The slack lets the daemon's own cap answer first.
 */
const LONG_TIMEOUT_MS: Partial<Record<PluginMethod, number>> = {
  ask: 5 * 60_000 + 10_000,
  delegate: 10 * 60_000 + 30_000,
};

export function daemonClient(o: { endpoint: string; token: string; fetch?: typeof fetch }): {
  call<T>(method: PluginMethod, body: object, signal?: AbortSignal): Promise<CallResult<T>>;
} {
  const base = o.endpoint.replace(/\/+$/, '');
  return {
    async call<T>(method: PluginMethod, body: object, signal?: AbortSignal): Promise<CallResult<T>> {
      const timeout = AbortSignal.timeout(LONG_TIMEOUT_MS[method] ?? DEFAULT_TIMEOUT_MS);
      // Read fetch at call time, not at creation, so a replaced global (tests) is honoured.
      const doFetch = o.fetch ?? globalThis.fetch;
      try {
        const res = await doFetch(`${base}/plugin/${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${o.token}` },
          body: JSON.stringify(body),
          signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        });
        let json: unknown;
        try {
          json = await res.json();
        } catch {
          // A body cut off by the timeout or the caller's abort is still "not reachable".
          return { ok: false, error: timeout.aborted || signal?.aborted ? UNREACHABLE : BAD_REPLY };
        }
        const obj = (json && typeof json === 'object' ? json : {}) as { value?: unknown; error?: unknown };
        if (res.ok && 'value' in obj) return { ok: true, value: obj.value as T };
        if (typeof obj.error === 'string' && obj.error) return { ok: false, error: obj.error };
        return { ok: false, error: `Yuri could not do that (HTTP ${res.status}).` };
      } catch {
        return { ok: false, error: UNREACHABLE };
      }
    },
  };
}

export type DaemonClient = ReturnType<typeof daemonClient>;
