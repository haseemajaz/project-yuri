// apps/daemon/src/job-groups.ts
//
// Yuri is the orchestrator: for a request that needs several specialists ("review this with the frontend
// and backend reviewers") she dispatches each its own part under one `group` label. Each job's end-of-job
// announcement is held here until every member of its group has ended, then Yuri is told once, with all the
// parts, so she answers the user once instead of once per specialist.

const MAX_GROUP = 6;

interface Group { pending: Set<string>; parts: string[] }

export class JobGroups {
  private readonly groups = new Map<string, Group>();

  /** Registers a dispatched job as a member of `group`. False when the group is full (it then runs alone). */
  join(group: string, jobId: string): boolean {
    const g = this.groups.get(group) ?? { pending: new Set<string>(), parts: [] };
    if (g.pending.size + g.parts.length >= MAX_GROUP) return false;
    g.pending.add(jobId);
    this.groups.set(group, g);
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
    for (const [name, g] of this.groups) {
      if (!g.pending.delete(jobId)) continue;
      g.parts.push(announcement);
      if (g.pending.size > 0) return null;
      this.groups.delete(name);
      return groupAnnouncement(name, g.parts);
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
