// apps/daemon/src/agents/routine-tools.test.ts
//
// The routine voice tools, reached the way the daemon reaches them: through ToolAgentImpl.handleToolCall,
// backed by a real RoutineService over an in-memory store (so its validation errors are the real ones).
import { describe, it, expect, vi, beforeEach } from 'vitest';

const addMemory = vi.fn((key: string, content: string, type: string) => ({ id: 'm1', key, content, type }));
vi.mock('../brain/recall', () => ({ embedText: async () => null, gatherContext: async () => '' }));
vi.mock('@yuri/memory-engine', async (orig) => {
  const real: any = await orig();
  return { ...real, persistentMemory: { addMemory: (...a: [string, string, string]) => addMemory(...a) } };
});

const { openDb, RoutineStore } = await import('@yuri/memory-engine');
const { RoutineService } = await import('../routines/service');
const { RoutineGrants } = await import('../routines/grants');
const { ToolAgentImpl } = await import('./tool-agent');
const { approvalNeeded } = await import('../approvals');

/** Monday 19 Oct 2026, 10:00 UTC. */
const NOW = Date.UTC(2026, 9, 19, 10, 0);

function setup() {
  const svc = new RoutineService({
    store: new RoutineStore(openDb(':memory:')),
    startJob: vi.fn(() => ({ jobId: 'job1', done: new Promise<string>(() => {}) })),
    cancelJob: vi.fn(),
    activityLog: { record: vi.fn() },
    grants: new RoutineGrants(() => NOW),
    now: () => NOW,
    tz: () => 'UTC',
  });
  const agent = new ToolAgentImpl();
  agent.setRoutineService(svc);
  return { svc, agent };
}

const briefing = {
  name: 'Morning briefing', instruction: 'Check all mail from the last 2 days',
  schedule: { type: 'daily', time: '09:00' }, delivery: 'next_greeting',
};

describe('routine tools', () => {
  beforeEach(() => addMemory.mockClear());

  it('are registered as Safe automation tools', () => {
    const { agent } = setup();
    for (const name of ['create_routine', 'list_routines', 'update_routine', 'pause_routine', 'resume_routine', 'delete_routine', 'run_routine_now']) {
      const tool = agent.getRegistry().get(name);
      expect(tool, name).toBeDefined();
      expect(tool!.category).toBe('automation');
      expect(tool!.permissionTier).toBe('safe');
    }
  });

  it('declare the schedule object with its fields, so Gemini does not send an empty {}', () => {
    const { agent } = setup();
    const decls = agent.getToolDeclarations() as Array<{ name: string; parameters: { properties: Record<string, any> } }>;
    for (const name of ['create_routine', 'update_routine']) {
      const schedule = decls.find((d) => d.name === name)!.parameters.properties.schedule;
      expect(schedule.type, name).toBe('object');
      expect(schedule.properties.type).toMatchObject({ type: 'string', enum: ['once', 'daily', 'weekly', 'every'] });
      expect(schedule.properties.at.type).toBe('string');
      expect(schedule.properties.at.description).toContain('YYYY-MM-DDTHH:MM');
      expect(schedule.properties.time.type).toBe('string');
      expect(schedule.properties.days).toMatchObject({
        type: 'array', items: { type: 'string', enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] },
      });
      expect(schedule.properties.day).toMatchObject({ type: 'string', enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] });
      expect(schedule.properties.minutes.type).toBe('number');
      expect(schedule.required).toEqual(['type']);
    }
  });

  it('create_routine succeeds with next run in words', async () => {
    const { agent } = setup();
    const r = await agent.handleToolCall('create_routine', briefing);
    expect(r.success).toBe(true);
    const out = r.result as { id: string; nextRun: string; _instruction: string };
    expect(out.id).toMatch(/^rt_/);
    expect(out.nextRun).toBe('tomorrow, Tuesday 20 Oct at 09:00');
    expect(out._instruction).toContain('Next run:');
    expect(out._instruction).toContain('tomorrow, Tuesday 20 Oct at 09:00');
    expect(out._instruction).toContain('at your first hello');
    expect(out._instruction).not.toContain('without asking');
  });

  it('create_routine in allow mode tells her to say it acts on its own', async () => {
    const { agent } = setup();
    const r = await agent.handleToolCall('create_routine', { ...briefing, allowChanges: true });
    expect((r.result as { _instruction: string })._instruction).toContain('without asking');
  });

  describe('allow mode by voice needs a yes on screen', () => {
    /** The daemon's gate, reduced: approvalNeeded decides, `answer` plays the user at the toast. */
    function gated(answer: 'once' | 'reject') {
      const t = setup();
      const asked: string[] = [];
      t.agent.setApprovalGate(async (name, args) => {
        const need = approvalNeeded(name, args, { projectDirs: [], routine: (id) => t.svc.resolve(id) });
        if (!need) return null;
        asked.push(need.target);
        return answer === 'reject' ? `The user did not approve this on screen (${need.action}: ${need.target}).` : null;
      });
      return { ...t, asked };
    }

    it('rejected: create_routine fails and nothing is saved', async () => {
      const t = gated('reject');
      const r = await t.agent.handleToolCall('create_routine', { ...briefing, allowChanges: true });
      expect(r.success).toBe(false);
      expect(r.error).toContain('did not approve');
      expect(t.asked).toEqual(['Let routine "Morning briefing" make changes on its own: Check all mail from the last 2 days']);
      expect(t.svc.views()).toEqual([]);
    });

    it('approved: create_routine saves it in allow mode', async () => {
      const t = gated('once');
      const r = await t.agent.handleToolCall('create_routine', { ...briefing, allowChanges: true });
      expect(r.success).toBe(true);
      expect(t.svc.views()[0].allowChanges).toBe(true);
    });

    it('a read-only create is not asked', async () => {
      const t = gated('reject');
      expect((await t.agent.handleToolCall('create_routine', briefing)).success).toBe(true);
      expect(t.asked).toEqual([]);
    });

    it('rejected: update_routine turning it on leaves the routine read-only', async () => {
      const t = gated('reject');
      await t.agent.handleToolCall('create_routine', briefing);
      const r = await t.agent.handleToolCall('update_routine', { id: 'Morning briefing', allowChanges: true });
      expect(r.success).toBe(false);
      expect(t.asked).toHaveLength(1);
      expect(t.svc.views()[0].allowChanges).toBe(false);
    });
  });

  it('create_routine with every 10 fails with the service error', async () => {
    const { agent } = setup();
    const r = await agent.handleToolCall('create_routine', { ...briefing, schedule: { type: 'every', minutes: 10 } });
    expect(r.success).toBe(false);
    expect(r.error).toContain('15 minutes');
  });

  it('create_routine accepts a schedule passed as a JSON string', async () => {
    const { agent } = setup();
    const r = await agent.handleToolCall('create_routine', { ...briefing, schedule: '{"type":"daily","time":"09:00"}' });
    expect(r.success).toBe(true);
  });

  it('create_routine drops empty fields Gemini fills in for other schedule types', async () => {
    const { agent, svc } = setup();
    const r = await agent.handleToolCall('create_routine', {
      ...briefing, schedule: { type: 'daily', time: '09:00', days: [], at: '', day: '', minutes: null },
    });
    expect(r.success).toBe(true);
    expect(svc.views()[0].schedule).toEqual({ type: 'daily', time: '09:00' });
  });

  it('update_routine treats null, "" and {} as not given (Gemini fills empty fields)', async () => {
    const { agent, svc } = setup();
    await agent.handleToolCall('create_routine', briefing);
    svc.update('Morning briefing', { allowChanges: true });
    const r = await agent.handleToolCall('update_routine', {
      id: 'Morning briefing', name: '', instruction: null, schedule: {}, delivery: '', allowChanges: null,
    });
    expect(r.success).toBe(true);
    const v = svc.views()[0];
    expect(v).toMatchObject({ name: 'Morning briefing', instruction: briefing.instruction, delivery: 'next_greeting', allowChanges: true });
    expect(v.schedule).toEqual({ type: 'daily', time: '09:00' });
    // A JSON-text empty schedule is empty too.
    expect((await agent.handleToolCall('update_routine', { id: 'Morning briefing', schedule: '{}' })).success).toBe(true);
    expect(svc.views()[0].schedule).toEqual({ type: 'daily', time: '09:00' });
  });

  it('tools fail honestly with no service', async () => {
    const agent = new ToolAgentImpl();
    for (const [name, args] of [
      ['create_routine', briefing], ['list_routines', {}], ['update_routine', { id: 'x', name: 'y' }],
      ['pause_routine', { id: 'x' }], ['resume_routine', { id: 'x' }], ['delete_routine', { id: 'x' }], ['run_routine_now', { id: 'x' }],
    ] as const) {
      const r = await agent.handleToolCall(name, args as Record<string, unknown>);
      expect(r.success, name).toBe(false);
      expect(r.error, name).toBe('Routines are not available right now.');
    }
    // And after being set and then cleared.
    const { agent: a2 } = setup();
    a2.setRoutineService(null);
    expect((await a2.handleToolCall('list_routines', {})).error).toBe('Routines are not available right now.');
  });

  it('list_routines gives one line per routine, and detail for one', async () => {
    const { agent } = setup();
    expect((await agent.handleToolCall('list_routines', {})).result).toBe('No routines yet.');
    const created = (await agent.handleToolCall('create_routine', briefing)).result as { id: string };
    const all = await agent.handleToolCall('list_routines', {});
    expect(all.success).toBe(true);
    expect(all.result).toBe(`${created.id} · Morning briefing · Every day at 09:00 · next: tomorrow, Tuesday 20 Oct at 09:00 · last: never`);
    const one = await agent.handleToolCall('list_routines', { id: 'Morning briefing' });
    expect(String(one.result)).toContain('Check all mail from the last 2 days');
    expect(String(one.result)).toContain('No run yet.');
    const missing = await agent.handleToolCall('list_routines', { id: 'nope' });
    expect(missing.success).toBe(false);
    expect(missing.error).toBe('No routine called "nope".');
  });

  it('update / pause / resume / delete pass through the service, by id or exact name', async () => {
    const { agent, svc } = setup();
    await agent.handleToolCall('create_routine', briefing);
    const up = await agent.handleToolCall('update_routine', { id: 'Morning briefing', schedule: { type: 'daily', time: '08:30' } });
    expect(up.success).toBe(true);
    expect(String(up.result)).toContain('tomorrow, Tuesday 20 Oct at 08:30');
    const bad = await agent.handleToolCall('update_routine', { id: 'Morning briefing', delivery: 'loud' });
    expect(bad.success).toBe(false);
    expect(bad.error).toBe("Delivery must be 'next_greeting', 'now' or 'quiet'.");

    expect((await agent.handleToolCall('pause_routine', { id: 'Morning briefing' })).success).toBe(true);
    expect(svc.views()[0].enabled).toBe(false);
    const resumed = await agent.handleToolCall('resume_routine', { id: 'Morning briefing' });
    expect(resumed.success).toBe(true);
    expect(String(resumed.result)).toContain('08:30');
    expect((await agent.handleToolCall('delete_routine', { id: 'Morning briefing' })).success).toBe(true);
    expect(svc.views()).toHaveLength(0);
    const gone = await agent.handleToolCall('run_routine_now', { id: 'Morning briefing' });
    expect(gone.success).toBe(false);
    expect(gone.error).toBe('No routine called "Morning briefing".');
  });

  it('run_routine_now starts a run', async () => {
    const { agent, svc } = setup();
    svc.start();
    await agent.handleToolCall('create_routine', briefing);
    const r = await agent.handleToolCall('run_routine_now', { id: 'Morning briefing' });
    expect(r.success).toBe(true);
    expect(svc.views()[0].running).toBe(true);
    svc.stop();
  });

  it('run_routine_now before routines have started says so, and starts nothing', async () => {
    const { agent, svc } = setup();
    await agent.handleToolCall('create_routine', briefing);
    const r = await agent.handleToolCall('run_routine_now', { id: 'Morning briefing' });
    expect(r).toMatchObject({ success: false, error: 'Routines are still starting — try again in a moment.' });
    expect(svc.views()[0].running).toBe(false);
  });

  it('save_memory refuses a schedule-like preference', async () => {
    const agent = new ToolAgentImpl();
    const r = await agent.handleToolCall('save_memory', { key: 'briefing', content: 'After 9 AM every morning, check my mail', type: 'preference' });
    expect(r.success).toBe(false);
    expect(r.error).toBe('This is a future or repeating request — use create_routine, not a memory note.');
    const t = await agent.handleToolCall('save_memory', { key: 'briefing', content: 'remind me at 4 to call the bank', type: 'task' });
    expect(t.success).toBe(false);
    expect(addMemory).not.toHaveBeenCalled();
  });

  it('save_memory refuses the loose phrasings of a scheduled request', async () => {
    const agent = new ToolAgentImpl();
    for (const content of ['at 9 brief me on my inbox', 'check mail at 9 on weekdays', 'after my first greeting every day, give me the weather']) {
      const r = await agent.handleToolCall('save_memory', { key: 'k', content, type: 'preference' });
      expect(r.success, content).toBe(false);
    }
    expect(addMemory).not.toHaveBeenCalled();
  });

  it('save_memory keeps real preferences that mention a time', async () => {
    const agent = new ToolAgentImpl();
    const prefs = ['prefers no meetings after 2 pm', 'drinks coffee every morning', 'uses TypeScript every day', 'likes a weekly summary format', 'prefers replies before 10 am'];
    for (const content of prefs) {
      const r = await agent.handleToolCall('save_memory', { key: 'k', content, type: 'preference' });
      expect(r.success, content).toBe(true);
    }
    expect(addMemory).toHaveBeenCalledTimes(prefs.length);
  });

  it('save_memory accepts a schedule-like fact', async () => {
    const agent = new ToolAgentImpl();
    const r = await agent.handleToolCall('save_memory', { key: 'gym', content: 'goes to the gym every Monday', type: 'fact' });
    expect(r.success).toBe(true);
    expect(addMemory).toHaveBeenCalledTimes(1);
  });
});
