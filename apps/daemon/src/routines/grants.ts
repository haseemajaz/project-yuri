// apps/daemon/src/routines/grants.ts
//
// Run-scoped auto-approval for "Can make changes" routines. Each such run gets a random
// token, bound to the run's opencode session when it is created (routineJobOptions); the
// model never sees it. The endpoint finds it by the calling session for connector writes,
// and the plugin's grant check by session for edit/write/shell. While the run is live (not
// revoked, not past expiresAt) those skip the on-screen click — `once`, never `always`.
// Anything else (unknown, stale, unbound session) falls back to the toast.
//
// Tokens are stored by their SHA-256, never in the clear as a Map key, and the final
// comparison is timingSafeEqual on the digests, so a guesser learns nothing from timing
// about how close a guess was.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** The argument v1 run prompts told the agent to pass the grant under. Prompts no longer carry
 *  a token, but a stray copy is still stripped (endpoint, hub) and redacted (job logs), never honoured. */
export const STRAY_GRANT_ARG = 'yuri_grant';
export const ROUTINE_GRANT_PREFIX = 'rg_';

export interface RoutineGrant {
  token: string;
  runId: string;
  routineName: string;
  expiresAt: number;
  sessionIds: Set<string>;
  /** What was auto-approved for this run (connector writes and opencode permissions), in order.
   *  The runner lists them on the run's details, so the record does not rest on the agent's word. */
  actions: string[];
}

const digest = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

export class RoutineGrants {
  /** Keyed by the hex SHA-256 of the token. */
  private readonly byHash = new Map<string, { hash: Buffer; grant: RoutineGrant }>();

  constructor(private readonly now: () => number = Date.now) {}

  issue(i: { runId: string; routineName: string; expiresAt: number }): string {
    const token = ROUTINE_GRANT_PREFIX + randomBytes(32).toString('hex');
    const hash = digest(token);
    this.byHash.set(hash.toString('hex'), {
      hash,
      grant: { token, runId: i.runId, routineName: i.routineName, expiresAt: i.expiresAt, sessionIds: new Set(), actions: [] },
    });
    return token;
  }

  /** The live grant for a token, or null when unknown, revoked or expired. */
  check(token: string): RoutineGrant | null {
    if (typeof token !== 'string' || !token.startsWith(ROUTINE_GRANT_PREFIX)) return null;
    const hash = digest(token);
    const entry = this.byHash.get(hash.toString('hex'));
    if (!entry || !timingSafeEqual(entry.hash, hash)) return null;
    // Expired is refused but kept until revoke(): the run's finish still reads its actions.
    if (this.now() >= entry.grant.expiresAt) return null;
    return entry.grant;
  }

  /** Ties an opencode session to the run, so its permission asks are answered too. */
  bindSession(token: string, sessionId: string): void {
    this.check(token)?.sessionIds.add(sessionId);
  }

  forSession(sessionId: string): RoutineGrant | null {
    const t = this.now();
    for (const { grant } of this.byHash.values()) {
      if (grant.sessionIds.has(sessionId) && t < grant.expiresAt) return grant;
    }
    return null;
  }

  /** The live grant issued for a routine run (a CLI-brain run names its routine run), or null. */
  forRun(runId: string): RoutineGrant | null {
    if (!runId) return null;
    const t = this.now();
    for (const { grant } of this.byHash.values()) {
      if (grant.runId === runId && t < grant.expiresAt) return grant;
    }
    return null;
  }

  /** The actions auto-approved for a run, until it is revoked (expiry does not drop them). */
  actionsFor(runId: string): string[] {
    for (const { grant } of this.byHash.values()) {
      if (grant.runId === runId) return [...grant.actions];
    }
    return [];
  }

  revoke(runId: string): void {
    for (const [key, { grant }] of this.byHash) {
      if (grant.runId === runId) this.byHash.delete(key);
    }
  }
}
