// apps/daemon/src/activity-log.test.ts
import { describe, it, expect } from 'vitest';
import { ActivityLog, capDebug, describeError } from './activity-log';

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

describe('debug details', () => {
  it('keeps the END of long output, where the failure is', () => {
    const d = capDebug({ output: 'x'.repeat(10_000) + 'FATAL: boom' });
    expect(d?.output?.endsWith('FATAL: boom')).toBe(true);
    expect(d!.output!.length).toBeLessThan(4100);
  });

  it('drops empty facts and clamps long ones', () => {
    const d = capDebug({ facts: { a: '', b: 0, c: 'y'.repeat(1000), d: false } });
    expect(d?.facts).toMatchObject({ b: 0, d: false });
    expect('a' in d!.facts!).toBe(false);
    expect(String(d!.facts!.c).length).toBeLessThan(310);
  });

  it('returns undefined for an empty block', () => {
    expect(capDebug({})).toBeUndefined();
    expect(capDebug(undefined)).toBeUndefined();
  });

  it('merges debug on update instead of replacing it', () => {
    const log = new ActivityLog();
    log.record({ kind: 'job', title: 'job', status: 'running', refId: 'j1', debug: { facts: { agent: 'claude' } } });
    log.update('j1', { status: 'failed', debug: { error: 'exit 1' } });
    const e = log.list()[0];
    expect(e.debug).toEqual({ facts: { agent: 'claude' }, error: 'exit 1' });
  });

  it('keeps the facts from the start when the finish adds more', () => {
    const log = new ActivityLog();
    log.record({ kind: 'tool', title: 't', status: 'running', refId: 't1', debug: { facts: { tool: 'x', args: '{}' } } });
    log.update('t1', { status: 'failed', debug: { error: 'nope', facts: { duration: '1.0s' } } });
    expect(log.list()[0].debug).toEqual({ error: 'nope', facts: { tool: 'x', args: '{}', duration: '1.0s' } });
  });

  it('describes errors with their code, status and cause', () => {
    const err: any = new Error('spawn claude ENOENT');
    err.code = 'ENOENT';
    err.cause = new Error('not on PATH');
    const text = describeError(err);
    expect(text).toContain('Error · ENOENT: spawn claude ENOENT');
    expect(text).toContain('cause: Error: not on PATH');
    expect(describeError('plain')).toBe('plain');
    expect(describeError({ status: 500, message: 'Internal' })).toContain('500: Internal');
  });
});
