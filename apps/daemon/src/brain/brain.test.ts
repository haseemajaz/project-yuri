// apps/daemon/src/brain/brain.test.ts
//
// The Brain contract as OpencodeBrain fills it: attemptThink's errors, spoken failures, tier
// model + effort → variant, live stages, and the Brain view. Fakes only (no real opencode).
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { OpencodeBrain, opencodeAsBrain } from './opencode-brain';
import { BrainTimeout, BrainUnavailable, spokenFailure, type StageEvent, type ThinkRequest } from './brain';
import { activityLog } from '../activity-log';

const fx = (n: string) => JSON.parse(readFileSync(new URL(`./__fixtures__/v2/${n}.json`, import.meta.url), 'utf8')).value;
const ev = (type: string, sessionID: string, data: Record<string, unknown> = {}) => ({ type, created: Date.now(), data: { sessionID, ...data } });
function forSession(name: string, sessionID: string) {
  const e = structuredClone(fx(name));
  if (e.data.form) e.data.form.sessionID = sessionID;
  else e.data.sessionID = sessionID;
  return e;
}

function fakeClient() {
  let n = 0;
  let roots = 0;
  const never = { async *[Symbol.asyncIterator]() { await new Promise(() => {}); } };
  return {
    event: { subscribe: vi.fn(() => never) },
    session: {
      create: vi.fn(async (i: any) => {
        const root = i?.metadata?.yuri?.kind === 'root';
        return { id: root ? `ses_root${++roots}` : `ses_${++n}`, metadata: i?.metadata };
      }),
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
    model: { list: vi.fn(async (_i?: unknown): Promise<any> => ({ data: [] })) },
    plugin: { list: vi.fn(async (): Promise<any> => ({ data: [] })) },
    mcp: { list: vi.fn(async (): Promise<any> => ({ data: [] })) },
  };
}
type FakeClient = ReturnType<typeof fakeClient>;

let brain: OpencodeBrain | null = null;
function makeBrain(client: FakeClient): OpencodeBrain {
  brain = new OpencodeBrain({
    ensureServer: async () => ({ url: 'http://127.0.0.1:4196', password: 'pw' }),
    makeClient: (() => client) as never,
    home: null,
  });
  return brain;
}

/** prompt() → the run's events, as opencode streams them after accepting the input. */
function onPrompt(client: FakeClient, run: (sid: string, call: number) => void) {
  let call = 0;
  client.session.prompt.mockImplementation(async (i: any) => {
    const n = ++call;
    setTimeout(() => run(i.sessionID, n), 0);
    return {};
  });
}

const req = (over: Partial<ThinkRequest> = {}): ThinkRequest => ({
  task: 'q', prompt: 'q', timeoutMs: 120_000, profile: 'readonly', workers: [], model: { model: '' }, trace: [], ...over,
});
const thinkCreates = (client: FakeClient) =>
  client.session.create.mock.calls.map((c) => c[0] as any).filter((i) => i.metadata.yuri.kind === 'think');
const listed = (...models: Array<{ providerID: string; id: string; variants?: string[]; name?: string }>) => ({
  location: {},
  data: models.map((m) => ({
    id: m.id, modelID: m.id, providerID: m.providerID, name: m.name ?? m.id, enabled: true, status: 'active',
    ...(m.variants ? { variants: m.variants.map((id) => ({ id })) } : {}),
  })),
});
const providerFailure = (client: FakeClient, b: OpencodeBrain) =>
  onPrompt(client, (sid) => b.dispatchEvent(ev('session.execution.failed', sid, { error: { message: 'rate limited' } })));

const TIMEOUT_SENTENCE = 'That one is taking me longer than expected to think through. Want me to try a smaller version, or should I keep going?';
const PROVIDER_SENTENCE = "My reasoning model is temporarily unavailable — it kept returning a provider error. Give it a moment and ask again, or switch my thinking model.";

beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  await brain?.shutdown();
  brain = null;
  vi.restoreAllMocks();
});

describe('spokenFailure', () => {
  it('spokenFailure(new BrainTimeout()) equals today\'s timeout sentence', () => {
    expect(spokenFailure(new BrainTimeout())).toBe(TIMEOUT_SENTENCE);
    expect(spokenFailure(new Error('timeout'))).toBe(TIMEOUT_SENTENCE);
  });
  it('keeps the provider and generic sentences', () => {
    expect(spokenFailure(new BrainUnavailable('provider-unavailable'))).toBe(PROVIDER_SENTENCE);
    expect(spokenFailure(new Error('boom'))).toBe('My reasoning brain hit an error on that one (boom). Ask me again in a moment.');
  });
});

describe('attemptThink', () => {
  it('returns the answer and the sessions it used', async () => {
    const client = fakeClient();
    const b = makeBrain(client);
    onPrompt(client, (sid) => b.dispatchEvent(forSession('session-execution-succeeded', sid)));
    const out = await b.attemptThink(req());
    expect(out).toEqual({ text: 'Output:\n\n```\nhi\n```', sessions: ['ses_1'] });
    // '' = no pin: opencode picks its model, as today.
    expect(thinkCreates(client)[0].model).toBeUndefined();
  });

  it('attemptThink throws BrainUnavailable when every model failed with a provider error', async () => {
    vi.useFakeTimers();
    const client = fakeClient();
    client.model.list.mockResolvedValue(listed({ providerID: 'opencode', id: 'first' }));
    const b = makeBrain(client);
    b.configure({ providerID: 'opencode', modelID: 'first' });
    providerFailure(client, b);
    const run = b.attemptThink(req({ model: { model: 'opencode/first' } })).catch((e) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    const err = await run;
    expect(err).toBeInstanceOf(BrainUnavailable);
    expect(err.message).toBe('provider-unavailable');
    expect(err.modelUnavailable).toBe(false);
    // The deep pin runs today's chain: the pin, then opencode's default.
    expect(thinkCreates(client).map((i) => i.model)).toEqual([{ id: 'first', providerID: 'opencode' }, undefined, undefined]);
    expect(err.sessions).toEqual(['ses_1', 'ses_2', 'ses_3']);
  });

  it('throws BrainTimeout when the think runs out of time', async () => {
    vi.useFakeTimers();
    const client = fakeClient();
    const b = makeBrain(client);
    onPrompt(client, (sid) => b.dispatchEvent(ev('session.step.started', sid)));
    const run = b.attemptThink(req({ timeoutMs: 10_000 })).catch((e) => e);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await run).toBeInstanceOf(BrainTimeout);
  });

  it('throws BrainUnavailable(unreachable) when the server cannot start', async () => {
    brain = new OpencodeBrain({ ensureServer: async () => { throw new Error('no'); }, makeClient: (() => fakeClient()) as never, home: null });
    const err = await brain.attemptThink(req()).catch((e) => e);
    expect(err).toBeInstanceOf(BrainUnavailable);
    expect(spokenFailure(err)).toBe("I couldn't reach my reasoning brain (opencode) just now. Give it a moment and ask me again.");
  });

  it('consult still returns the exact provider-unavailable sentence', async () => {
    vi.useFakeTimers();
    const client = fakeClient();
    client.model.list.mockResolvedValue(listed({ providerID: 'opencode', id: 'first' }));
    const b = makeBrain(client);
    b.configure({ providerID: 'opencode', modelID: 'first' });
    providerFailure(client, b);
    const answer = b.consult('q');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await answer).toBe(PROVIDER_SENTENCE);
  });
});

describe('tier models', () => {
  it('a model other than the deep pin is a single attempt', async () => {
    vi.useFakeTimers();
    const client = fakeClient();
    client.model.list.mockResolvedValue(listed({ providerID: 'opencode', id: 'first' }, { providerID: 'openrouter', id: 'x' }));
    const b = makeBrain(client);
    b.configure({ providerID: 'opencode', modelID: 'first' });
    providerFailure(client, b);
    const run = b.attemptThink(req({ model: { model: 'openrouter/x' } })).catch((e) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    const err = await run;
    expect(err).toBeInstanceOf(BrainUnavailable);
    expect(err.modelUnavailable).toBe(true);
    // One attempt only: no second session on the same model.
    expect(thinkCreates(client)).toHaveLength(1);
    expect(thinkCreates(client)[0].model).toEqual({ id: 'x', providerID: 'openrouter' });
    expect(err.sessions).toEqual(['ses_1']);
  });

  it('a model opencode cannot run throws BrainUnavailable(modelUnavailable) without a session', async () => {
    const client = fakeClient();
    client.model.list.mockResolvedValue(listed({ providerID: 'opencode', id: 'first' }));
    const b = makeBrain(client);
    const err = await b.attemptThink(req({ model: { model: 'openrouter/nope' } })).catch((e) => e);
    expect(err).toBeInstanceOf(BrainUnavailable);
    expect(err.modelUnavailable).toBe(true);
    expect(thinkCreates(client)).toHaveLength(0);
  });

  it("TierModel 'openrouter/x' with effort 'high' and a listed variant 'high' → the session's model.variant 'high'", async () => {
    const client = fakeClient();
    client.model.list.mockResolvedValue(listed({ providerID: 'openrouter', id: 'x', variants: ['low', 'high'] }));
    const b = makeBrain(client);
    onPrompt(client, (sid) => b.dispatchEvent(forSession('session-execution-succeeded', sid)));
    await b.attemptThink(req({ model: { model: 'openrouter/x', effort: 'high' } }));
    expect(thinkCreates(client)[0].model).toEqual({ id: 'x', providerID: 'openrouter', variant: 'high' });
  });

  it('variant not listed → no variant + Activity info', async () => {
    const record = vi.spyOn(activityLog, 'record');
    const client = fakeClient();
    client.model.list.mockResolvedValue(listed({ providerID: 'openrouter', id: 'x', variants: ['low'] }));
    const b = makeBrain(client);
    onPrompt(client, (sid) => b.dispatchEvent(forSession('session-execution-succeeded', sid)));
    const out = await b.attemptThink(req({ model: { model: 'openrouter/x', effort: 'high' } }));
    expect(out.text).toBeTruthy();
    expect(thinkCreates(client)[0].model).toEqual({ id: 'x', providerID: 'openrouter' });
    const infos = record.mock.calls.map((c) => c[0]).filter((e) => e.status === 'info');
    expect(infos).toHaveLength(1);
    expect(infos[0].title).toBe("effort high isn't available for openrouter/x");
  });

  it('listModels includes each model\'s variants as efforts', async () => {
    const client = fakeClient();
    client.model.list.mockResolvedValue(listed(
      { providerID: 'openrouter', id: 'x', name: 'X', variants: ['default', 'low', 'high', 'turbo'] },
      { providerID: 'opencode', id: 'a', name: 'A' },
    ));
    const view = opencodeAsBrain(makeBrain(client));
    expect(await view.listModels()).toEqual([
      { model: 'opencode/a', label: 'A', efforts: [] },
      { model: 'openrouter/x', label: 'X', efforts: ['low', 'high'] },
    ]);
  });
});

describe('opencode stages', () => {
  it('step.started → thinking, a tool part → using_tool with "Reading <path>" / "Running: <cmd>", permission.asked → waiting_approval, form → waiting_answer, text delta → writing; log lines never include tool output', async () => {
    const client = fakeClient();
    const b = makeBrain(client);
    const stages: StageEvent[] = [];
    onPrompt(client, (sid) => {
      b.dispatchEvent(ev('session.step.started', sid));
      b.dispatchEvent(ev('session.tool.input.started', sid, { assistantMessageID: 'm1', id: 'c1', name: 'read' }));
      b.dispatchEvent(ev('session.tool.called', sid, { assistantMessageID: 'm1', id: 'c1', input: { filePath: '/p/src/server.ts' } }));
      b.dispatchEvent(ev('session.tool.success', sid, { assistantMessageID: 'm1', id: 'c1', content: [{ type: 'text', text: 'SECRET FILE CONTENTS' }] }));
      b.dispatchEvent(ev('session.tool.input.started', sid, { assistantMessageID: 'm1', id: 'c2', name: 'shell' }));
      b.dispatchEvent(ev('session.tool.called', sid, { assistantMessageID: 'm1', id: 'c2', input: { command: 'pnpm test\n--watch=false' } }));
      b.dispatchEvent(ev('session.tool.success', sid, { assistantMessageID: 'm1', id: 'c2', content: [{ type: 'text', text: 'SECRET OUTPUT' }] }));
      b.dispatchEvent(forSession('permission-asked-shell', sid));
      b.dispatchEvent(forSession('form-created', sid));
      b.dispatchEvent(ev('session.text.delta', sid, { assistantMessageID: 'm2', ordinal: 0, delta: 'the answer' }));
      b.dispatchEvent(ev('session.text.delta', sid, { assistantMessageID: 'm2', ordinal: 0, delta: ' goes on' }));
      b.dispatchEvent(forSession('session-execution-succeeded', sid));
    });
    await b.attemptThink(req({ onStage: (s) => stages.push(s) }));
    expect(stages.map((s) => s.stage)).toEqual(['thinking', 'using_tool', 'using_tool', 'waiting_approval', 'waiting_answer', 'writing']);
    expect(stages[1]).toMatchObject({ detail: 'Reading /p/src/server.ts', logLine: 'read /p/src/server.ts' });
    expect(stages[2]).toMatchObject({ detail: 'Running: pnpm test --watch=false', logLine: 'shell pnpm test --watch=false' });
    for (const s of stages) {
      expect(JSON.stringify(s)).not.toMatch(/SECRET|the answer/);
      if (s.logLine) expect(s.logLine.length).toBeLessThanOrEqual(120);
    }
  });

  it('an inner model fallback reports retrying, and a throwing listener cannot fail the think', async () => {
    vi.useFakeTimers();
    const client = fakeClient();
    client.model.list.mockResolvedValue(listed({ providerID: 'opencode', id: 'first' }));
    const b = makeBrain(client);
    b.configure({ providerID: 'opencode', modelID: 'first' });
    onPrompt(client, (sid, n) => {
      b.dispatchEvent(ev('session.step.started', sid));
      if (n === 1) b.dispatchEvent(ev('session.execution.failed', sid, { error: { message: 'rate limited' } }));
      else b.dispatchEvent(forSession('session-execution-succeeded', sid));
    });
    const stages: StageEvent[] = [];
    const run = b.attemptThink(req({
      model: { model: 'opencode/first' },
      onStage: (s) => { stages.push(s); throw new Error('listener broke'); },
    }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await run).text).toBe('Output:\n\n```\nhi\n```');
    expect(stages.map((s) => s.stage)).toEqual(['thinking', 'retrying', 'thinking']);
    expect(stages[1].detail).toBe('opencode/first failed — trying opencode default');
  });

  it('stage text never carries a secret from a command', async () => {
    const client = fakeClient();
    const b = makeBrain(client);
    const stages: StageEvent[] = [];
    onPrompt(client, (sid) => {
      b.dispatchEvent(ev('session.tool.input.started', sid, { assistantMessageID: 'm1', id: 'c1', name: 'shell' }));
      b.dispatchEvent(ev('session.tool.called', sid, { assistantMessageID: 'm1', id: 'c1', input: { command: 'curl -H "Authorization: Bearer abc" https://x' } }));
      b.dispatchEvent(ev('session.tool.input.started', sid, { assistantMessageID: 'm1', id: 'c2', name: 'shell' }));
      b.dispatchEvent(ev('session.tool.called', sid, { assistantMessageID: 'm1', id: 'c2', input: { command: 'FOO_TOKEN=xyz pnpm test' } }));
      b.dispatchEvent(ev('session.tool.input.started', sid, { assistantMessageID: 'm1', id: 'c3', name: 'shell' }));
      b.dispatchEvent(ev('session.tool.called', sid, { assistantMessageID: 'm1', id: 'c3', input: { command: 'login --password=hunter2' } }));
      b.dispatchEvent(forSession('session-execution-succeeded', sid));
    });
    await b.attemptThink(req({ onStage: (s) => stages.push(s) }));
    const text = JSON.stringify(stages);
    expect(text).not.toMatch(/abc|xyz|hunter2/);
    expect(stages.map((s) => s.detail)).toEqual([
      'Running: curl -H "Authorization: Bearer *** https://x',
      'Running: FOO_TOKEN=*** pnpm test',
      'Running: login --password ***',
    ]);
  });

  it('runJob reports stages too', async () => {
    const client = fakeClient();
    const b = makeBrain(client);
    const stages: StageEvent[] = [];
    onPrompt(client, (sid) => {
      b.dispatchEvent(ev('session.step.started', sid));
      b.dispatchEvent(forSession('session-execution-succeeded', sid));
    });
    await b.runJob('do it', '/tmp', { onStage: (s) => stages.push(s) });
    expect(stages.map((s) => s.stage)).toEqual(['thinking']);
  });
});

describe('opencodeAsBrain', () => {
  it('is the opencode brain, with the agent named on its status', async () => {
    const client = fakeClient();
    const b = makeBrain(client);
    const view = opencodeAsBrain(b);
    expect(view.id).toBe('opencode');
    expect(view.capabilities).toEqual({ toolFreeRuns: true, approvals: 'cards', yuriTools: true, chooseSessionId: true, reportsCost: true, persistsAlways: true, enforcedReadonly: true, auditedEdits: true });
    expect(view.status).toEqual({ state: 'idle', binary: null, agent: 'opencode' });
    await b.ensureServer();
    expect(view.status).toMatchObject({ state: 'ready', agent: 'opencode' });
    // Not running yet → null rather than a throw.
    expect(await opencodeAsBrain(new OpencodeBrain({ ensureServer: async () => ({ url: 'u', password: 'p' }), makeClient: (() => fakeClient()) as never, home: null }))
      .openInTerminalCommand('ses_1', '/p')).toBeNull();
    expect(await view.openInTerminalCommand('ses_1', '/p')).toMatchObject({ env: { OPENCODE_PASSWORD: 'pw' } });
    const fn = vi.fn();
    view.onPermission = fn;
    expect(b.onPermission).toBe(fn);
    expect(view.ownsSession('nope')).toBe(false);
  });
});
