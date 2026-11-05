import { describe, expect, it, vi } from 'vitest';
import { SpecialistJudge } from './judge';

const specialist: any = { id: 'sp1', name: 'Builder', goodAt: 'tests', permission: 'edits', folders: ['/repo'], agent: 'claude' };
const run = { runId: 'r1', specialistId: 'sp1', agent: 'claude' as const, task: 'Build', cwd: '/repo', recentLog: [] };
function setup(brain = vi.fn(async () => ({ text: '{"decision":"allow","reason":"safe"}', costUsd: 0.1 }))) {
  const rows: any[] = [];
  const store: any = { rules: () => [], record: (r: any) => { const row = { ...r, id: `d${rows.length}`, verdict: null }; rows.push(row); return row; } };
  const judge = new SpecialistJudge({ store, brain: { judge: brain }, specialists: { get: () => specialist } as any, home: '/home/u', realpath: (p) => p, readJson: () => ({}), shellJudgeable: () => true, broadcast: (r) => rows.push(r), now: () => Date.parse('2026-10-30T12:00:00Z') });
  return { judge, brain, rows };
}
describe('SpecialistJudge', () => {
  it('stage 2 is never called for a hard line', async () => {
    const s = setup(vi.fn(() => { throw new Error('must not call'); }));
    const result = await s.judge.decide(run, 'Bash', { command: 'git push origin main' });
    expect(result.reasonType).toBe('hard_line'); expect(s.brain).not.toHaveBeenCalled();
  });
  it('grant allows edits inside folders at edits level only', async () => {
    const s = setup();
    expect((await s.judge.decide(run, 'Write', { file_path: '/repo/a.ts' })).reasonType).toBe('grant');
  });
  it('daily cap sends to the user', async () => {
    const s = setup();
    for (let i = 0; i < 61; i++) await s.judge.decide({ ...run, runId: `r${i}` }, 'Unknown', { value: 'x' });
    expect(s.brain).toHaveBeenCalledTimes(60);
    expect(s.rows.filter((r) => r.reasonType === 'cap').length).toBeGreaterThan(0);
  });
  it('per-run cap', async () => {
    const s = setup();
    for (let i = 0; i < 21; i++) await s.judge.decide(run, 'Unknown', { value: `x${i}` });
    expect(s.brain).toHaveBeenCalledTimes(20);
    expect(s.rows.some((r) => r.reasonType === 'cap')).toBe(true);
  });
  it('brain timeout or garbage → user', async () => {
    const timeout = setup(vi.fn(async () => null));
    expect((await timeout.judge.decide(run, 'Unknown', { value: 'x' })).decision).toBe('user');
    const garbage = setup(vi.fn(async () => ({ text: 'not json', costUsd: null })));
    expect((await garbage.judge.decide(run, 'Unknown', { value: 'x' })).reasonType).toBe('brain_timeout');
  });
  it('brain allow is applied and recorded with cost', async () => {
    const s = setup();
    const result = await s.judge.decide(run, 'Unknown', { value: 'x' });
    expect(result.decision).toBe('allow');
    expect(s.rows[0]).toMatchObject({ decision: 'allow', reasonType: 'brain', costUsd: 0.1, specialistId: 'sp1' });
  });
  it('shell on opencode goes to the user even if a rule allows it', async () => {
    const s = setup();
    (s.judge as any).d.shellJudgeable = () => false;
    (s.judge as any).d.store.rules = () => [{ id: 'u', kind: 'shell', pattern: 'git status', decision: 'allow', source: 'user_verdict', createdAt: 1 }];
    const result = await s.judge.decide({ ...run, agent: 'opencode' }, 'Bash', { command: 'git status' });
    expect(result).toMatchObject({ decision: 'user', reasonType: 'hard_line' });
    expect(s.brain).not.toHaveBeenCalled();
  });
  it('verdict rule beats default', async () => {
    const s = setup();
    (s.judge as any).d.store.rules = () => [{ id: 'u', kind: 'shell', pattern: 'git status', decision: 'deny', source: 'user_verdict', createdAt: 1 }];
    expect((await s.judge.decide(run, 'Bash', { command: 'git status' })).decision).toBe('deny');
  });
  it('headless user outcome is recorded as headless', async () => {
    const s = setup(vi.fn(async () => null));
    const result = await s.judge.decide({ ...run, headless: true }, 'Unknown', { value: 'x' });
    expect(result).toMatchObject({ decision: 'user', reasonType: 'headless' });
    expect(s.rows[0]).toMatchObject({ reasonType: 'headless', decision: 'user' });
  });
  it('headless hard lines retain their hard-line reason', async () => {
    const s = setup();
    const result = await s.judge.decide({ ...run, headless: true }, 'Bash', { command: 'git push origin main' });
    expect(result.reasonType).toBe('hard_line');
  });
});
