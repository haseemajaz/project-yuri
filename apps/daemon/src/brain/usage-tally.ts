import { addUsage, type Usage } from '../spend/usage';

const MAX_ENTRIES = 500;
/** A run's last events can trail its settle by seconds; after that a session id may legitimately be reused (resume). */
const TOMBSTONE_MS = 60_000;

/**
 * Spend per opencode session, collected from `session.step.ended` events and handed out once
 * when the run that owns the session settles. A session with no step seen has NO entry: seeding
 * with ZERO_USAGE would turn "unknown" into a known zero (and a null price into 0 + null).
 *
 * Bounded: entries nobody takes are evicted oldest-first past MAX_ENTRIES, and a taken id drops
 * late adds for TOMBSTONE_MS so a hung attempt's stragglers cannot re-create an entry.
 */
export class UsageTally {
  private readonly bySession = new Map<string, Usage>();
  private readonly taken = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  add(sessionId: string, u: Usage): void {
    const t = this.now();
    const until = this.taken.get(sessionId);
    if (until !== undefined) {
      if (t < until) return;
      this.taken.delete(sessionId);
    }
    const prev = this.bySession.get(sessionId);
    if (prev) {
      this.bySession.set(sessionId, addUsage(prev, u));
      return;
    }
    this.bySession.set(sessionId, u);
    while (this.bySession.size > MAX_ENTRIES) this.bySession.delete(this.bySession.keys().next().value as string);
  }

  /** Sums the given sessions and forgets them; null when none of them reported a step. */
  take(sessionIds: string[]): Usage | null {
    const t = this.now();
    let total: Usage | null = null;
    for (const id of sessionIds) {
      this.taken.delete(id);
      this.taken.set(id, t + TOMBSTONE_MS);
      const u = this.bySession.get(id);
      if (!u) continue;
      this.bySession.delete(id);
      total = total ? addUsage(total, u) : u;
    }
    while (this.taken.size > MAX_ENTRIES) this.taken.delete(this.taken.keys().next().value as string);
    return total;
  }

  /** A run is about to work in this session again (a resumed job): its events are real, not stragglers. */
  reopen(sessionId: string): void {
    this.taken.delete(sessionId);
  }

  /** Test seam: how many sessions currently hold an entry. */
  get size(): number {
    return this.bySession.size;
  }
}
