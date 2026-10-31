// apps/daemon/src/job-groups.ts
//
// Yuri is the orchestrator: for a request that needs several specialists ("review this with the frontend
// and backend reviewers") she dispatches each its own part under one `group` label. Each job's end-of-job
// announcement is held here until every member of its group has ended, then Yuri is told once, with all the
// parts, so she answers the user once instead of once per specialist.

const MAX_GROUP = 6;
/**
 * One request's dispatches arrive within seconds of each other (an over-budget card can hold one for up
 * to its 2-minute timeout). A label used after this window belongs to a NEW request, so it starts a new
 * group: labels like "review" repeat, and two requests' reports must never be merged into one answer.
 */
export const GROUP_JOIN_WINDOW_MS = 3 * 60_000;

interface Group { label: string; startedAt: number; pending: Set<string>; parts: string[] }

export class JobGroups {
  private readonly groups = new Map<number, Group>();
  private nextKey = 1;

  constructor(private readonly now: () => number = Date.now) {}

  /** Registers a dispatched job as a member of `label`'s group. False when the group is full (it then runs alone). */
  join(label: string, jobId: string): boolean {
    let g = [...this.groups.values()].find((x) => x.label === label && this.now() - x.startedAt < GROUP_JOIN_WINDOW_MS);
    if (!g) {
      g = { label, startedAt: this.now(), pending: new Set<string>(), parts: [] };
      this.groups.set(this.nextKey++, g);
    }
    if (g.pending.size + g.parts.length >= MAX_GROUP) return false;
    g.pending.add(jobId);
    return true;
  }

  /** Whether this job is still awaited by a group. */
  isMember(jobId: string): boolean {
    for (const g of this.groups.values()) if (g.pending.has(jobId)) return true;
    return false;
  }

  /**
   * A job ended with this announcement. For a group member, returns the combined announcement once the last
   * member is in (and forgets the group), else null — the caller says nothing yet. Any other job's comes back
   * unchanged.
   */
  finish(jobId: string, announcement: string): string | null {
    for (const [key, g] of this.groups) {
      if (!g.pending.delete(jobId)) continue;
      g.parts.push(announcement);
      if (g.pending.size > 0) return null;
      this.groups.delete(key);
      return groupAnnouncement(g.label, g.parts);
    }
    return announcement;
  }
}

export function groupAnnouncement(group: string, parts: string[]): string {
  if (parts.length === 1) return parts[0]!;
  return [
    `All ${parts.length} parts of "${group}" are back. Each part below is one specialist's report, with its own facts.`,
    ...parts.map((part, i) => `--- Part ${i + 1} of ${parts.length} ---\n${part}`),
    '---',
    'Give the user ONE spoken answer for the whole request, not one per part: what each specialist found, where they ' +
      'agree or conflict, and the few things that matter most. Each part\'s own closing instructions still apply to ' +
      'its own facts (never claim tests passed unless that part shows a test run; a part that ended with a question ' +
      'still needs that question asked).',
  ].join('\n\n');
}

export const jobGroups = new JobGroups();
