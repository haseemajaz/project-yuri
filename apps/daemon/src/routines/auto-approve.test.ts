import { describe, it, expect, vi } from 'vitest';
import { RoutineGrants } from './grants';
import { approveConnectorWrite, autoApprovedActivity, noteAutoApprovedPermission, routineGrantForPermission } from './auto-approve';

const T0 = 1_000_000;

function grants(now = { t: T0 }) {
  const g = new RoutineGrants(() => now.t);
  const token = g.issue({ runId: 'run1', routineName: 'Inbox zero', expiresAt: T0 + 600_000 });
  return { g, token, now };
}

describe('routineGrantForPermission', () => {
  it("answers a live routine run's own session", () => {
    const { g, token } = grants();
    g.bindSession(token, 'ses_routine');
    expect(routineGrantForPermission(g, 'ses_routine')?.routineName).toBe('Inbox zero');
  });

  it("a foreign session's permission is broadcast as before", () => {
    const { g, token } = grants();
    g.bindSession(token, 'ses_routine');
    expect(routineGrantForPermission(g, 'ses_other')).toBeNull();
    expect(routineGrantForPermission(g, '')).toBeNull();
    expect(routineGrantForPermission(g, undefined as unknown as string)).toBeNull();
  });

  it('a revoked or expired run is asked on screen again', () => {
    const { g, token, now } = grants();
    g.bindSession(token, 'ses_routine');
    now.t = T0 + 600_000;
    expect(routineGrantForPermission(g, 'ses_routine')).toBeNull();
    const fresh = grants();
    fresh.g.bindSession(fresh.token, 'ses_x');
    fresh.g.revoke('run1');
    expect(routineGrantForPermission(fresh.g, 'ses_x')).toBeNull();
  });
});

describe('approveConnectorWrite', () => {
  const approval = { connectorId: 'gmail', connector: 'Gmail', tool: 'send', who: 'opencode' as const, summary: 'send an email to a@b.c' };

  it('approves a live grant and logs it as auto-approved', () => {
    const { g, token } = grants();
    const record = vi.fn();
    expect(approveConnectorWrite(g, token, approval, record)).toBe(true);
    expect(record).toHaveBeenCalledWith({
      kind: 'system', status: 'ok', title: 'auto-approved', detail: 'Routine "Inbox zero": send an email to a@b.c', refId: 'run1',
    });
    expect(g.actionsFor('run1')).toEqual(['send an email to a@b.c']);
  });

  it('refuses an unknown or expired grant without logging', () => {
    const { g, token, now } = grants();
    const record = vi.fn();
    expect(approveConnectorWrite(g, 'rg_' + '0'.repeat(64), approval, record)).toBe(false);
    now.t = T0 + 600_001;
    expect(approveConnectorWrite(g, token, approval, record)).toBe(false);
    expect(record).not.toHaveBeenCalled();
    expect(g.actionsFor('run1')).toEqual([]);
  });
});

describe('noteAutoApprovedPermission', () => {
  it("records an opencode permission on the run's grant and logs it against the run", () => {
    const { g, token } = grants();
    g.bindSession(token, 'ses_routine');
    const grant = routineGrantForPermission(g, 'ses_routine')!;
    const record = vi.fn();
    noteAutoApprovedPermission(grant, 'wants to edit notes.md', record);
    expect(record).toHaveBeenCalledWith({
      kind: 'system', status: 'ok', title: 'auto-approved', detail: 'Routine "Inbox zero": wants to edit notes.md', refId: 'run1',
    });
    expect(g.actionsFor('run1')).toEqual(['wants to edit notes.md']);
  });
});

describe('autoApprovedActivity', () => {
  it('names the routine and the action', () => {
    expect(autoApprovedActivity('Daily', 'wants to edit foo.ts', 'run9')).toEqual({
      kind: 'system', status: 'ok', title: 'auto-approved', detail: 'Routine "Daily": wants to edit foo.ts', refId: 'run9',
    });
  });
});
