import { addUsage, type Usage } from '../spend/usage';

/**
 * Spend per opencode session, collected from `session.step.ended` events and handed out once
 * when the run that owns the session settles. A session with no step seen has NO entry: seeding
 * with ZERO_USAGE would turn "unknown" into a known zero (and a null price into 0 + null).
 */
export class UsageTally {
  private readonly bySession = new Map<string, Usage>();

  add(sessionId: string, u: Usage): void {
    const prev = this.bySession.get(sessionId);
    this.bySession.set(sessionId, prev ? addUsage(prev, u) : u);
  }

  /** Sums the given sessions and forgets them; null when none of them reported a step. */
  take(sessionIds: string[]): Usage | null {
    let total: Usage | null = null;
    for (const id of sessionIds) {
      const u = this.bySession.get(id);
      if (!u) continue;
      this.bySession.delete(id);
      total = total ? addUsage(total, u) : u;
    }
    return total;
  }
}
