// apps/daemon/src/brain/brain-router.test.ts
//
// The router with fake brains (configurable capabilities and failures), plus one comparison of
// router.consult against OpencodeBrain.consult on the same fake opencode failures (R14).
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { BrainRouter, BrainTasks, canRun, opencodeChain, JUDGE_OPENCODE_TIMEOUT_MS, ROUTINE_RETRY_MIN_MS, ROUTINE_STALL_MS, SPECIALIST_IDLE_MS, type BrainProgress } from './brain-router';
import {
  BrainTimeout, BrainUnavailable, UNREACHABLE_MSG, UNREACHABLE_TEXT,
  type Brain, type BrainCapabilities, type BrainStage, type ThinkRequest,
} from './brain';
import type { BrainChoice, BrainId } from './brain-choice';
import { OpencodeBrain } from './opencode-brain';
import { opencodeAsBrain } from './opencode-adapter';
import { activityLog, type ActivityLog } from '../activity-log';
import type { Usage } from '../spend/usage';

const FULL: BrainCapabilities = { toolFreeRuns: true, approvals: 'cards', yuriTools: true, chooseSessionId: true, reportsCost: true, persistsAlways: true, enforcedReadonly: true, auditedEdits: true };
const u = (cost: number): Usage => ({ costUsd: cost, tokensIn: 1, tokensOut: 1, tokensCache: 0 });

type ThinkFn = (req: ThinkRequest) => Promise<{ text: string; sessions: string[] }>;

function fakeBrain(id: BrainId, over: Partial<Brain> & { think?: ThinkFn; caps?: Partial<BrainCapabilities>; state?: 'ready' | 'failed' } = {}) {
  let n = 0;
  const think: ThinkFn = over.think ?? (async () => ({ text: `${id} answer`, sessions: [`${id}_${++n}`] }));
  const b: Brain & { calls: ThinkRequest[] } = {
    id,
    capabilities: { ...FULL, ...over.caps },
    status: { state: over.state ?? 'ready', binary: null, agent: id } as never,
    setOnStatusChange: vi.fn(),
    warm: vi.fn(async () => {}),
    shutdown: vi.fn(async () => {}),
    calls: [],
    attemptThink: vi.fn(async (req: ThinkRequest) => { b.calls.push(req); return think(req); }),
    summarise: vi.fn(async () => `${id} summary`),
    runJob: vi.fn(async () => `${id} job`),
    takeUsage: vi.fn((ids: string[]) => (ids.length ? u(ids.length) : null)),
    reopenUsage: vi.fn(),
    onSpend: null, onPermission: null, onPermissionResolved: null, onForm: null, onFormResolved: null,
    listPermissions: vi.fn(() => []),
    replyPermission: vi.fn(async () => ({ ok: true })),
    ownsPermission: vi.fn((pid: string) => pid.startsWith(id === 'claude' ? 'cperm_' : id === 'agy' ? 'aperm_' : 'per_')),
    ownsForm: vi.fn((fid: string) => (id === 'claude' ? fid.startsWith('yuri-form-cq_') : false)),
    ownsSession: vi.fn((sid: string) => sid.startsWith(`${id}_`)),
    listForms: vi.fn(() => []),
    replyForm: vi.fn(async () => true),
    sessionInfo: vi.fn(async () => ({ title: id })),
    sessionKind: vi.fn(async () => id),
    sessionWorkers: vi.fn(async () => []),
    digestSession: vi.fn(async () => null),
    openInTerminalCommand: vi.fn(async () => null),
    listModels: vi.fn(async () => null),
    ...over,
  } as never;
  return b;
}

const claudeChoice: BrainChoice = { agent: 'claude', tiers: { fast: { model: 'haiku', effort: 'low' }, deep: { model: 'sonnet' }, max: { model: 'opus', effort: 'high' } } };
const agyChoice: BrainChoice = { agent: 'agy', tiers: { fast: { model: 'gemini-3.8-flash-low' }, deep: { model: 'gemini-3.8-flash-high' }, max: { model: 'claude-opus-4-6-thinking' } } };
const ocChoice: BrainChoice = { agent: 'opencode', tiers: {} };

function setup(brains: Brain[], choices: BrainChoice[], smartTiers = true, projectDirs: string[] = []) {
  const record = vi.fn();
  const activity = { record } as unknown as ActivityLog;
  const router = new BrainRouter({ activity, projectDirs: () => projectDirs });
  for (const b of brains) router.register(b);
  router.configure({ choices, smartTiers });
  const spend = vi.fn();
  router.onSpend = spend;
  return { router, record, spend };
}
const titles = (record: ReturnType<typeof vi.fn>) => record.mock.calls.map((c) => c[0].title);
const entry = (record: ReturnType<typeof vi.fn>, title: string) => record.mock.calls.map((c) => c[0]).find((e) => e.title === title);

beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('consult', () => {
  it('default config → only opencode called, consult result identical', async () => {
    const oc = fakeBrain('opencode');
    const claude = fakeBrain('claude');
    const { router, record, spend } = setup([oc, claude], [ocChoice], false);
    expect(await router.consult('what is up', 'ctx')).toBe('opencode answer');
    expect(claude.attemptThink).not.toHaveBeenCalled();
    expect(oc.calls[0]).toMatchObject({
      task: 'what is up', timeoutMs: 90_000, profile: 'readonly', workers: [], model: { model: '' },
      prompt: 'ctx\n\n---\n\nUser request: what is up\n\nAnswer directly and concisely. If this needs multi-step work, do the reasoning and give the final answer/result.',
    });
    expect(record).not.toHaveBeenCalled();
    // Today's spend row: label = first line, no tier text.
    expect(spend).toHaveBeenCalledWith({ source: 'think', agent: 'opencode', refId: 'opencode_1', label: 'what is up', usage: u(1) });
  });

  it('an empty choice list is today\'s opencode (R11)', async () => {
    const oc = fakeBrain('opencode');
    const { router } = setup([oc], [], false);
    expect(await router.consult('q')).toBe('opencode answer');
  });

  it('claude BrainUnavailable → opencode answers; trace names both agents', async () => {
    const claude = fakeBrain('claude', { think: async () => { throw Object.assign(new BrainUnavailable('usage limit'), { sessions: ['claude_9'] }); } });
    const oc = fakeBrain('opencode');
    const { router, record, spend } = setup([oc, claude], [claudeChoice, ocChoice]);
    expect(await router.consult('Compare the two plans in detail')).toBe('opencode answer');
    const e = entry(record, 'think · answered after fallback');
    expect(e.debug.trace.join('\n')).toContain('claude/sonnet (deep) failed → opencode/default (deep) (usage limit)');
    expect(e.detail).toBe('1 model attempt(s) failed before one answered · opencode/default (deep)');
    // Booked once, both brains' sessions summed, labelled with the tier that answered.
    expect(spend).toHaveBeenCalledTimes(1);
    expect(spend.mock.calls[0][0]).toMatchObject({ source: 'think', agent: 'opencode', refId: 'claude_9', label: 'Compare the two plans in detail · opencode/default (deep)', usage: { costUsd: 2 } });
  });

  it('every brain unavailable → today\'s sentence', async () => {
    const claude = fakeBrain('claude', { think: async () => { throw new BrainUnavailable('usage limit'); } });
    const oc = fakeBrain('opencode', { think: async () => { throw new BrainUnavailable(UNREACHABLE_MSG); } });
    const { router, record } = setup([oc, claude], [claudeChoice, ocChoice]);
    expect(await router.consult('Compare the plans')).toBe(UNREACHABLE_TEXT);
    expect(entry(record, 'think · failed').debug.trace.at(-1)).toBe(`gave up: ${UNREACHABLE_MSG}`);
  });

  it('a timeout moves to the next brain too', async () => {
    const claude = fakeBrain('claude', { think: async () => { throw new BrainTimeout(); } });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [claudeChoice, ocChoice]);
    expect(await router.consult('Compare the plans')).toBe('opencode answer');
  });

  it('quick think fails → retried once on the same brain\'s deep model, then the next brain', async () => {
    const claude = fakeBrain('claude', { think: async () => { throw new BrainUnavailable('overloaded'); } });
    const oc = fakeBrain('opencode');
    const { router, record } = setup([oc, claude], [claudeChoice, ocChoice]);
    expect(await router.consult('what time is it in Tokyo')).toBe('opencode answer');
    expect(claude.calls.map((c) => c.model)).toEqual([{ model: 'haiku', effort: 'low' }, { model: 'sonnet' }]);
    const trace: string[] = entry(record, 'think · answered after fallback').debug.trace;
    expect(trace[0]).toBe('claude/haiku (fast, effort low) failed → claude/sonnet (deep) (overloaded)');
    expect(trace[1]).toBe('claude/sonnet (deep) failed → opencode/default (deep) (overloaded)');
  });

  it('an empty quick answer escalates to deep on the same brain', async () => {
    let n = 0;
    const claude = fakeBrain('claude', { think: async () => ({ text: ++n === 1 ? '  ' : 'deep answer', sessions: [`claude_${n}`] }) });
    const { router } = setup([claude], [claudeChoice]);
    expect(await router.consult('capital of France')).toBe('deep answer');
  });

  it('a think reaches max only by depth max; max modelUnavailable → same brain deep, then next brain', async () => {
    const claude = fakeBrain('claude', {
      think: async (r) => {
        if (r.model.model === 'opus') throw new BrainUnavailable('opus not offered', true);
        throw new BrainUnavailable('usage limit');
      },
    });
    const oc = fakeBrain('opencode');
    const { router, record } = setup([oc, claude], [claudeChoice, ocChoice]);
    expect(await router.consult('Design the whole architecture of a compiler, step by step and in depth', '', { depth: 'max' })).toBe('opencode answer');
    expect(claude.calls.map((c) => c.model.model)).toEqual(['opus', 'sonnet']);
    const trace: string[] = entry(record, 'think · answered after fallback').debug.trace;
    expect(trace[0]).toBe('claude/opus (max, effort high) unavailable → claude/sonnet (deep) (opus not offered)');
    expect(trace[1]).toMatch(/^claude\/sonnet \(deep\) failed → opencode\//);
    // Without depth max, even a hard question stays on deep.
    claude.calls.length = 0;
    await router.consult('Design the whole architecture of a compiler, step by step and in depth');
    expect(claude.calls[0].model.model).toBe('sonnet');
  });

  it('a plain error (not unavailable / timeout) stops the walk', async () => {
    const claude = fakeBrain('claude', { think: async () => { throw new Error('boom'); } });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [claudeChoice, ocChoice]);
    expect(await router.consult('Compare the plans')).toBe('My reasoning brain hit an error on that one (boom). Ask me again in a moment.');
    expect(oc.attemptThink).not.toHaveBeenCalled();
  });

  it('spend label and Activity detail carry describeTier', async () => {
    const claude = fakeBrain('claude', { think: async () => { throw new BrainTimeout(); } });
    const { router, record, spend } = setup([claude], [claudeChoice]);
    claude.takeUsage = vi.fn(() => u(1));
    await router.consult('Compare the plans', '', { effort: 'high' });
    expect(entry(record, 'think · failed').detail).toBe('Timed out — Compare the plans · claude/sonnet (deep, effort high)');
    expect(spend.mock.calls[0][0].label).toBe('Compare the plans · claude/sonnet (deep, effort high)');
  });

  it('an effort on agy is dropped with one Activity note (R5)', async () => {
    const agy = fakeBrain('agy');
    const { router, record } = setup([agy], [agyChoice]);
    await router.consult('Compare the plans', '', { effort: 'max' });
    expect(agy.calls[0].model).toEqual({ model: 'gemini-3.8-flash-high' });
    expect(titles(record)).toEqual(["effort max isn't available for agy/gemini-3.8-flash-high"]);
  });
});

describe('judge', () => {
  it('books the usage of a judgment that failed, then asks the next brain', async () => {
    const oc = fakeBrain('opencode', { judge: vi.fn(async () => { throw Object.assign(new Error('timeout'), { usage: u(0.01) }); }) });
    const claude = fakeBrain('claude', { judge: vi.fn(async () => ({ text: 'claude', usage: u(0.02) })) });
    const { router, spend } = setup([oc, claude], [ocChoice, claudeChoice]);
    expect(await router.judge('p', { specialistId: 'sp-1', runId: 'run-1' })).toEqual({ text: 'claude', costUsd: 0.02 });
    expect(spend).toHaveBeenCalledWith(expect.objectContaining({ source: 'judge', agent: 'opencode', usage: u(0.01) }));
    expect(spend).toHaveBeenCalledWith(expect.objectContaining({ source: 'judge', agent: 'claude', usage: u(0.02) }));
  });
  it('gives opencode time for its slow first chunk, the CLI brains the asked budget', async () => {
    const oc = fakeBrain('opencode', { judge: vi.fn(async () => ({ text: 'oc' })) });
    const claude = fakeBrain('claude', { judge: vi.fn(async () => ({ text: 'claude' })) });
    await setup([oc], [ocChoice]).router.judge('p', { specialistId: 's', runId: 'r', timeoutMs: 30_000 });
    expect((oc.judge as any).mock.calls[0][1].timeoutMs).toBe(JUDGE_OPENCODE_TIMEOUT_MS);
    await setup([claude], [claudeChoice]).router.judge('p', { specialistId: 's', runId: 'r', timeoutMs: 30_000 });
    expect((claude.judge as any).mock.calls[0][1].timeoutMs).toBe(30_000);
  });
  it('skips agy and books judge spend with the specialist id', async () => {
    const agy = fakeBrain('agy', { judge: vi.fn(async () => ({ text: 'agy' })) });
    const claude = fakeBrain('claude', { judge: vi.fn(async () => ({ text: 'claude', usage: u(0.02) })) });
    const { router, spend } = setup([agy, claude], [agyChoice, claudeChoice]);
    expect(await router.judge('prompt', { specialistId: 'sp-1', runId: 'run-1' })).toEqual({ text: 'claude', costUsd: 0.02 });
    expect(agy.judge).not.toHaveBeenCalled();
    expect(claude.judge).toHaveBeenCalled();
    expect(spend).toHaveBeenCalledWith(expect.objectContaining({ source: 'judge', specialistId: 'sp-1', refId: 'run-1', usage: u(0.02) }));
  });
});

describe('capabilities', () => {
  it('canRun: approvals none → skipped for job and routine-allow, allowed for think', () => {
    const b = fakeBrain('agy', { caps: { approvals: 'none', toolFreeRuns: false } });
    expect(canRun(b, 'think')).toBe(true);
    expect(canRun(b, 'routine')).toBe(true);
    expect(canRun(b, 'bootstrap')).toBe(true);
    expect(canRun(b, 'job')).toBe(false);
    expect(canRun(b, 'routine-allow')).toBe(false);
    expect(canRun(b, 'summary')).toBe(false);
    expect(canRun(fakeBrain('claude', { caps: { approvals: 'shell-only' } }), 'job')).toBe(true);
  });

  it('toolFreeRuns false → skipped for summary with "agy skipped: no tool-free mode"', async () => {
    const agy = fakeBrain('agy', { caps: { toolFreeRuns: false } });
    const oc = fakeBrain('opencode');
    const { router, record } = setup([oc, agy], [agyChoice, ocChoice]);
    expect(await router.summarise('days', 450, { timeoutMs: 1000 })).toBe('opencode summary');
    expect(agy.summarise).not.toHaveBeenCalled();
    expect(titles(record)).toEqual(['agy skipped: no tool-free mode for roll-ups']);
    await router.summarise('days', 450);
    expect(titles(record)).toHaveLength(1); // noted once
  });

  it('summarise: unavailable → next brain; other errors are thrown', async () => {
    const claude = fakeBrain('claude', { summarise: vi.fn(async () => { throw new BrainUnavailable('limit'); }) });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [claudeChoice, ocChoice]);
    expect(await router.summarise('x', 10)).toBe('opencode summary');
    expect((claude.summarise as any).mock.calls[0][2].model).toEqual({ model: 'haiku', effort: 'low' });
    (oc.summarise as any).mockRejectedValueOnce(new Error('empty answer from opencode'));
    await expect(router.summarise('x', 10)).rejects.toThrow('empty answer from opencode');
  });

  it('summarise: fast fails or provider-unavailable → steps down to deep on same brain', async () => {
    const summariseMock = vi.fn()
      .mockRejectedValueOnce(new Error('provider-unavailable'))
      .mockResolvedValueOnce('deep summary');
    const oc = fakeBrain('opencode', { summarise: summariseMock });
    const ocWithTiers: BrainChoice = {
      agent: 'opencode',
      tiers: {
        fast: { model: 'nemotron-fast' },
        deep: { model: 'deepseek-deep' },
      },
    };
    const { router } = setup([oc], [ocWithTiers], true);
    expect(await router.summarise('x', 10)).toBe('deep summary');
    expect(summariseMock).toHaveBeenCalledTimes(2);
    expect(summariseMock.mock.calls[0][2].model).toEqual({ model: 'nemotron-fast' });
    expect(summariseMock.mock.calls[1][2].model).toEqual({ model: 'deepseek-deep' });
  });

  it('default config summarises on opencode at its own model, with the timeout', async () => {
    const oc = fakeBrain('opencode');
    const { router } = setup([oc], [ocChoice], false);
    await router.summarise('x', 10, { timeoutMs: 90_000 });
    expect((oc.summarise as any).mock.calls[0]).toEqual(['x', 10, expect.objectContaining({ timeoutMs: 90_000, model: { model: '' } })]);
  });
});

describe('runJob', () => {
  const specialist = { id: 'sp_1', name: 'Code reviewer', agent: 'claude', model: 'sonnet', effort: 'high', instructions: 'Review carefully.', profile: 'readonly', folders: ['/w'], connectors: [], skills: [], timeLimitMs: 30 * 60_000 } as const;

  it("caps a specialist run at its time limit", async () => {
    const claude = fakeBrain('claude');
    const { router } = setup([claude], [claudeChoice]);
    await router.runJob('review it', '/w', { specialist });
    expect((claude.runJob as any).mock.calls[0][2]).toMatchObject({ timeoutMs: 30 * 60_000 });
  });

  it('does not stop a specialist that is inside one long tool', async () => {
    vi.useFakeTimers();
    try {
      const claude = fakeBrain('claude', { runJob: vi.fn((_t: string, _c: string, o: any) => new Promise<string>((resolve) => {
        o.onStage?.({ stage: 'using_tool', detail: 'Running: pnpm test' });
        setTimeout(() => resolve('tests done'), SPECIALIST_IDLE_MS * 2);
      })) });
      const { router } = setup([claude], [claudeChoice]);
      const p = router.runJob('review it', '/w', { specialist });
      await vi.advanceTimersByTimeAsync(SPECIALIST_IDLE_MS * 2 + 1000);
      expect(await p).toBe('tests done');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops a specialist run after 10 minutes with no new step, and says so', async () => {
    vi.useFakeTimers();
    try {
      // A brain that never reports a step and only ends when its signal aborts.
      const claude = fakeBrain('claude', { runJob: vi.fn((_t: string, _c: string, o: any) => new Promise<string>((_r, reject) => {
        o.signal.addEventListener('abort', () => { const e = new Error('cancelled'); e.name = 'AbortError'; reject(e); });
      })) });
      const { router } = setup([claude], [claudeChoice]);
      const p = router.runJob('review it', '/w', { specialist });
      const settled = expect(p).rejects.toThrow('stopped: no new step for 10 min');
      await vi.advanceTimersByTimeAsync(SPECIALIST_IDLE_MS + 60_000);
      await settled;
    } finally {
      vi.useRealTimers();
    }
  });

  describe('specialist stall', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('retries a specialist whose model sends nothing, once, inside its time limit', async () => {
      vi.useFakeTimers();
      const silent = (_t: string, _c: string, o: any) => new Promise<string>((_r, reject) => {
        o.onSession?.('ses_silent');
        o.signal.addEventListener('abort', () => { const e = new Error('cancelled'); e.name = 'AbortError'; reject(e); });
      });
      const runJob = vi.fn(silent).mockImplementationOnce(silent).mockImplementationOnce(async () => 'review done');
      const claude = fakeBrain('claude', { runJob });
      const { router } = setup([claude], [claudeChoice]);
      const p = router.runJob('review it', '/w', { specialist });
      await vi.advanceTimersByTimeAsync(ROUTINE_STALL_MS + 30_000);
      expect(await p).toBe('review done');
      expect(runJob).toHaveBeenCalledTimes(2);
      const second = runJob.mock.calls[1]![2] as any;
      expect(second.timeoutMs).toBeLessThan(specialist.timeLimitMs - ROUTINE_STALL_MS);
    });

    it('leaves a specialist alone once its model has started a step', async () => {
      vi.useFakeTimers();
      const thinking = vi.fn((_t: string, _c: string, o: any) => new Promise<string>((resolve) => {
        o.onSession?.('ses_think');
        o.onStage?.({ stage: 'thinking' });
        setTimeout(() => resolve('deep answer'), ROUTINE_STALL_MS * 2);
      }));
      const claude = fakeBrain('claude', { runJob: thinking });
      const { router } = setup([claude], [claudeChoice]);
      const p = router.runJob('review it', '/w', { specialist });
      await vi.advanceTimersByTimeAsync(ROUTINE_STALL_MS * 2 + 1000);
      expect(await p).toBe('deep answer');
      expect(thinking).toHaveBeenCalledTimes(1);
    });

    it('titles the run by the task, not the brief the prompt starts with', async () => {
      const claude = fakeBrain('claude');
      const { router } = setup([claude], [claudeChoice]);
      await router.runJob('## Project context (from memory)\n\nReview the diff', '/w', { specialist, title: 'Review the diff' });
      expect(router.tasks.list()[0]?.title).toBe('Review the diff');
    });
  });

  describe('routine stall', () => {
    const routine = { routineRunId: 'run_1', timeoutMs: 10 * 60_000 };
    // A session that starts, then sends nothing until its signal aborts.
    const silent = (_t: string, _c: string, o: any) => new Promise<string>((_r, reject) => {
      o.onSession?.('ses_silent');
      o.onStage?.({ stage: 'thinking' });
      o.signal.addEventListener('abort', () => { const e = new Error('cancelled'); e.name = 'AbortError'; reject(e); });
    });

    afterEach(() => { vi.useRealTimers(); });

    it('retries once on the same model with the time left when the model sends nothing', async () => {
      vi.useFakeTimers();
      const runJob = vi.fn(silent).mockImplementationOnce(silent).mockImplementationOnce(async () => 'brief');
      const oc = fakeBrain('opencode', { runJob });
      const { router } = setup([oc], [ocChoice]);
      const p = router.runJob('morning brief', '/w', routine);
      await vi.advanceTimersByTimeAsync(ROUTINE_STALL_MS + 30_000);
      expect(await p).toBe('brief');
      expect(runJob).toHaveBeenCalledTimes(2);
      const [first, second] = runJob.mock.calls.map((c) => c[2] as any);
      expect(second.model).toEqual(first.model);
      expect(second.timeoutMs).toBeLessThan(10 * 60_000 - ROUTINE_STALL_MS);
      expect(second.timeoutMs).toBeGreaterThan(ROUTINE_RETRY_MIN_MS);
    });

    it('fails with a plain reason when the retry is silent too', async () => {
      vi.useFakeTimers();
      const oc = fakeBrain('opencode', { runJob: vi.fn(silent) });
      const { router } = setup([oc], [ocChoice]);
      const p = router.runJob('morning brief', '/w', routine);
      const settled = expect(p).rejects.toThrow('stopped: the model sent nothing in 3 min');
      await vi.advanceTimersByTimeAsync(2 * (ROUTINE_STALL_MS + 30_000));
      await settled;
      expect(oc.runJob).toHaveBeenCalledTimes(2);
    });

    it('does not retry when too little of the cap is left', async () => {
      vi.useFakeTimers();
      const oc = fakeBrain('opencode', { runJob: vi.fn(silent) });
      const { router } = setup([oc], [ocChoice]);
      const p = router.runJob('morning brief', '/w', { routineRunId: 'run_1', timeoutMs: ROUTINE_STALL_MS + 60_000 });
      const settled = expect(p).rejects.toThrow('stopped: the model sent nothing in 3 min');
      await vi.advanceTimersByTimeAsync(ROUTINE_STALL_MS + 30_000);
      await settled;
      expect(oc.runJob).toHaveBeenCalledTimes(1);
    });

    it('leaves a run alone once the model has called a tool, and never watches a plain job', async () => {
      vi.useFakeTimers();
      const busy = vi.fn((_t: string, _c: string, o: any) => new Promise<string>((resolve) => {
        o.onSession?.('ses_busy');
        o.onStage?.({ stage: 'using_tool', detail: 'Using get_events' });
        setTimeout(() => resolve('done'), ROUTINE_STALL_MS * 2);
      }));
      const oc = fakeBrain('opencode', { runJob: busy });
      const { router } = setup([oc], [ocChoice]);
      const p = router.runJob('morning brief', '/w', routine);
      await vi.advanceTimersByTimeAsync(ROUTINE_STALL_MS * 2 + 1000);
      expect(await p).toBe('done');

      const quiet = vi.fn((_t: string, _c: string, o: any) => new Promise<string>((resolve) => {
        o.onSession?.('ses_job');
        setTimeout(() => resolve('job done'), ROUTINE_STALL_MS * 2);
      }));
      const oc2 = fakeBrain('opencode', { runJob: quiet });
      const { router: r2 } = setup([oc2], [ocChoice]);
      const j = r2.runJob('a plain job', '/w', { timeoutMs: 10 * 60_000 });
      await vi.advanceTimersByTimeAsync(ROUTINE_STALL_MS * 2 + 1000);
      expect(await j).toBe('job done');
      expect(busy).toHaveBeenCalledTimes(1);
      expect(quiet).toHaveBeenCalledTimes(1);
    });
  });

  it('specialist run on a failed brain fails before start', async () => {
    const claude = fakeBrain('claude', { state: 'failed' });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [ocChoice, claudeChoice]);
    await expect(router.runJob('review it', '/w', { specialist })).rejects.toThrow(/Code reviewer runs on Claude/);
    expect(router.tasks.list()).toHaveLength(0);
    expect(oc.runJob).not.toHaveBeenCalled();
  });

  it('specialist run refuses an unsafe permission level before start', async () => {
    const claude = fakeBrain('claude', { caps: { enforcedReadonly: false } });
    const { router } = setup([claude], [claudeChoice]);
    await expect(router.runJob('review it', '/w', { specialist })).rejects.toThrow(/read-only/i);
    expect(router.tasks.list()).toHaveLength(0);
    expect(claude.runJob).not.toHaveBeenCalled();
  });

  it('a specialist model error does not step down or fall back', async () => {
    const claude = fakeBrain('claude', { runJob: vi.fn(async () => { throw new BrainUnavailable('missing model', true); }) });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [ocChoice, claudeChoice]);
    await expect(router.runJob('review it', '/w', { specialist })).rejects.toThrow('missing model');
    expect(claude.runJob).toHaveBeenCalledTimes(1);
    expect(oc.runJob).not.toHaveBeenCalled();
  });

  it('specialist run pins brain, model and effort and skips tiers', async () => {
    const claude = fakeBrain('claude');
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [ocChoice, claudeChoice]);
    await router.runJob('review it', '/w', { specialist });
    expect((claude.runJob as any).mock.calls[0][2]).toMatchObject({ model: { model: 'sonnet', effort: 'high' }, specialist });
    expect(oc.runJob).not.toHaveBeenCalled();
  });

  it('specialist run prepends the role block to the prompt', async () => {
    const claude = fakeBrain('claude');
    const { router } = setup([claude], [claudeChoice]);
    await router.runJob('review it', '/w', { specialist: { ...specialist, instructions: 'Review carefully.' } });
    expect((claude.runJob as any).mock.calls[0][0]).toContain('## Your role: Code reviewer\nReview carefully.\n\nreview it');
  });

  it('calls the brain synchronously, with no fallback after start', async () => {
    const claude = fakeBrain('claude', { runJob: vi.fn((_t: string, _c: string, o: any) => { o.onSession('claude_1'); return Promise.reject(new BrainUnavailable('limit')); }) });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [claudeChoice, ocChoice]);
    const p = router.runJob('fix it', '/w', { jobId: 'j1' });
    expect(claude.runJob).toHaveBeenCalledTimes(1);
    await expect(p).rejects.toThrow('limit');
    expect(oc.runJob).not.toHaveBeenCalled();
  });

  it('skips a brain whose status failed, and one without approvals', () => {
    const claude = fakeBrain('claude', { state: 'failed' });
    const agy = fakeBrain('agy', { caps: { approvals: 'none' } });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude, agy], [claudeChoice, agyChoice, ocChoice]);
    void router.runJob('fix it', '/w');
    expect(oc.runJob).toHaveBeenCalledTimes(1);
    expect(claude.runJob).not.toHaveBeenCalled();
    expect(agy.runJob).not.toHaveBeenCalled();
  });

  it('a routine in allow mode skips a brain without approvals; a readonly one may use it', () => {
    const agy = fakeBrain('agy', { caps: { approvals: 'none' } });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, agy], [agyChoice, ocChoice]);
    void router.runJob('check mail', '/w', { routineRunId: 'r1', profile: 'routine-allow' });
    expect(agy.runJob).not.toHaveBeenCalled();
    void router.runJob('check mail', '/w', { routineRunId: 'r2', profile: 'readonly' });
    expect(agy.runJob).toHaveBeenCalledTimes(1);
  });

  it('no capable brain → opencode (today\'s path, and today\'s failure when it is down)', async () => {
    const agy = fakeBrain('agy', { caps: { approvals: 'none' } });
    const oc = fakeBrain('opencode', { state: 'failed', runJob: vi.fn(async () => { throw new Error('the opencode server is not available'); }) });
    const { router } = setup([oc, agy], [agyChoice]);
    await expect(router.runJob('fix it', '/w')).rejects.toThrow('the opencode server is not available');
  });

  it('a heavy coding job in a project folder runs on max; max out before start → deep on the same brain', async () => {
    const claude = fakeBrain('claude', {
      runJob: vi.fn(async (_t: string, _c: string, o: any) => {
        if (o.model.model === 'opus') throw new BrainUnavailable('no opus', true);
        o.onSession('claude_2');
        return 'built';
      }),
    });
    const { router } = setup([claude], [claudeChoice], true, ['/proj']);
    const routes: unknown[] = [];
    expect(await router.runJob('refactor the parser module', '/proj/app', { onRoute: (r) => routes.push(r) })).toBe('built');
    expect((claude.runJob as any).mock.calls.map((c: any[]) => c[2].model.model)).toEqual(['opus', 'sonnet']);
    expect(routes).toEqual([{ agent: 'claude', label: 'claude/opus (max, effort high)' }, { agent: 'claude', label: 'claude/sonnet (deep)' }]);
  });

  it('default config: opencode gets today\'s options plus its own model, and no tier label', () => {
    const oc = fakeBrain('opencode');
    const { router } = setup([oc], [ocChoice], false);
    const route = vi.fn();
    void router.runJob('P', '/w', { agent: 'plan', profile: 'readonly', kind: 'bootstrap', timeoutMs: 5, onRoute: route });
    const opts = (oc.runJob as any).mock.calls[0][2];
    expect(opts).toMatchObject({ agent: 'plan', profile: 'readonly', kind: 'bootstrap', timeoutMs: 5, model: { model: '' } });
    expect(opts).not.toHaveProperty('depth');
    expect(route).toHaveBeenCalledWith({ agent: 'opencode', label: null });
  });

  it("a routine pinned to a brain and model runs there, not on the primary, keeping the opencode agent separate", () => {
    const claude = fakeBrain('claude');
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [ocChoice, claudeChoice]);
    const route = vi.fn();
    void router.runJob('morning brief', '/w', { routineRunId: 'r1', profile: 'readonly', agent: 'plan', pinBrain: 'claude', pinModel: 'opus', onRoute: route });
    expect(oc.runJob).not.toHaveBeenCalled();
    const opts = (claude.runJob as any).mock.calls[0][2];
    expect(opts).toMatchObject({ agent: 'plan', profile: 'readonly', routineRunId: 'r1', model: { model: 'opus' } });
    expect(opts).not.toHaveProperty('pinBrain');
    expect(opts).not.toHaveProperty('pinModel');
    expect(route).toHaveBeenCalledWith(expect.objectContaining({ agent: 'claude' }));
  });

  it("a routine pinned to a brain with no model uses that brain's own model, even when it is not in ai.brain", () => {
    const claude = fakeBrain('claude');
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [ocChoice]);
    void router.runJob('morning brief', '/w', { routineRunId: 'r1', profile: 'readonly', pinBrain: 'claude' });
    expect(oc.runJob).not.toHaveBeenCalled();
    expect((claude.runJob as any).mock.calls[0][2].model.model).toBe('sonnet');
  });

  it('a pinned routine never falls back: a failed or unsafe pinned brain refuses before start', async () => {
    const claude = fakeBrain('claude', { state: 'failed' });
    const agy = fakeBrain('agy', { caps: { enforcedReadonly: false, auditedEdits: false } });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude, agy], [ocChoice]);
    await expect(router.runJob('brief', '/w', { routineRunId: 'r1', profile: 'readonly', pinBrain: 'claude', pinModel: 'opus' })).rejects.toThrow(/claude/i);
    await expect(router.runJob('brief', '/w', { routineRunId: 'r2', profile: 'routine-allow', pinBrain: 'agy' })).rejects.toThrow(/Antigravity/);
    await expect(router.runJob('brief', '/w', { routineRunId: 'r3', profile: 'readonly', pinBrain: 'agy' })).rejects.toThrow(/Antigravity/);
    expect(oc.runJob).not.toHaveBeenCalled();
  });

  it('a resumed job runs on the brain that owns its session', () => {
    const claude = fakeBrain('claude');
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [ocChoice, claudeChoice]);
    void router.runJob('continue', '/w', { resumeSessionId: 'claude_5' });
    expect(claude.runJob).toHaveBeenCalledTimes(1);
    void router.runJob('continue', '/w', { resumeSessionId: 'ses_old' });
    expect(oc.runJob).toHaveBeenCalledTimes(1);
  });
});

describe('prefetchModels', () => {
  it('checks and lists every CLI brain in the background, never opencode, and skips a failed one', async () => {
    const agy = fakeBrain('agy', { state: 'idle' as never });
    const claude = fakeBrain('claude', { state: 'failed' });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude, agy], [ocChoice]);
    await router.prefetchModels();
    expect(agy.warm).toHaveBeenCalledTimes(1);
    expect(agy.listModels).toHaveBeenCalledTimes(1);
    expect(claude.listModels).not.toHaveBeenCalled();
    expect(oc.warm).not.toHaveBeenCalled();
    expect(oc.listModels).not.toHaveBeenCalled();
  });

  it('a brain whose check or list throws does not stop the others', async () => {
    const agy = fakeBrain('agy', { listModels: vi.fn(async () => { throw new Error('boom'); }) });
    const claude = fakeBrain('claude');
    const { router } = setup([agy, claude], [ocChoice]);
    await expect(router.prefetchModels()).resolves.toBeUndefined();
    expect(claude.listModels).toHaveBeenCalledTimes(1);
  });
});

describe('ids and handlers', () => {
  it('replyPermission routes by ownsPermission; replyForm by ownsForm; sessionInfo by ownsSession', async () => {
    const claude = fakeBrain('claude');
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [ocChoice, claudeChoice]);
    await router.replyPermission('cperm_1', 'once');
    await router.replyPermission('per_1', 'once');
    expect(claude.replyPermission).toHaveBeenCalledWith('cperm_1', 'once');
    expect(oc.replyPermission).toHaveBeenCalledWith('per_1', 'once');
    await router.replyForm('yuri-form-cq_1', {});
    await router.replyForm('yuri-form-que_1', {});
    expect(claude.replyForm).toHaveBeenCalledWith('yuri-form-cq_1', {});
    expect(oc.replyForm).toHaveBeenCalledWith('yuri-form-que_1', {});
    expect(await router.sessionInfo('claude_1')).toEqual({ title: 'claude' });
    expect(await router.sessionInfo('ses_x')).toEqual({ title: 'opencode' });
    expect(await router.sessionKind('claude_1')).toBe('claude');
  });

  it('onPermission/onForm/onSpend from any brain reach one handler', () => {
    const claude = fakeBrain('claude');
    const oc = fakeBrain('opencode');
    const { router, spend } = setup([oc, claude], [ocChoice, claudeChoice]);
    const perm = vi.fn();
    const form = vi.fn();
    const resolved = vi.fn();
    router.onPermission = perm;
    router.onForm = form;
    router.onPermissionResolved = resolved;
    claude.onPermission!({ id: 'cperm_1' } as never);
    oc.onPermission!({ id: 'per_1' } as never);
    claude.onForm!({ id: 'cq_1' } as never);
    oc.onPermissionResolved!('per_1', 'once');
    claude.onSpend!({ source: 'job' } as never);
    expect(perm.mock.calls.map((c) => c[0].id)).toEqual(['cperm_1', 'per_1']);
    expect(form).toHaveBeenCalledTimes(1);
    expect(resolved).toHaveBeenCalledWith('per_1', 'once');
    expect(spend).toHaveBeenCalledTimes(1);
  });

  it('takeUsage sums per owning brain', () => {
    const claude = fakeBrain('claude');
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [ocChoice, claudeChoice]);
    expect(router.takeUsage(['claude_1', 'ses_1', 'claude_2'])).toEqual({ costUsd: 3, tokensIn: 2, tokensOut: 2, tokensCache: 0 });
    expect(claude.takeUsage).toHaveBeenCalledWith(['claude_1', 'claude_2']);
    expect(oc.takeUsage).toHaveBeenCalledWith(['ses_1']);
  });

  it('with only opencode registered, ids never touch ownership checks', () => {
    const oc = fakeBrain('opencode');
    const { router } = setup([oc], [ocChoice], false);
    router.takeUsage(['ses_9']);
    router.reopenUsage('ses_9');
    expect(oc.ownsSession).not.toHaveBeenCalled();
    expect(oc.takeUsage).toHaveBeenCalledWith(['ses_9']);
    expect(oc.reopenUsage).toHaveBeenCalledWith('ses_9');
  });

  it('statuses: primary first; one status listener wired to every brain', () => {
    const claude = fakeBrain('claude', { state: 'failed' });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [claudeChoice, ocChoice]);
    expect(router.status.agent).toBe('claude');
    expect(router.statuses.map((s) => s.agent)).toEqual(['claude', 'opencode']);
    const fn = vi.fn();
    router.setOnStatusChange(fn);
    router.setOnStatusChange(fn);
    expect(oc.setOnStatusChange).toHaveBeenCalledTimes(1);
    (claude.setOnStatusChange as any).mock.calls[0][0]({ state: 'ready' });
    expect(fn).toHaveBeenCalledWith(expect.objectContaining({ agent: 'claude' }));
    // A failed primary is passed over for the work itself (as runJob does).
    expect(router.statusFor('summary').agent).toBe('opencode');
  });
});

describe('BrainTasks', () => {
  it('keeps blocked as a finished, flagged hand-back after the job ends', () => {
    const tasks = new BrainTasks({ onChange: () => {} });
    const id = tasks.begin({ kind: 'job', title: 'j', agent: 'claude', model: 'sonnet', tier: 'deep', jobId: 'job_1' });
    tasks.end(id, 'done');
    tasks.reviewJob('job_1', 'blocked', true);
    expect(tasks.list()[0]).toMatchObject({ stage: 'blocked', flagged: true });
  });
  it('meta sets sessionId and needs; using_tool increments toolUseCount', () => {
    const tasks = new BrainTasks({ onChange: () => {} });
    const id = tasks.begin({ kind: 'job', title: 'j', agent: 'claude', model: 'sonnet', tier: 'deep', specialistId: 'sp_1', jobId: 'job_1' } as any);
    tasks.meta(id, { sessionId: 'claude_1' });
    tasks.stage(id, { stage: 'waiting_approval' });
    tasks.stage(id, { stage: 'using_tool' });
    expect(tasks.list()[0]).toMatchObject({ specialistId: 'sp_1', jobId: 'job_1', sessionId: 'claude_1', toolUseCount: 1 });
    expect(tasks.list()[0].needs).toBeUndefined();
    tasks.stage(id, { stage: 'waiting_answer' });
    expect(tasks.list()[0].needs).toBe('question');
  });
  it('a think → queued → starting → (brain stages) → done, one taskId across a fallback', async () => {
    vi.useFakeTimers();
    const claude = fakeBrain('claude', {
      think: async (r) => { r.onStage?.({ stage: 'thinking' }); throw new BrainUnavailable('limit'); },
    });
    const oc = fakeBrain('opencode', {
      think: async (r) => { r.onStage?.({ stage: 'using_tool', detail: 'Reading a.ts', logLine: 'Reading a.ts' }); return { text: 'ok', sessions: [] }; },
    });
    const { router } = setup([oc, claude], [claudeChoice, ocChoice]);
    const seen: BrainStage[] = [];
    const orig = router.tasks.stage.bind(router.tasks);
    router.tasks.stage = (id, e) => { seen.push(e.stage); orig(id, e); };
    await router.consult('Compare the plans');
    const [t] = router.tasks.list();
    expect(t).toMatchObject({ kind: 'think', title: 'Compare the plans', stage: 'done', agent: 'opencode', tier: 'deep' });
    expect(seen).toEqual(['starting', 'thinking', 'retrying', 'starting', 'using_tool']);
    expect(t.log.map((l) => l.text)).toEqual(['Claude was busy — trying opencode', 'Reading a.ts']);
    expect(router.tasks.list()).toHaveLength(1);
  });

  it('cancelTask aborts a running think without falling back, and ends it cancelled', async () => {
    vi.useFakeTimers();
    const claude = fakeBrain('claude', { think: () => new Promise(() => {}) });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [claudeChoice, ocChoice]);
    const done = router.consult('Compare the plans');
    await vi.advanceTimersByTimeAsync(1);
    const [t] = router.tasks.list();
    expect(router.cancelTask('nope', () => true)).toBe(false);
    expect(router.cancelTask(t.taskId, () => true)).toBe(true);
    await done;
    expect(router.tasks.list()[0].stage).toBe('cancelled');
    expect(oc.calls).toHaveLength(0);
    expect(router.cancelTask(t.taskId, () => true)).toBe(false);
  });

  it('cancelTask on a job goes through the job manager with that job id', async () => {
    let reject!: (e: Error) => void;
    const oc = fakeBrain('opencode', { runJob: vi.fn(() => new Promise<string>((_, r) => { reject = r; })) as never });
    const { router } = setup([oc], [ocChoice], false);
    const job = router.runJob('build it', '/tmp', { jobId: 'job_7' });
    const [t] = router.tasks.list();
    const cancelJob = vi.fn((id: string) => { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return id === 'job_7'; });
    expect(router.cancelTask(t.taskId, cancelJob)).toBe(true);
    await expect(job).rejects.toThrow();
    expect(cancelJob).toHaveBeenCalledWith('job_7');
    expect(router.tasks.list()[0].stage).toBe('cancelled');
  });

  it('caps the log at 50 lines of at most 120 chars', () => {
    const tasks = new BrainTasks({ onChange: () => {} });
    const id = tasks.begin({ kind: 'job', title: 'j', agent: 'opencode', model: 'm', tier: 'deep' });
    for (let i = 0; i < 60; i++) tasks.stage(id, { stage: 'using_tool', logLine: `line ${i} ${'x'.repeat(200)}` });
    const [t] = tasks.list();
    expect(t.log).toHaveLength(50);
    expect(t.log[0].text.startsWith('line 10 ')).toBe(true);
    expect(t.log.every((l) => l.text.length <= 120)).toBe(true);
  });

  it('onChange is throttled to ≤ 4/s and finished tasks drop after 10 min', async () => {
    vi.useFakeTimers();
    const changes: BrainProgress[][] = [];
    const tasks = new BrainTasks({ onChange: (t) => changes.push(t) });
    const id = tasks.begin({ kind: 'think', title: 't', agent: 'opencode', model: '', tier: 'deep' });
    for (let i = 0; i < 100; i++) {
      tasks.stage(id, { stage: 'thinking', logLine: `${i}` });
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(changes.length).toBeLessThanOrEqual(5); // 1 s of updates
    await vi.advanceTimersByTimeAsync(300);
    expect(changes.at(-1)![0].log.at(-1)!.text).toBe('99'); // the last one is never lost
    tasks.end(id, 'done');
    await vi.advanceTimersByTimeAsync(300);
    expect(changes.at(-1)![0].stage).toBe('done');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(tasks.list()).toEqual([]);
    expect(changes.at(-1)).toEqual([]);
  });

  it('router.consult/summarise/runJob create a BrainTasks entry per call and forward every StageEvent', async () => {
    const oc = fakeBrain('opencode', {
      summarise: vi.fn(async (_t: string, _m: number, o: any) => { o.onStage({ stage: 'writing' }); return 's'; }),
      runJob: vi.fn(async (_t: string, _c: string, o: any) => { o.onStage({ stage: 'waiting_approval', detail: 'Waiting for your OK' }); return 'j'; }),
    });
    const { router } = setup([oc], [ocChoice], false);
    const onStage = vi.fn();
    await router.consult('q');
    await router.summarise('x', 10);
    await router.runJob('do it', '/w', { routineRunId: 'r1', onStage });
    const list = router.tasks.list();
    expect(list.map((t) => [t.kind, t.stage])).toEqual([['think', 'done'], ['summary', 'done'], ['routine', 'done']]);
    expect(new Set(list.map((t) => t.taskId)).size).toBe(3);
    expect(onStage).toHaveBeenCalledWith({ stage: 'waiting_approval', detail: 'Waiting for your OK' });
  });

  it('a declined or aborted job ends cancelled; a failed one failed', async () => {
    const oc = fakeBrain('opencode');
    const { router } = setup([oc], [ocChoice], false);
    (oc.runJob as any).mockRejectedValueOnce(Object.assign(new Error('You declined, so I stopped.'), { name: 'JobDeclined' }));
    await router.runJob('a', '/w').catch(() => {});
    (oc.runJob as any).mockRejectedValueOnce(new Error('boom'));
    await router.runJob('b', '/w').catch(() => {});
    expect(router.tasks.list().map((t) => t.stage)).toEqual(['cancelled', 'failed']);
  });
});

describe('opencodeChain (R1)', () => {
  const thinker = [{ providerID: 'p', modelID: 'm' }, { providerID: 'p', modelID: 'm2' }];
  it('is ai.thinker without an opencode deep pin, or with the same one', () => {
    expect(opencodeChain(undefined, thinker)).toEqual([thinker[0], [thinker[1]]]);
    expect(opencodeChain({ agent: 'opencode', tiers: { deep: { model: 'p/m' } } }, thinker)).toEqual([thinker[0], [thinker[1]]]);
    expect(opencodeChain({ agent: 'opencode', tiers: {} }, [])).toEqual([undefined, []]);
  });
  it('a different deep model leads, keeping same-provider fallbacks', () => {
    expect(opencodeChain({ agent: 'opencode', tiers: { deep: { model: 'q/big#high' } } }, thinker)).toEqual([{ providerID: 'q', modelID: 'big' }, []]);
    expect(opencodeChain({ agent: 'opencode', tiers: { deep: { model: 'p/x' } } }, thinker)).toEqual([{ providerID: 'p', modelID: 'x' }, [thinker[1]]]);
  });
});

describe('fix round 1', () => {
  const TIMEOUT_SENTENCE = 'That one is taking me longer than expected to think through. Want me to try a smaller version, or should I keep going?';
  /** A brain that hangs until its attempt cap, then times out (as a brain honouring capMs does). */
  const hanging = (id: BrainId) => fakeBrain(id, {
    think: (r) => new Promise((_, rej) => setTimeout(() => rej(Object.assign(new BrainTimeout(), { sessions: [`${id}_1`] })), (r as any).capMs ?? 240_000)),
  });

  it('R21: a hanging first brain then a second → bounded by one think-wide deadline', async () => {
    vi.useFakeTimers();
    const claude = hanging('claude');
    const agy = hanging('agy');
    const oc = fakeBrain('opencode');
    const { router, record, spend } = setup([oc, claude, agy], [claudeChoice, agyChoice, ocChoice], false);
    const t0 = Date.now();
    const p = router.consult('Compare the plans');
    await vi.advanceTimersByTimeAsync(400_000);
    expect(await p).toBe(TIMEOUT_SENTENCE);
    // Deadline = t0 + max(90 s, 240 s) + 90 s = 330 s: claude gets its 240 s, agy the 90 s left, opencode nothing.
    expect((claude.calls[0] as any).capMs ?? 240_000).toBe(240_000);
    expect((agy.calls[0] as any).capMs).toBe(90_000);
    expect(agy.calls[0].timeoutMs).toBe(90_000);
    expect(oc.attemptThink).not.toHaveBeenCalled();
    expect(Date.now() - t0).toBeLessThanOrEqual(400_000);
    const failed = record.mock.calls.map((c) => c[0]).filter((e) => e.title === 'think · failed');
    expect(failed).toHaveLength(1);
    expect(failed[0].detail.startsWith('Timed out — Compare the plans')).toBe(true);
    expect(spend).toHaveBeenCalledTimes(1);
    expect(spend.mock.calls[0][0].usage.costUsd).toBe(2);
  });

  it('R21: a walk that runs out of time stops with the timeout sentence before another attempt', async () => {
    vi.useFakeTimers();
    const claude = fakeBrain('claude', {
      think: () => new Promise((_, rej) => setTimeout(() => rej(new BrainUnavailable('limit')), 320_000)),
    });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [claudeChoice, ocChoice], false);
    const p = router.consult('Compare the plans');
    await vi.advanceTimersByTimeAsync(330_000);
    expect(await p).toBe(TIMEOUT_SENTENCE);
    expect(oc.attemptThink).not.toHaveBeenCalled(); // 10 s left < 15 s
  });

  it('R21: today\'s single opencode think passes no cap (its own stays)', async () => {
    const oc = fakeBrain('opencode');
    const { router } = setup([oc], [ocChoice], false);
    await router.consult('q');
    expect(oc.calls[0]).not.toHaveProperty('capMs');
    expect(oc.calls[0].timeoutMs).toBe(90_000);
  });

  it('roll-up: opencode unreachable → the next brain summarises; the message is unchanged', async () => {
    const b = new OpencodeBrain({ ensureServer: async () => { throw new Error('did not become healthy'); }, makeClient: (() => fakeClient()) as never, home: null });
    const claude = fakeBrain('claude');
    const { router } = setup([], [ocChoice, claudeChoice]);
    router.register(opencodeAsBrain(b));
    router.register(claude);
    try {
      expect(await router.summarise('days', 450)).toBe('claude summary');
      const err = await b.summarise('days', 450).catch((e) => e);
      expect(err).toBeInstanceOf(BrainUnavailable);
      expect(err.message).toMatch(/opencode|healthy/);
    } finally {
      await b.shutdown();
    }
  });

  it('R22: default routing ignores voice depth and effort', async () => {
    const oc = fakeBrain('opencode');
    const { router } = setup([oc], [{ agent: 'opencode', tiers: { deep: { model: 'p/m' } } }], false);
    await router.consult('q');
    await router.consult('q', '', { depth: 'max', effort: 'high' });
    expect(oc.calls[1].model).toEqual(oc.calls[0].model);
    expect(oc.calls[1].model).toEqual({ model: 'p/m' });
    void router.runJob('refactor everything', '/w', {});
    void router.runJob('refactor everything', '/w', { depth: 'max', effort: 'high' });
    const jobs = (oc.runJob as any).mock.calls.map((c: any[]) => c[2].model);
    expect(jobs).toEqual([{ model: 'p/m' }, { model: 'p/m' }]);
  });

  it('R23: the agy effort note is recorded once per agent, model and effort', async () => {
    const agy = fakeBrain('agy');
    const { router, record } = setup([agy], [agyChoice]);
    await router.consult('Compare the plans', '', { effort: 'max' });
    await router.consult('Compare the plans', '', { effort: 'max' });
    await router.consult('Compare the plans', '', { effort: 'high' });
    expect(titles(record)).toEqual([
      "effort max isn't available for agy/gemini-3.8-flash-high",
      "effort high isn't available for agy/gemini-3.8-flash-high",
    ]);
  });
});

// ─── R14: router.consult == OpencodeBrain.consult with only opencode configured ────────────────

const fx = (n: string) => JSON.parse(readFileSync(new URL(`./__fixtures__/v2/${n}.json`, import.meta.url), 'utf8')).value;
const ev = (type: string, sessionID: string, data: Record<string, unknown> = {}) => ({ type, created: Date.now(), data: { sessionID, ...data } });
function succeeded(sessionID: string) {
  const e = structuredClone(fx('session-execution-succeeded'));
  e.data.sessionID = sessionID;
  return e;
}

function fakeClient() {
  let n = 0;
  let roots = 0;
  const never = { async *[Symbol.asyncIterator]() { await new Promise(() => {}); } };
  return {
    event: { subscribe: vi.fn(() => never) },
    session: {
      create: vi.fn(async (i: any) => ({ id: i?.metadata?.yuri?.kind === 'root' ? `ses_root${++roots}` : `ses_${++n}`, metadata: i?.metadata })),
      get: vi.fn(async (i: any): Promise<any> => ({ id: i.sessionID })),
      list: vi.fn(async (): Promise<any> => ({ data: [] })),
      update: vi.fn(async () => undefined),
      prompt: vi.fn(async (_i: any): Promise<any> => ({})),
      interrupt: vi.fn(async () => ({})),
      active: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
      diff: vi.fn(async (): Promise<any[]> => []),
      form: { reply: vi.fn(async () => undefined) },
    },
    message: { list: vi.fn(async (_i: any): Promise<any> => fx('message-list')) },
    permission: { reply: vi.fn(async () => undefined), request: { list: vi.fn(async (): Promise<any> => ({ data: [] })) } },
    form: { list: vi.fn(async (): Promise<any> => ({ data: [] })) },
    model: { list: vi.fn(async (): Promise<any> => ({ data: [{ providerID: 'p', id: 'm' }, { providerID: 'p', id: 'm2' }] })) },
    plugin: { list: vi.fn(async (): Promise<any> => ({ data: [] })) },
    mcp: { list: vi.fn(async (): Promise<any> => ({ data: [] })) },
  };
}
type FakeClient = ReturnType<typeof fakeClient>;

type Scenario = { name: string; up?: boolean; run?: (b: OpencodeBrain, sid: string, call: number) => void };
const SCENARIOS: Scenario[] = [
  { name: 'answers', run: (b, sid) => b.dispatchEvent(succeeded(sid)) },
  {
    name: 'answers after a model fallback',
    run: (b, sid, call) => b.dispatchEvent(call === 1 ? ev('session.execution.failed', sid, { error: { message: 'rate limited' } }) : succeeded(sid)),
  },
  { name: 'every model returns a provider error', run: (b, sid) => b.dispatchEvent(ev('session.execution.failed', sid, { error: { message: 'rate limited' } })) },
  { name: 'cannot reach the server', up: false },
];

async function runScenario(s: Scenario, via: 'brain' | 'router') {
  const client: FakeClient = fakeClient();
  const b = new OpencodeBrain({
    ensureServer: s.up === false ? async () => { throw new Error('did not become healthy'); } : async () => ({ url: 'http://127.0.0.1:4196', password: 'pw' }),
    makeClient: (() => client) as never,
    home: null,
  });
  b.configure({ providerID: 'p', modelID: 'm' }, [{ providerID: 'p', modelID: 'm2' }]);
  let call = 0;
  client.session.prompt.mockImplementation(async (i: any) => {
    const n = ++call;
    setTimeout(() => s.run?.(b, i.sessionID, n), 0);
    return {};
  });
  const spend = vi.fn();
  const record = vi.spyOn(activityLog, 'record').mockImplementation(() => ({}) as never);
  let text: string;
  try {
    if (via === 'brain') {
      b.onSpend = spend;
      text = await b.consult('what is up\nmore', 'ctx');
    } else {
      const router = new BrainRouter({ activity: activityLog, projectDirs: () => [] });
      router.register(opencodeAsBrain(b));
      router.configure({ choices: [{ agent: 'opencode', tiers: { deep: { model: 'p/m' } } }], smartTiers: false });
      router.onSpend = spend;
      text = await router.consult('what is up\nmore', 'ctx');
    }
  } finally {
    record.mockRestore();
    await b.shutdown();
  }
  const entries = record.mock.calls.map((c) => {
    const e = c[0] as any;
    return { kind: e.kind, status: e.status, title: e.title, detail: e.detail, trace: e.debug?.trace };
  });
  const prompts = client.session.prompt.mock.calls.map((c) => (c[0] as any).text);
  const models = client.session.create.mock.calls.map((c) => c[0] as any).filter((i) => i.metadata.yuri.kind === 'think').map((i) => i.model);
  const archived = client.session.update.mock.calls.map((c) => c[0]);
  return { text, entries, spend: spend.mock.calls.map((c) => c[0]), prompts, models, archived };
}

describe('router.consult matches OpencodeBrain.consult (R14)', () => {
  for (const s of SCENARIOS) {
    it(`same answer, Activity entries, spend and sessions when opencode ${s.name}`, async () => {
      const today = await runScenario(s, 'brain');
      const routed = await runScenario(s, 'router');
      expect(routed).toEqual(today);
    });
  }
});

describe('Settings support: agentsInfo and warm', () => {
  it('lists every registered brain with status, capabilities, models and defaults; failed ones get no models', async () => {
    const oc = fakeBrain('opencode', { listModels: vi.fn(async () => [{ model: 'a/b', label: 'B', efforts: [] }]) });
    const claude = fakeBrain('claude', { listModels: vi.fn(async () => [{ model: 'sonnet', label: 'Sonnet', efforts: ['low'] }]) as never });
    const agy = fakeBrain('agy', { state: 'failed' });
    const { router } = setup([oc, claude, agy], [ocChoice]);
    const info = await router.agentsInfo();
    expect(info.map((a) => [a.agent, a.status.state, a.models.length])).toEqual([['opencode', 'ready', 1], ['claude', 'ready', 1], ['agy', 'failed', 0]]);
    expect(info[1].defaults.deep).toEqual({ model: 'sonnet' });
    expect(agy.listModels).not.toHaveBeenCalled();
  });
  it('force re-checks a failed CLI brain (recheck, else warm) before listing', async () => {
    const recheck = vi.fn(async () => {});
    const claude = Object.assign(fakeBrain('claude', { state: 'failed' }), { recheck });
    const agy = fakeBrain('agy', { state: 'failed' });
    const { router } = setup([fakeBrain('opencode'), claude, agy], [ocChoice]);
    await router.agentsInfo({ force: true });
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(agy.warm).toHaveBeenCalledTimes(1);
    await router.agentsInfo();
    expect(recheck).toHaveBeenCalledTimes(1);
  });
  it('warm() covers a newly configured brain', async () => {
    const claude = fakeBrain('claude');
    const { router } = setup([fakeBrain('opencode'), claude], [ocChoice]);
    await router.warm();
    expect(claude.warm).not.toHaveBeenCalled();
    router.configure({ choices: [claudeChoice, ocChoice], smartTiers: true });
    await router.warm();
    expect(claude.warm).toHaveBeenCalledTimes(1);
  });
});

describe('final review fixes', () => {
  const AGY_CAPS: Partial<BrainCapabilities> = { toolFreeRuns: false, approvals: 'shell-only', enforcedReadonly: false, auditedEdits: false };

  it('R39: canRun keeps agy (no enforced read-only, no audited edits) off user-folder work that must not edit unaudited', () => {
    const agy = fakeBrain('agy', { caps: AGY_CAPS });
    expect(canRun(agy, 'think')).toBe(true);
    expect(canRun(agy, 'job')).toBe(true);
    expect(canRun(agy, 'bootstrap')).toBe(false);
    expect(canRun(agy, 'routine')).toBe(false);
    expect(canRun(agy, 'routine-allow')).toBe(false);
    expect(canRun(agy, 'job-readonly')).toBe(false);
    const claude = fakeBrain('claude');
    for (const k of ['bootstrap', 'routine', 'routine-allow', 'job-readonly', 'job'] as const) expect(canRun(claude, k)).toBe(true);
  });

  it('R39: a study, a readonly routine, an allow-mode routine and a readonly/plan job skip agy with a trace note; a default job runs on it', () => {
    const agy = fakeBrain('agy', { caps: AGY_CAPS });
    const oc = fakeBrain('opencode');
    const { router, record } = setup([oc, agy], [agyChoice, ocChoice]);
    void router.runJob('study it', '/w', { agent: 'plan', profile: 'readonly', kind: 'bootstrap' });
    void router.runJob('check mail', '/w', { routineRunId: 'r1', profile: 'readonly' });
    void router.runJob('tidy mail', '/w', { routineRunId: 'r2', profile: 'routine-allow' });
    void router.runJob('look around', '/w', { agent: 'plan' });
    void router.runJob('look around', '/w', { profile: 'readonly' });
    expect(agy.runJob).not.toHaveBeenCalled();
    expect(oc.runJob).toHaveBeenCalledTimes(5);
    expect(titles(record)).toEqual([
      "agy skipped: can't keep a read-only run from editing your files",
      "agy skipped: can't keep a read-only run from editing your files",
      "agy skipped: its edits can't be recorded for your review",
      "agy skipped: can't keep a read-only run from editing your files",
    ]);
    void router.runJob('fix it', '/w', { jobId: 'j1' });
    expect(agy.runJob).toHaveBeenCalledTimes(1);
  });

  it('statusFor skips a failed brain, as runJob does', () => {
    const claude = fakeBrain('claude', { state: 'failed' });
    const oc = fakeBrain('opencode');
    const { router } = setup([oc, claude], [claudeChoice, ocChoice]);
    expect(router.statusFor('summary')).toMatchObject({ agent: 'opencode', state: 'ready' });
    expect(router.statusFor('bootstrap')).toMatchObject({ agent: 'opencode', state: 'ready' });
    expect(router.status.agent).toBe('claude'); // the primary's own status is unchanged
  });

  it('a cancelled think books the in-flight attempt\'s spend, exactly once', async () => {
    vi.useFakeTimers();
    const claude = fakeBrain('claude', {
      think: (req) => new Promise((_, reject) => {
        req.signal!.addEventListener('abort', () => setTimeout(() => reject(Object.assign(new Error('interrupted'), { sessions: ['claude_7'] })), 10));
      }),
    });
    const oc = fakeBrain('opencode');
    const { router, spend } = setup([oc, claude], [claudeChoice, ocChoice]);
    const done = router.consult('Compare the plans');
    await vi.advanceTimersByTimeAsync(1);
    const [t] = router.tasks.list();
    expect(router.cancelTask(t.taskId, () => true)).toBe(true);
    expect(await done).toBe('Okay, I stopped thinking about that.');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(spend).toHaveBeenCalledTimes(1);
    expect(spend.mock.calls[0][0]).toMatchObject({ source: 'think', agent: 'claude', refId: 'claude_7', usage: u(1) });
    expect(claude.takeUsage).toHaveBeenCalledWith(['claude_7']);
  });

  it('a cancelled think whose attempt never settles still books what earlier attempts spent', async () => {
    vi.useFakeTimers();
    let n = 0;
    const claude = fakeBrain('claude', {
      think: () => (++n === 1 ? Promise.reject(Object.assign(new BrainTimeout(), { sessions: ['claude_1'] })) : new Promise(() => {})),
    });
    const { router, spend } = setup([claude], [claudeChoice]);
    const done = router.consult('hi'); // fast → deep on the same brain
    await vi.advanceTimersByTimeAsync(1);
    router.cancelTask(router.tasks.list()[0].taskId, () => true);
    await done;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(spend).toHaveBeenCalledTimes(1);
    expect(spend.mock.calls[0][0]).toMatchObject({ refId: 'claude_1', usage: u(1) });
  });
});
