// apps/daemon/src/brain/opencode-brain.test.ts
//
// Fakes only: no real opencode is spawned or killed, the leak sweep never runs for real,
// and port 4196 is never bound.
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadOwnSessions } from './own-sessions';
import { OpencodeBrain, isOwnPermission, leakSweepRoots, type BrainDeps } from './opencode-brain';
import { setConnectorEndpoint } from '../connectors/consumers';
import { activityLog } from '../activity-log';

describe('isOwnPermission', () => {
  const own = new Set(['ses_mine']);
  it('is true only for a session Yuri created', () => {
    expect(isOwnPermission('ses_mine', own)).toBe(true);
    expect(isOwnPermission('ses_theirs', own)).toBe(false);
    expect(isOwnPermission('', own)).toBe(false);
    expect(isOwnPermission('ses_mine', new Set())).toBe(false);
  });
});

/** An event stream that yields the given events, then stays open (a live server's does). */
function streamOf(events: unknown[]) {
  return { stream: (async function* () { for (const e of events) yield e; await new Promise(() => {}); })() };
}

function fakeClient(events: unknown[] = [], mcpStatus: () => unknown = () => ({ yuri: { status: 'connected' } })) {
  let n = 0;
  return {
    global: { event: vi.fn(async () => streamOf(events)) },
    session: { create: vi.fn(async () => ({ data: { id: `ses_${++n}` } })) },
    mcp: {
      add: vi.fn(async () => ({ data: {} })),
      status: vi.fn(async () => ({ data: mcpStatus() })),
    },
  };
}

function makeBrain(client: ReturnType<typeof fakeClient>, over: Partial<BrainDeps> = {}) {
  const ensure = vi.fn(async () => ({ url: 'http://127.0.0.1:4196', password: 'pw', reused: true }));
  const deps: BrainDeps = {
    ensure,
    makeClient: () => client as never,
    locateCli: () => '/usr/local/bin/opencode',
    sweep: null, // skipped: never run the real sweep in tests
    home: null, // no own-session file unless a test asks for one
    listPermissions: async () => [],
    replyQuestion: async () => true,
    ...over,
  };
  return { brain: new OpencodeBrain(deps), ensure };
}

const waitFor = async (fn: () => boolean) => {
  for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(fn()).toBe(true);
};

const asked = (id: string, sessionID: string) => ({
  directory: '/proj',
  payload: { type: 'permission.asked', properties: { id, sessionID, permission: 'bash', patterns: ['ls'] } },
});

let brain: OpencodeBrain | null = null;
afterEach(async () => {
  await brain?.shutdown();
  brain = null;
  setConnectorEndpoint(null);
});

describe('event handling', () => {
  it('routes a foreign session permission to onForeignPermission, not onPermission', async () => {
    const client = fakeClient([asked('p_foreign', 'ses_users_attach')]);
    ({ brain } = makeBrain(client));
    const own = vi.fn();
    const foreign = vi.fn();
    brain.onPermission = own;
    brain.onForeignPermission = foreign;
    await brain.ensureServer();
    await waitFor(() => foreign.mock.calls.length > 0);
    expect(own).not.toHaveBeenCalled();
    expect(foreign.mock.calls[0][0]).toMatchObject({ id: 'p_foreign', sessionId: 'ses_users_attach' });
    expect(brain.listPermissions()).toEqual([]); // never offered to approve or auto-approve
  });

  it('routes an own session permission to onPermission', async () => {
    const client = fakeClient();
    ({ brain } = makeBrain(client));
    const own = vi.fn();
    const foreign = vi.fn();
    brain.onPermission = own;
    brain.onForeignPermission = foreign;
    await brain.ensureServer();
    await (brain as any).createSession(client, '/proj'); // ses_1 is now ours
    (brain as any).dispatchEvent(asked('p_own', 'ses_1'));
    expect(own).toHaveBeenCalledTimes(1);
    expect(foreign).not.toHaveBeenCalled();
    expect(brain.listPermissions().map((p) => p.id)).toEqual(['p_own']);
  });

  it('reports foreign status/idle/replied events through onForeignEvent only', async () => {
    const client = fakeClient();
    ({ brain } = makeBrain(client));
    const foreignEvent = vi.fn();
    const resolved = vi.fn();
    brain.onForeignEvent = foreignEvent;
    brain.onPermissionResolved = resolved;
    await brain.ensureServer();
    const d = (type: string, properties: Record<string, unknown>) => (brain as any).dispatchEvent({ directory: '/p', payload: { type, properties } });
    d('session.status', { sessionID: 'ses_x', status: { type: 'busy' } });
    d('session.idle', { sessionID: 'ses_x' });
    d('permission.replied', { sessionID: 'ses_x', requestID: 'p9', reply: 'once' });
    d('message.updated', { info: { sessionID: 'ses_x' } }); // not one of the three
    expect(foreignEvent.mock.calls.map((c) => c[0].type)).toEqual(['session.status', 'session.idle', 'permission.replied']);
    expect(foreignEvent.mock.calls[0][0].sessionId).toBe('ses_x');
    expect(resolved).not.toHaveBeenCalled();
  });
});

describe('foreign sessions (notch)', () => {
  const d = (b: OpencodeBrain, type: string, properties: Record<string, unknown>, directory = '/p') =>
    (b as any).dispatchEvent({ directory, payload: { type, properties } });

  it('onForeignEvent carries directory and forwards foreign question events', async () => {
    ({ brain } = makeBrain(fakeClient()));
    const ev = vi.fn();
    brain.onForeignEvent = ev;
    await brain.ensureServer();
    d(brain, 'question.asked', { id: 'q1', sessionID: 'ses_x', questions: [] }, '/work');
    d(brain, 'question.replied', { sessionID: 'ses_x', requestID: 'q1', answers: [['a']] }, '/work');
    d(brain, 'question.rejected', { sessionID: 'ses_x', requestID: 'q2' }, '/work');
    d(brain, 'session.idle', { sessionID: 'ses_x' }, '/work');
    expect(ev.mock.calls.map((c) => c[0].type)).toEqual(['question.asked', 'question.replied', 'question.rejected', 'session.idle']);
    expect(ev.mock.calls.every((c) => c[0].directory === '/work' && c[0].sessionId === 'ses_x')).toBe(true);
  });

  it('own-session question events are not foreign', async () => {
    const client = fakeClient();
    ({ brain } = makeBrain(client));
    const ev = vi.fn();
    brain.onForeignEvent = ev;
    await brain.ensureServer();
    await (brain as any).createSession(client, '/proj'); // ses_1
    d(brain, 'question.asked', { id: 'q1', sessionID: 'ses_1', questions: [] });
    expect(ev).not.toHaveBeenCalled();
  });

  it('callbacks set before the server is up survive warm/connect', async () => {
    ({ brain } = makeBrain(fakeClient([asked('p_f', 'ses_users')])));
    const foreign = vi.fn();
    brain.onForeignPermission = foreign;
    await brain.ensureServer();
    await waitFor(() => foreign.mock.calls.length > 0);
    expect(brain.onForeignPermission).toBe(foreign);
  });

  it('isOwnSession reflects ownSessions', async () => {
    const client = fakeClient();
    ({ brain } = makeBrain(client));
    await brain.ensureServer();
    await (brain as any).createSession(client, '/proj');
    expect(brain.isOwnSession('ses_1')).toBe(true);
    expect(brain.isOwnSession('ses_users')).toBe(false);
  });

  it('replyForeignPermission posts with the foreign session and directory; false on error or not-found', async () => {
    const client: any = fakeClient();
    client.postSessionIdPermissionsPermissionId = vi.fn(async () => ({ data: true }));
    ({ brain } = makeBrain(client));
    expect(await brain.replyForeignPermission({ id: 'p1', sessionId: 'ses_u', directory: '/w' }, 'once')).toBe(true);
    expect(client.postSessionIdPermissionsPermissionId).toHaveBeenCalledWith({
      path: { id: 'ses_u', permissionID: 'p1' }, query: { directory: '/w' }, body: { response: 'once' },
    });
    client.postSessionIdPermissionsPermissionId.mockResolvedValueOnce({ error: { name: 'NotFound' } });
    expect(await brain.replyForeignPermission({ id: 'p1', sessionId: 'ses_u', directory: '/w' }, 'reject')).toBe(false);
    client.postSessionIdPermissionsPermissionId.mockRejectedValueOnce(new Error('boom'));
    expect(await brain.replyForeignPermission({ id: 'p1', sessionId: 'ses_u', directory: '/w' }, 'always')).toBe(false);
  });

  it('foreign replies refuse an own session without calling anything', async () => {
    const client: any = fakeClient();
    client.postSessionIdPermissionsPermissionId = vi.fn(async () => ({ data: true }));
    const replyQuestion = vi.fn(async () => true);
    ({ brain } = makeBrain(client, { replyQuestion }));
    await brain.ensureServer();
    await (brain as any).createSession(client, '/proj'); // ses_1 is ours
    expect(await brain.replyForeignPermission({ id: 'p1', sessionId: 'ses_1', directory: '/proj' }, 'once')).toBe(false);
    expect(await brain.replyForeignQuestion({ id: 'q1', sessionId: 'ses_1', directory: '/proj' }, [['a']])).toBe(false);
    expect(client.postSessionIdPermissionsPermissionId).not.toHaveBeenCalled();
    expect(replyQuestion).not.toHaveBeenCalled();
  });

  it('promptForeignSession sends text via promptAsync with session and directory', async () => {
    const client: any = fakeClient();
    client.session.promptAsync = vi.fn(async () => ({ data: {} }));
    ({ brain } = makeBrain(client));
    expect(await brain.promptForeignSession('ses_u', '/w', 'hello there')).toBe(true);
    expect(client.session.promptAsync).toHaveBeenCalledWith({
      path: { id: 'ses_u' }, query: { directory: '/w' }, body: { parts: [{ type: 'text', text: 'hello there' }] },
    });
  });

  it('promptForeignSession refuses an own session or blank text without calling', async () => {
    const client: any = fakeClient();
    client.session.promptAsync = vi.fn(async () => ({ data: {} }));
    ({ brain } = makeBrain(client));
    await brain.ensureServer();
    await (brain as any).createSession(client, '/proj'); // ses_1 is ours
    expect(await brain.promptForeignSession('ses_1', '/proj', 'hi')).toBe(false);
    expect(await brain.promptForeignSession('ses_u', '/w', '  \n ')).toBe(false);
    expect(client.session.promptAsync).not.toHaveBeenCalled();
  });

  it('promptForeignSession is false on a rejected call or an error result', async () => {
    const client: any = fakeClient();
    client.session.promptAsync = vi.fn(async () => ({ data: {} }));
    ({ brain } = makeBrain(client));
    client.session.promptAsync.mockRejectedValueOnce(new Error('boom'));
    expect(await brain.promptForeignSession('ses_u', '/w', 'hi')).toBe(false);
    client.session.promptAsync.mockResolvedValueOnce({ error: { name: 'NotFound' } });
    expect(await brain.promptForeignSession('ses_u', '/w', 'hi')).toBe(false);
  });

  it('replyPermission stays own-only', async () => {
    const client: any = fakeClient();
    client.postSessionIdPermissionsPermissionId = vi.fn(async () => ({ data: true }));
    ({ brain } = makeBrain(client));
    await brain.ensureServer();
    expect((await brain.replyPermission('p_foreign', 'once')).ok).toBe(false);
    expect(client.postSessionIdPermissionsPermissionId).not.toHaveBeenCalled();
  });

  it('replyForeignQuestion calls the question endpoint with the answers; false on failure', async () => {
    const replyQuestion = vi.fn(async () => true);
    ({ brain } = makeBrain(fakeClient(), { replyQuestion }));
    expect(await brain.replyForeignQuestion({ id: 'q1', sessionId: 'ses_u', directory: '/w' }, [['yes']])).toBe(true);
    expect(replyQuestion).toHaveBeenCalledWith('http://127.0.0.1:4196', 'pw', 'q1', '/w', [['yes']]);
    replyQuestion.mockResolvedValueOnce(false);
    expect(await brain.replyForeignQuestion({ id: 'q1', sessionId: 'ses_u', directory: '/w' }, [['yes']])).toBe(false);
    replyQuestion.mockRejectedValueOnce(new Error('x'));
    expect(await brain.replyForeignQuestion({ id: 'q1', sessionId: 'ses_u', directory: '/w' }, [['yes']])).toBe(false);
  });

  it('reconcile emits foreign pending permissions once, even overlapping the stream', async () => {
    const client = fakeClient();
    const listPermissions = vi.fn(async () => [{ id: 'p_user', sessionID: 'ses_users', permission: 'bash', patterns: ['ls'] }]);
    ({ brain } = makeBrain(client, { listPermissions }));
    const foreign = vi.fn();
    brain.onForeignPermission = foreign;
    await brain.ensureServer();
    await (brain as any).createSession(client, '/proj');
    await (brain as any).reconcilePermissions(client);
    await (brain as any).reconcilePermissions(client);
    expect(foreign).toHaveBeenCalledTimes(1);
    expect(foreign.mock.calls[0][0]).toMatchObject({ id: 'p_user', sessionId: 'ses_users', directory: '/proj' });
    // once replied, a re-ask with the same id (new request) is delivered again
    d(brain, 'permission.replied', { sessionID: 'ses_users', requestID: 'p_user', reply: 'once' }, '/proj');
    await (brain as any).reconcilePermissions(client);
    expect(foreign).toHaveBeenCalledTimes(2);
  });
});

describe('ensureYuriMcp', () => {
  const endpoint = (dir: string) => setConnectorEndpoint({ url: 'http://127.0.0.1:5555/mcp', token: 't0k', close: async () => {} }, dir);

  it('posts once per directory and re-posts after a failed status', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-brain-test-'));
    try {
      endpoint(dir);
      let status = 'connected';
      const client = fakeClient([], () => ({ yuri: { status } }));
      ({ brain } = makeBrain(client));
      await brain.ensureServer();

      await brain.ensureYuriMcp('/a');
      await brain.ensureYuriMcp('/a');
      expect(client.mcp.add).toHaveBeenCalledTimes(1);
      expect(client.mcp.add.mock.calls[0][0]).toMatchObject({
        query: { directory: '/a' },
        body: { name: 'yuri', config: { type: 'remote', url: 'http://127.0.0.1:5555/mcp', enabled: true } },
      });

      await brain.ensureYuriMcp('/b'); // a different directory is its own instance
      expect(client.mcp.add).toHaveBeenCalledTimes(2);

      status = 'failed';
      await brain.ensureYuriMcp('/a');
      expect(client.mcp.add).toHaveBeenCalledTimes(3);
      status = 'connected';
      await brain.ensureYuriMcp('/a');
      expect(client.mcp.add).toHaveBeenCalledTimes(3);

      // The directory's instance was disposed: `yuri` is absent from the status.
      client.mcp.status.mockImplementationOnce(async () => ({ data: {} }));
      await brain.ensureYuriMcp('/a');
      expect(client.mcp.add).toHaveBeenCalledTimes(4);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does nothing without a connector endpoint, and a failing add never throws', async () => {
    const client = fakeClient();
    ({ brain } = makeBrain(client));
    await brain.ensureServer();
    await brain.ensureYuriMcp('/a');
    expect(client.mcp.add).not.toHaveBeenCalled();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-brain-test-'));
    try {
      endpoint(dir);
      client.mcp.add.mockRejectedValueOnce(new Error('boom'));
      await expect(brain.ensureYuriMcp('/a')).resolves.toBeUndefined();
      await brain.ensureYuriMcp('/a'); // not recorded as done, so it retries
      expect(client.mcp.add).toHaveBeenCalledTimes(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is called before a session is created, and the session becomes ours', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-brain-test-'));
    try {
      endpoint(dir);
      const client = fakeClient();
      ({ brain } = makeBrain(client));
      await brain.ensureServer();
      const order: string[] = [];
      client.mcp.add.mockImplementation(async () => { order.push('mcp'); return { data: {} }; });
      client.session.create.mockImplementation(async () => { order.push('session'); return { data: { id: 'ses_z' } }; });
      await (brain as any).createSession(client, '/proj');
      expect(order).toEqual(['mcp', 'session']);
      expect((brain as any).ownSessions.has('ses_z')).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('child sessions', () => {
  it('treats a child (and grandchild) of an own session as own', async () => {
    const client = fakeClient();
    ({ brain } = makeBrain(client));
    const own = vi.fn();
    const foreign = vi.fn();
    brain.onPermission = own;
    brain.onForeignPermission = foreign;
    await brain.ensureServer();
    await (brain as any).createSession(client, '/proj'); // ses_1
    const created = (id: string, parentID: string, type = 'session.created') =>
      (brain as any).dispatchEvent({ directory: '/proj', payload: { type, properties: { info: { id, parentID } } } });
    created('ses_child', 'ses_1');
    created('ses_grand', 'ses_child', 'session.updated');
    created('ses_user_child', 'ses_users'); // child of the user's session stays foreign
    (brain as any).dispatchEvent(asked('p1', 'ses_child'));
    (brain as any).dispatchEvent(asked('p2', 'ses_grand'));
    (brain as any).dispatchEvent(asked('p3', 'ses_user_child'));
    expect(own.mock.calls.map((c) => c[0].id)).toEqual(['p1', 'p2']);
    expect(foreign.mock.calls.map((c) => c[0].id)).toEqual(['p3']);
  });
});

describe('own-session persistence', () => {
  const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-own-'));
  const file = (h: string) => path.join(h, '.yuri', 'opencode-own-sessions.json');

  it('writes ids (0600, debounced), and a new brain with the same home treats them as own', async () => {
    const home = tmpHome();
    vi.useFakeTimers();
    try {
      const client = fakeClient();
      const { brain: b } = makeBrain(client, { home });
      brain = b;
      await b.ensureServer();
      await (b as any).createSession(client, '/proj'); // ses_1
      expect(fs.existsSync(file(home))).toBe(false);
      vi.advanceTimersByTime(1100);
      expect(fs.statSync(file(home)).mode & 0o777).toBe(0o600);
      expect(JSON.parse(fs.readFileSync(file(home), 'utf8'))[0].id).toBe('ses_1');
      vi.useRealTimers();

      const { brain: b2 } = makeBrain(fakeClient(), { home });
      const own = vi.fn();
      b2.onPermission = own;
      (b2 as any).dispatchEvent(asked('pp', 'ses_1'));
      expect(own).toHaveBeenCalledTimes(1);
      await b2.shutdown();
    } finally {
      vi.useRealTimers();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('flushes on shutdown, drops entries older than 7 days, and survives a corrupt file', async () => {
    const home = tmpHome();
    try {
      fs.mkdirSync(path.dirname(file(home)), { recursive: true });
      const day = 24 * 60 * 60_000;
      fs.writeFileSync(file(home), JSON.stringify([{ id: 'old', at: Date.now() - 8 * day }, { id: 'fresh', at: Date.now() - day }]));
      expect(loadOwnSessions(home).map((e) => e.id)).toEqual(['fresh']);

      fs.writeFileSync(file(home), '{not json');
      expect(loadOwnSessions(home)).toEqual([]);
      const { brain: b } = makeBrain(fakeClient(), { home });
      brain = b;
      await b.ensureServer();
      await (b as any).createSession((b as any).client, '/p');
      await b.shutdown(); // flushes without waiting for the debounce
      expect(JSON.parse(fs.readFileSync(file(home), 'utf8')).map((e: any) => e.id)).toEqual(['ses_1']);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('shared server lifecycle', () => {
  it('starts one event watcher however many callers connect at once', async () => {
    const client = fakeClient();
    ({ brain } = makeBrain(client));
    await Promise.all([brain.ensureServer(), brain.ensureServer(), brain.ensureServer()]);
    expect(client.global.event).toHaveBeenCalledTimes(1);
  });

  it('resubscribes after a clean stream end, with no other caller, and never hot-loops', async () => {
    vi.useFakeTimers();
    try {
      const client = fakeClient();
      client.global.event.mockImplementation(async () => ({ stream: (async function* () {})() })); // ends at once
      const { brain: b, ensure } = makeBrain(client);
      brain = b;
      await b.ensureServer();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.global.event).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1900);
      expect(client.global.event).toHaveBeenCalledTimes(1); // still backing off
      await vi.advanceTimersByTimeAsync(200); // 2 s
      expect(client.global.event).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(4100); // backoff doubled to 4 s
      expect(client.global.event).toHaveBeenCalledTimes(3);
      expect(ensure).toHaveBeenCalledTimes(1); // the same, healthy client was reused
      expect(b.status.state).toBe('ready');
    } finally {
      vi.useRealTimers();
    }
  });

  it('an SDK-reported stream error clears the client, re-ensures and resubscribes', async () => {
    vi.useFakeTimers();
    try {
      const client = fakeClient();
      client.global.event.mockImplementationOnce(async (opts: any) => {
        expect(opts.sseMaxRetryAttempts).toBe(1); // the SDK must not retry silently forever
        opts.onSseError(new Error('SSE failed: 401'));
        return { stream: (async function* () {})() };
      });
      const { brain: b, ensure } = makeBrain(client);
      brain = b;
      await b.ensureServer();
      await vi.advanceTimersByTimeAsync(0);
      expect((b as any).client).toBeNull();
      expect(b.status.state).toBe('ready'); // reconnecting is not idle
      await vi.advanceTimersByTimeAsync(2100);
      expect(ensure).toHaveBeenCalledTimes(2);
      expect(client.global.event).toHaveBeenCalledTimes(2);
      expect((b as any).client).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('on resubscribe, delivers own and foreign pending permissions once each', async () => {
    const client = fakeClient();
    const listPermissions = vi.fn(async () => [
      { id: 'p_own', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'] },
      { id: 'p_user', sessionID: 'ses_users', permission: 'bash', patterns: ['ls'] },
    ]);
    const { brain: b } = makeBrain(client, { listPermissions });
    brain = b;
    const own = vi.fn();
    const foreign = vi.fn();
    b.onPermission = own;
    b.onForeignPermission = foreign;
    await b.ensureServer();
    await (b as any).createSession(client, '/proj'); // ses_1, directory known
    await (b as any).reconcilePermissions(client);
    await (b as any).reconcilePermissions(client); // overlap with the stream / a second resubscribe
    expect(own).toHaveBeenCalledTimes(1);
    expect(own.mock.calls[0][0].id).toBe('p_own');
    // The user's pending permission is reconciled too (Task 9a H7), once.
    expect(foreign).toHaveBeenCalledTimes(1);
    expect(foreign.mock.calls[0][0].id).toBe('p_user');
  });

  it('replyPermission still works while the client is dropped', async () => {
    const client = fakeClient();
    (client as any).postSessionIdPermissionsPermissionId = vi.fn(async () => ({ data: true }));
    const { brain: b, ensure } = makeBrain(client);
    brain = b;
    await b.ensureServer();
    await (b as any).createSession(client, '/proj');
    (b as any).dispatchEvent(asked('p1', 'ses_1'));
    (b as any).client = null;
    (b as any).serverPromise = null;
    expect(await b.replyPermission('p1', 'once')).toEqual({ ok: true });
    expect(ensure).toHaveBeenCalledTimes(2);
  });

  it('a lasting outage records one error, reports failed, then one recovery', async () => {
    vi.useFakeTimers();
    const record = vi.spyOn(activityLog, 'record');
    try {
      const client = fakeClient();
      client.global.event.mockImplementationOnce(async (opts: any) => {
        opts.onSseError(new Error('down'));
        return { stream: (async function* () {})() };
      });
      let up = true;
      const ensure = vi.fn(async () => {
        if (!up) throw new Error('did not become healthy');
        return { url: 'http://127.0.0.1:4196', password: 'pw', reused: true };
      });
      const { brain: b } = makeBrain(client, { ensure });
      brain = b;
      await b.ensureServer(); // healthy, then its stream fails
      await vi.advanceTimersByTimeAsync(0);
      up = false;
      const titles = () => record.mock.calls.map((c) => c[0].title);
      await vi.advanceTimersByTimeAsync(2100); // failed re-ensure 1
      await vi.advanceTimersByTimeAsync(4100); // 2
      await vi.advanceTimersByTimeAsync(8100); // 3
      expect(ensure.mock.calls.length).toBeGreaterThanOrEqual(4);
      expect(titles().filter((t) => t === 'opencode · unavailable')).toHaveLength(1);
      expect(b.status.state).toBe('failed');

      up = true;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(titles().filter((t) => t === 'opencode · reconnected')).toHaveLength(1);
      expect(titles().filter((t) => t === 'opencode · unavailable')).toHaveLength(1);
      expect(b.status.state).toBe('ready');
    } finally {
      record.mockRestore();
      vi.useRealTimers();
    }
  });

  it('an ensure finishing after shutdown does not start a new watcher', async () => {
    const client = fakeClient();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const ensure = vi.fn(async () => { await gate; return { url: 'http://127.0.0.1:4196', password: 'pw', reused: true }; });
    const { brain: b } = makeBrain(client, { ensure });
    brain = b;
    const pending = b.ensureServer();
    await b.shutdown();
    release();
    await pending;
    expect(client.global.event).not.toHaveBeenCalled();
  });

  it('CLI missing at first: null + one not-installed notice; repeated tries stay quiet; install recovers', async () => {
    const client = fakeClient();
    let installed = false;
    const { brain: b, ensure } = makeBrain(client, { locateCli: () => (installed ? '/usr/local/bin/opencode' : null) });
    brain = b;
    const states: string[] = [];
    b.setOnStatusChange((s) => states.push(s.state));
    expect(await b.ensureServer()).toBeNull();
    expect(await b.ensureServer()).toBeNull();
    expect(await b.ensureServer()).toBeNull();
    expect(states).toEqual(['not-installed']);
    expect(b.status.state).toBe('not-installed');
    expect(ensure).not.toHaveBeenCalled();

    installed = true;
    expect(await b.ensureServer()).toBe(client);
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(b.status.state).toBe('ready');
    expect(states).toEqual(['not-installed', 'ready']);
  });

  it('uninstall then reinstall mid-run: the watcher notifies once, then recovers on its own', async () => {
    vi.useFakeTimers();
    const record = vi.spyOn(activityLog, 'record');
    try {
      const client = fakeClient();
      client.global.event.mockImplementationOnce(async (opts: any) => {
        opts.onSseError(new Error('down'));
        return { stream: (async function* () {})() };
      });
      let installed = true;
      const { brain: b, ensure } = makeBrain(client, { locateCli: () => (installed ? '/usr/local/bin/opencode' : null) });
      brain = b;
      const states: string[] = [];
      b.setOnStatusChange((s) => states.push(s.state));
      await b.ensureServer(); // healthy, then its stream fails
      installed = false;
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(2100); // re-ensure 1: missing
      await vi.advanceTimersByTimeAsync(4100); // 2
      await vi.advanceTimersByTimeAsync(8100); // 3
      expect(states.filter((s) => s === 'not-installed')).toHaveLength(1);
      expect(b.status.state).toBe('not-installed');
      expect(ensure).toHaveBeenCalledTimes(1);
      expect(record.mock.calls.filter((c) => c[0].title === 'opencode · unavailable')).toHaveLength(0);

      installed = true;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(ensure).toHaveBeenCalledTimes(2);
      expect(b.status.state).toBe('ready');
      expect(states.filter((s) => s === 'not-installed')).toHaveLength(1);
      expect(states[states.length - 1]).toBe('ready');
      expect(client.global.event.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      record.mockRestore();
      vi.useRealTimers();
    }
  });

  it('shutdown stops the supervising loop', async () => {
    vi.useFakeTimers();
    try {
      const client = fakeClient();
      client.global.event.mockImplementation(async () => ({ stream: (async function* () {})() }));
      const { brain: b } = makeBrain(client);
      brain = b;
      await b.ensureServer();
      await vi.advanceTimersByTimeAsync(0);
      await b.shutdown();
      const calls = client.global.event.mock.calls.length;
      await vi.advanceTimersByTimeAsync(120_000);
      expect(client.global.event.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it('memoizes the ensure so concurrent callers never double-spawn', async () => {
    const client = fakeClient();
    const { brain: b, ensure } = makeBrain(client);
    brain = b;
    await Promise.all([b.ensureServer(), b.ensureServer(), b.ensureServer()]);
    expect(ensure).toHaveBeenCalledTimes(1);
  });

  it('clears the memo on failure so a later call retries, and records the failure', async () => {
    const client = fakeClient();
    const ensure = vi.fn()
      .mockRejectedValueOnce(new Error('did not become healthy'))
      .mockResolvedValue({ url: 'http://127.0.0.1:4196', password: 'pw', reused: false });
    const { brain: b } = makeBrain(client, { ensure });
    brain = b;
    const record = vi.spyOn(activityLog, 'record');
    expect(await b.ensureServer()).toBeNull();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error', status: 'failed', title: 'opencode · unavailable' }));
    b.reset();
    expect(await b.ensureServer()).not.toBeNull();
    expect(ensure).toHaveBeenCalledTimes(2);
    record.mockRestore();
  });

  it('records a moved-port note once', async () => {
    const client = fakeClient();
    const ensure = vi.fn(async () => ({ url: 'http://127.0.0.1:5000', password: 'pw', reused: false, note: 'Port 4196 is in use' }));
    const { brain: b } = makeBrain(client, { ensure });
    brain = b;
    const record = vi.spyOn(activityLog, 'record');
    await b.ensureServer();
    await b.ensureServer();
    const moved = record.mock.calls.filter((c) => c[0].title === 'opencode · shared server moved');
    expect(moved).toHaveLength(1);
    expect(moved[0][0]).toMatchObject({ kind: 'system', status: 'info', detail: 'Port 4196 is in use' });
    record.mockRestore();
  });

  it('sweeps leaked servers once, fire-and-forget, and reports the count', async () => {
    const client = fakeClient();
    const sweep = vi.fn(async () => 2);
    const { brain: b } = makeBrain(client, { sweep });
    brain = b;
    const record = vi.spyOn(activityLog, 'record');
    await b.ensureServer();
    await b.ensureServer();
    await waitFor(() => record.mock.calls.some((c) => c[0].title === 'opencode · stopped 2 leftover servers'));
    expect(sweep).toHaveBeenCalledTimes(1);
    record.mockRestore();
  });

  it('a throwing sweep never breaks ensure', async () => {
    const client = fakeClient();
    const { brain: b } = makeBrain(client, { sweep: async () => { throw new Error('ps failed'); } });
    brain = b;
    expect(await b.ensureServer()).not.toBeNull();
  });

  it('a sweep that throws synchronously (before returning a promise) never breaks ensure', async () => {
    // Seen live: the real sweep threw `__dirname is not defined` under tsx (ESM) before it
    // returned its promise, and that escaped into ensure and dropped the thinker to the CLI.
    const client = fakeClient();
    const { brain: b } = makeBrain(client, { sweep: () => { throw new ReferenceError('__dirname is not defined'); } });
    brain = b;
    expect(await b.ensureServer()).not.toBeNull();
  });

  it('keeps the password private and hands it to webAccess', async () => {
    const client = fakeClient();
    const { brain: b } = makeBrain(client);
    brain = b;
    expect(await b.webAccess()).toEqual({ url: 'http://127.0.0.1:4196', username: 'opencode', password: 'pw' });
    expect(process.env.OPENCODE_SERVER_PASSWORD).not.toBe('pw');
  });

  it('shutdown stops watching but leaves the shared server alone', async () => {
    const client = fakeClient();
    const { brain: b, ensure } = makeBrain(client);
    brain = b;
    await b.ensureServer();
    await b.shutdown();
    expect(b.status.state).not.toBe('ready');
    expect(ensure).toHaveBeenCalledTimes(1); // nothing to stop: no close/stop dependency exists
  });
});

describe('runJob across a failed poll or a replaced server', () => {
  /** A job client: busy for the given polls, then idle with a completed reply. `null` = poll fails. */
  function jobClient(statuses: Array<'busy' | 'idle' | null>) {
    const c: any = fakeClient();
    let i = 0;
    c.session.promptAsync = vi.fn(async () => ({ data: {} }));
    c.session.abort = vi.fn(async () => ({ data: true }));
    c.session.status = vi.fn(async () => {
      const s = statuses[Math.min(i++, statuses.length - 1)];
      if (s === null) throw new Error('fetch failed');
      return { data: s === 'busy' ? { ses_1: { type: 'busy' } } : {} };
    });
    c.session.messages = vi.fn(async () => ({
      data: [{ info: { role: 'assistant', time: { completed: 1 } }, parts: [{ type: 'text', text: 'all done' }] }],
    }));
    return c;
  }

  it('a failed status poll after busy is unknown, not completed', async () => {
    vi.useFakeTimers();
    try {
      const client = jobClient(['busy', null, null, 'idle']);
      const { brain: b } = makeBrain(client);
      brain = b;
      let settled: string | null = null;
      const job = b.runJob('do it', '/proj').then((t) => { settled = t; });
      await vi.advanceTimersByTimeAsync(2100 * 3); // busy, failed, failed
      expect(settled).toBeNull();
      await vi.advanceTimersByTimeAsync(2100);
      await job;
      expect(settled).toBe('all done');
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails after ~30 s of failed polls instead of reporting completion', async () => {
    vi.useFakeTimers();
    try {
      const client = jobClient(['busy', null]);
      const { brain: b } = makeBrain(client);
      brain = b;
      const job = b.runJob('do it', '/proj');
      const caught = job.catch((e: Error) => e);
      await vi.advanceTimersByTimeAsync(40_000);
      const err = await caught;
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/lost contact with the opencode server/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a server replaced mid-job fails the job with a clear reason', async () => {
    vi.useFakeTimers();
    try {
      const client = jobClient(['busy']);
      const ensure = vi
        .fn()
        .mockResolvedValueOnce({ url: 'http://127.0.0.1:4196', password: 'pw', reused: true })
        .mockResolvedValue({ url: 'http://127.0.0.1:4196', password: 'pw', reused: false });
      const { brain: b } = makeBrain(client, { ensure });
      brain = b;
      const caught = b.runJob('do it', '/proj').catch((e: Error) => e);
      await vi.advanceTimersByTimeAsync(2100);
      // What the event watcher does when the stream drops: forget the client so the next
      // ensure reconnects — and here the server had to be restarted (reused: false).
      (b as any).client = null;
      (b as any).serverPromise = null;
      await vi.advanceTimersByTimeAsync(4200);
      const err = await caught;
      expect((err as Error).message).toBe('opencode was upgraded or restarted, so this job was stopped — ask me to continue it');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a reconnect to the SAME server (reused) keeps the job running and polls the new client', async () => {
    vi.useFakeTimers();
    try {
      const first = jobClient(['busy']);
      const second = jobClient(['idle']);
      let n = 0;
      const { brain: b } = makeBrain(first, { makeClient: () => (n++ === 0 ? first : second) as never });
      brain = b;
      const job = b.runJob('do it', '/proj');
      await vi.advanceTimersByTimeAsync(2100);
      (b as any).client = null;
      (b as any).serverPromise = null;
      await vi.advanceTimersByTimeAsync(2100);
      expect(await job).toBe('all done');
      expect(second.session.status).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('leakSweepRoots', () => {
  it('uses the repo root (the directory holding apps/) plus the temp dirs', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-roots-'));
    try {
      fs.mkdirSync(path.join(root, 'apps', 'daemon', 'src', 'brain'), { recursive: true });
      const roots = leakSweepRoots(path.join(root, 'apps', 'daemon', 'src', 'brain'), '/var/tmpx');
      expect(roots).toEqual([root, '/var/tmpx', '/private/tmp']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses the Resources dir of a packaged app', () => {
    const roots = leakSweepRoots('/Applications/Yuri.app/Contents/Resources/daemon/dist', '/t');
    expect(roots).toEqual(['/Applications/Yuri.app/Contents/Resources', '/t', '/private/tmp']);
  });

  it('omits the app root when neither is found', () => {
    expect(leakSweepRoots('/opt/somewhere/dist', '/t')).toEqual(['/t', '/private/tmp']);
  });
});
