import { describe, it, expect } from 'vitest';
import { ROUTINE_GRANT_PREFIX, RoutineGrants } from './grants';

function make(start = 1_000_000) {
  let now = start;
  const grants = new RoutineGrants(() => now);
  return { grants, advance: (ms: number) => { now += ms; } };
}

describe('RoutineGrants', () => {
  it('issue returns an rg_ token that check finds', () => {
    const { grants } = make();
    const token = grants.issue({ runId: 'r1', routineName: 'Inbox', expiresAt: 2_000_000 });
    expect(token.startsWith(ROUTINE_GRANT_PREFIX)).toBe(true);
    expect(token).toMatch(/^rg_[0-9a-f]{64}$/);
    expect(grants.check(token)).toMatchObject({ token, runId: 'r1', routineName: 'Inbox', expiresAt: 2_000_000 });
  });

  it('issues a distinct token every time', () => {
    const { grants } = make();
    const a = grants.issue({ runId: 'r1', routineName: 'A', expiresAt: 2_000_000 });
    const b = grants.issue({ runId: 'r2', routineName: 'B', expiresAt: 2_000_000 });
    expect(a).not.toBe(b);
    expect(grants.check(a)!.runId).toBe('r1');
    expect(grants.check(b)!.runId).toBe('r2');
  });

  it('check is null for unknown, near-miss and non-string tokens', () => {
    const { grants } = make();
    const token = grants.issue({ runId: 'r1', routineName: 'A', expiresAt: 2_000_000 });
    expect(grants.check('rg_x')).toBeNull();
    expect(grants.check('')).toBeNull();
    expect(grants.check(token.slice(0, -1))).toBeNull();
    expect(grants.check(`${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`)).toBeNull();
    expect(grants.check(`${token}0`)).toBeNull();
    expect(grants.check(token.toUpperCase())).toBeNull();
    expect(grants.check(undefined as unknown as string)).toBeNull();
  });

  it('check is null after revoke', () => {
    const { grants } = make();
    const token = grants.issue({ runId: 'r1', routineName: 'A', expiresAt: 2_000_000 });
    const other = grants.issue({ runId: 'r2', routineName: 'B', expiresAt: 2_000_000 });
    grants.revoke('r1');
    expect(grants.check(token)).toBeNull();
    expect(grants.check(other)).not.toBeNull();
    grants.revoke('nope'); // unknown run: no-op
  });

  it('check is null after expiresAt', () => {
    const { grants, advance } = make(1_000_000);
    const token = grants.issue({ runId: 'r1', routineName: 'A', expiresAt: 1_000_500 });
    advance(499);
    expect(grants.check(token)).not.toBeNull();
    advance(1);
    expect(grants.check(token)).toBeNull();
  });

  it('forSession finds a bound session only while the grant is live', () => {
    const { grants, advance } = make(1_000_000);
    const token = grants.issue({ runId: 'r1', routineName: 'A', expiresAt: 1_001_000 });
    expect(grants.forSession('ses_1')).toBeNull();
    grants.bindSession(token, 'ses_1');
    expect(grants.forSession('ses_1')).toMatchObject({ runId: 'r1' });
    expect(grants.check(token)!.sessionIds.has('ses_1')).toBe(true);
    expect(grants.forSession('ses_2')).toBeNull();
    advance(1_000);
    expect(grants.forSession('ses_1')).toBeNull();
  });

  it('forSession is null once the run is revoked', () => {
    const { grants } = make();
    const token = grants.issue({ runId: 'r1', routineName: 'A', expiresAt: 2_000_000 });
    grants.bindSession(token, 'ses_1');
    grants.revoke('r1');
    expect(grants.forSession('ses_1')).toBeNull();
  });

  it('bindSession is a no-op for an unknown or expired token', () => {
    const { grants, advance } = make(1_000_000);
    grants.bindSession('rg_nope', 'ses_1');
    expect(grants.forSession('ses_1')).toBeNull();
    const token = grants.issue({ runId: 'r1', routineName: 'A', expiresAt: 1_000_100 });
    advance(200);
    grants.bindSession(token, 'ses_2');
    expect(grants.forSession('ses_2')).toBeNull();
  });

  it('keeps the auto-approved actions of a run until it is revoked — also past expiry', () => {
    const { grants, advance } = make(1_000_000);
    const token = grants.issue({ runId: 'r1', routineName: 'A', expiresAt: 1_000_100 });
    grants.issue({ runId: 'r2', routineName: 'B', expiresAt: 1_000_100 });
    expect(grants.actionsFor('r1')).toEqual([]);
    grants.check(token)!.actions.push('send an email to a@b.c');
    advance(200);
    expect(grants.check(token)).toBeNull();
    // The run's finish (after its cap) still reads what was approved for it.
    expect(grants.actionsFor('r1')).toEqual(['send an email to a@b.c']);
    expect(grants.actionsFor('r2')).toEqual([]);
    grants.revoke('r1');
    expect(grants.actionsFor('r1')).toEqual([]);
  });

  it('forRun finds the live grant of a routine run, not an expired or revoked one', () => {
    const { grants, advance } = make();
    grants.issue({ runId: 'r1', routineName: 'Inbox', expiresAt: 1_000_100 });
    expect(grants.forRun('r1')?.runId).toBe('r1');
    expect(grants.forRun('r2')).toBeNull();
    expect(grants.forRun('')).toBeNull();
    advance(100);
    expect(grants.forRun('r1')).toBeNull();
    grants.issue({ runId: 'r3', routineName: 'X', expiresAt: 2_000_000 });
    grants.revoke('r3');
    expect(grants.forRun('r3')).toBeNull();
  });
});
