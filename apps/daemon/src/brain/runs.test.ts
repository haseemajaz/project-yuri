import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrainRuns, type BrainRun } from './runs';

let dir = '';
let file = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-runs-'));
  file = path.join(dir, 'sessions.json');
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const base = (o: Partial<Omit<BrainRun, 'id' | 'token' | 'state' | 'startedAt'>> = {}) => ({
  agent: 'claude' as const, sessionId: null, kind: 'think' as const, cwd: '/w', title: 'Why is the build slow?', workers: [], ...o,
});

describe('BrainRuns', () => {
  it('start mints a unique id and token; byToken finds the live run and nothing after end()', () => {
    const runs = new BrainRuns(file);
    const a = runs.start(base());
    const b = runs.start(base({ kind: 'job', jobId: 'job_1' }));
    expect(a.token).toMatch(/^[0-9a-f]{64}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.id).not.toBe(b.id);
    // Short and safe in a URL or env value (YURI_AGY_JOB=brain_<id>).
    expect(a.id).toMatch(/^[A-Za-z0-9]{8,24}$/);
    expect(a.state).toBe('running');
    expect(runs.byToken(a.token)?.id).toBe(a.id);
    expect(runs.byId(b.id)?.jobId).toBe('job_1');
    runs.end(a.token, 'done');
    expect(runs.byToken(a.token)).toBeUndefined();
    expect(runs.byId(a.id)?.state).toBe('done');
    expect(runs.byToken(b.token)?.id).toBe(b.id);
  });

  it('never matches an empty, wrong or near-miss token', () => {
    const runs = new BrainRuns(file);
    const a = runs.start(base());
    expect(runs.byToken('')).toBeUndefined();
    expect(runs.byToken('nope')).toBeUndefined();
    const flipped = a.token.slice(0, -1) + (a.token.endsWith('0') ? '1' : '0');
    expect(runs.byToken(flipped)).toBeUndefined();
    expect(runs.byToken(`${a.token}0`)).toBeUndefined();
    expect(runs.byToken(undefined as unknown as string)).toBeUndefined();
  });

  it('persists 0600 without tokens', () => {
    const runs = new BrainRuns(file);
    const a = runs.start(base());
    runs.bindSession(a.token, 'ses_1');
    const raw = fs.readFileSync(file, 'utf8');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(raw).not.toContain(a.token);
    expect(raw).not.toMatch(/"token"/);
    expect(raw).toContain('ses_1');
  });

  it('bindSession before any approval → bySession finds it', () => {
    const runs = new BrainRuns(file);
    const a = runs.start(base());
    expect(runs.bySession('ses_late')).toBeUndefined();
    runs.bindSession(a.token, 'ses_late');
    expect(runs.bySession('ses_late')?.id).toBe(a.id);
    // The object the endpoint holds sees the session too.
    expect(runs.byToken(a.token)?.sessionId).toBe('ses_late');
    // An ended run's token binds nothing.
    runs.end(a.token, 'done');
    runs.bindSession(a.token, 'ses_other');
    expect(runs.bySession('ses_other')).toBeUndefined();
  });

  it('sweepInterrupted marks runs left running by an earlier process interrupted, and survives a restart', () => {
    const first = new BrainRuns(file);
    const live = first.start(base({ kind: 'job' }));
    first.bindSession(live.token, 'ses_j');
    const done = first.start(base());
    first.end(done.token, 'done');

    const second = new BrainRuns(file);
    // Tokens never survive a restart.
    expect(second.byToken(live.token)).toBeUndefined();
    const swept = second.sweepInterrupted();
    expect(swept.map((r) => r.id)).toEqual([live.id]);
    expect(second.byId(live.id)?.state).toBe('interrupted');
    expect(second.byId(done.id)?.state).toBe('done');
    // sessionInfo-style lookups survive the restart.
    expect(second.bySession('ses_j')?.cwd).toBe('/w');
    // Persisted: a third process sees it interrupted and sweeps nothing.
    const third = new BrainRuns(file);
    expect(third.byId(live.id)?.state).toBe('interrupted');
    expect(third.sweepInterrupted()).toEqual([]);
  });

  it('sweepInterrupted leaves this process\'s live runs alone', () => {
    const runs = new BrainRuns(file);
    const a = runs.start(base());
    expect(runs.sweepInterrupted()).toEqual([]);
    expect(runs.byToken(a.token)?.state).toBe('running');
  });

  it('keeps the last 500 runs on disk', () => {
    const runs = new BrainRuns(file);
    let last: BrainRun | undefined;
    for (let i = 0; i < 505; i++) { last = runs.start(base({ title: `t${i}` })); runs.end(last.token, 'done'); }
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { runs: Array<{ title: string }> };
    expect(saved.runs).toHaveLength(500);
    expect(saved.runs[0]!.title).toBe('t5');
    expect(saved.runs.at(-1)!.title).toBe('t504');
  }, 15_000);

  it('a missing or corrupt file starts empty', () => {
    fs.writeFileSync(file, '{not json');
    const runs = new BrainRuns(file);
    expect(runs.sweepInterrupted()).toEqual([]);
    expect(runs.start(base()).state).toBe('running');
    expect(new BrainRuns(path.join(dir, 'nope', 'x.json')).sweepInterrupted()).toEqual([]);
  });

  it('refuses opencode: her own server has its own bearer', () => {
    const runs = new BrainRuns(file);
    expect(() => runs.start(base({ agent: 'opencode' as never }))).toThrow();
  });

  it('bindSession refuses a session already bound to another live run', () => {
    const runs = new BrainRuns(file);
    const a = runs.start(base());
    const b = runs.start(base());
    expect(runs.bindSession(a.token, 'ses_x')).toBe(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(runs.bindSession(b.token, 'ses_x')).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(b.token);
    warn.mockRestore();
    expect(runs.byToken(b.token)?.sessionId).toBeNull();
    expect(runs.bySession('ses_x')?.id).toBe(a.id);
    // Re-binding the same run is fine; once the first run ended the session is free again.
    expect(runs.bindSession(a.token, 'ses_x')).toBe(true);
    runs.end(a.token, 'done');
    expect(runs.bindSession(b.token, 'ses_x')).toBe(true);
    expect(runs.bindSession(a.token, 'ses_y')).toBe(false); // ended
  });

  it('pruning to 500 never drops a live run', () => {
    const runs = new BrainRuns(file);
    const live = runs.start(base({ title: 'live' }));
    for (let i = 0; i < 505; i++) { const r = runs.start(base({ title: `t${i}` })); runs.end(r.token, 'done'); }
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { runs: Array<{ id: string; title: string }> };
    expect(saved.runs).toHaveLength(500);
    expect(saved.runs[0]!.id).toBe(live.id);
    expect(runs.byId(live.id)?.state).toBe('running');
    expect(saved.runs.at(-1)!.title).toBe('t504');
  }, 15_000);
});
