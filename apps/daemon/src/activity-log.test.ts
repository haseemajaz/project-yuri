// apps/daemon/src/activity-log.test.ts
import { describe, it, expect } from 'vitest';
import { ActivityLog } from './activity-log';

describe('ActivityLog', () => {
  it('records events newest-last and assigns id/ts', () => {
    const log = new ActivityLog();
    const e = log.record({ kind: 'tool', title: 'tool · x', status: 'running' });
    expect(e.id).toBeTruthy();
    expect(e.ts).toBeGreaterThan(0);
    expect(log.list()).toHaveLength(1);
  });

  it('caps at 200, dropping oldest', () => {
    const log = new ActivityLog();
    for (let i = 0; i < 250; i++) log.record({ kind: 'system', title: `e${i}`, status: 'info' });
    const list = log.list();
    expect(list).toHaveLength(200);
    expect(list[0].title).toBe('e50');
    expect(list[199].title).toBe('e249');
  });

  it('update() flips status in place by refId and fires onChange', () => {
    const log = new ActivityLog();
    let fired = 0;
    log.onChange = () => { fired++; };
    log.record({ kind: 'tool', title: 'tool · run', status: 'running', refId: 'call_1' });
    log.update('call_1', { status: 'ok', detail: 'done' });
    const found = log.list().find((e) => e.refId === 'call_1')!;
    expect(found.status).toBe('ok');
    expect(found.detail).toBe('done');
    expect(fired).toBe(2);
  });

  it('clear() empties the buffer', () => {
    const log = new ActivityLog();
    log.record({ kind: 'system', title: 'x', status: 'info' });
    log.clear();
    expect(log.list()).toHaveLength(0);
  });
});
