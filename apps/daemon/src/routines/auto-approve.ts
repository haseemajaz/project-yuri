// apps/daemon/src/routines/auto-approve.ts
//
// The two places an "allow changes" routine run skips the on-screen click: a connector write
// carrying its grant token, and an opencode permission asked from a session bound to its grant.
// Both are logged the same way. "auto-approved" is deliberately not "done": the approval is
// given here, and the call it unblocks may still fail.

import type { ActivityLog } from '../activity-log';
import type { RoutineGrant, RoutineGrants } from './grants';

type Record = Pick<ActivityLog, 'record'>['record'];

/** `refId` is the run's id, so the entry is tied to the run it was approved for. */
export function autoApprovedActivity(routineName: string, action: string, runId: string) {
  return {
    kind: 'system' as const, status: 'ok' as const, title: 'auto-approved',
    detail: `Routine "${routineName}": ${action}`, refId: runId,
  };
}

/** Records one auto-approval on the run's grant (for its details) and in the activity log. */
export function noteAutoApprovedPermission(grant: RoutineGrant, action: string, record: Record): void {
  grant.actions.push(action);
  record(autoApprovedActivity(grant.routineName, action, grant.runId));
}

/** The live routine grant behind an opencode permission, or null — then it is asked on screen as before. */
export function routineGrantForPermission(grants: Pick<RoutineGrants, 'forSession'>, sessionId: string): RoutineGrant | null {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  return grants.forSession(sessionId);
}

/** The connector hub's `autoApprove`: true (and logged) only for a live grant. */
export function approveConnectorWrite(
  grants: Pick<RoutineGrants, 'check'>, token: string, approval: { summary: string }, record: Record,
): boolean {
  const g = grants.check(token);
  if (!g) return false;
  noteAutoApprovedPermission(g, approval.summary, record);
  return true;
}
