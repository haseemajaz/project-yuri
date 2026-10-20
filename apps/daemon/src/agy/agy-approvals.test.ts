import { describe, expect, it } from 'vitest';
import { AgyAlways, createAgyApproveHandler, decisionFor, withAgyJob, type AgyReply } from './agy-approvals';
import { startConnectorEndpoint, type ConnectorEndpoint } from '../connectors/endpoint';

const body = (cmd: string, name = 'run_command') => ({ conversationId: 'c', toolCall: { name, args: { CommandLine: cmd } } });

describe('decisionFor', () => {
  it('maps every reply', () => {
    expect(decisionFor('once')).toEqual({ decision: 'auto_approve' });
    expect(decisionFor('always')).toEqual({ decision: 'auto_approve' });
    expect(decisionFor('reject')).toEqual({ decision: 'deny', reason: 'Denied from Yuri.' });
    expect(decisionFor('timeout')).toEqual({ decision: 'deny', reason: "Yuri didn't get an answer in time." });
    expect(decisionFor('unavailable')).toEqual({ decision: 'deny', reason: "Yuri isn't running." });
    expect(decisionFor('no_window')).toEqual({ decision: 'deny', reason: 'No Yuri window was open to ask.' });
  });
});

describe('AgyAlways', () => {
  it('is per job and cleared by endJob', () => {
    const a = new AgyAlways();
    a.allow('A', 'ls');
    expect(a.has('A', 'ls')).toBe(true);
    expect(a.has('B', 'ls')).toBe(false);
    expect(a.has('A', 'ls -la')).toBe(false);
    a.endJob('A');
    expect(a.has('A', 'ls')).toBe(false);
  });
});

describe('handler', () => {
  const make = (replies: AgyReply[]) => {
    const asked: Array<[string, string]> = [];
    const always = new AgyAlways();
    const h = createAgyApproveHandler({ always, ask: async (j, c) => { asked.push([j, c]); return replies.shift() ?? 'reject'; } });
    return { h, asked, always };
  };

  it('ignores tools other than run_command', async () => {
    const { h, asked } = make(['once']);
    expect(await h('A', body('ls', 'view_file'))).toEqual({});
    expect(await h('A', 'junk')).toEqual({});
    expect(asked).toEqual([]);
  });

  it('always in job A skips the card for A only, until endJob', async () => {
    const { h, asked, always } = make(['always', 'reject', 'once']);
    expect(await h('A', body('rm x'))).toEqual({ decision: 'auto_approve' });
    expect(await h('A', body('rm x'))).toEqual({ decision: 'auto_approve' });
    expect(asked).toHaveLength(1);
    expect(await h('B', body('rm x'))).toEqual({ decision: 'deny', reason: 'Denied from Yuri.' });
    always.endJob('A');
    expect(await h('A', body('rm x'))).toEqual({ decision: 'auto_approve' });
    expect(asked).toHaveLength(3);
  });

  it('once does not remember', async () => {
    const { h, asked } = make(['once', 'once']);
    await h('A', body('ls'));
    await h('A', body('ls'));
    expect(asked).toHaveLength(2);
  });
});

describe('POST /agy/approve', () => {
  let ep: ConnectorEndpoint | null = null;
  const hub = { tools: () => [], searchTools: () => [], callTool: async () => ({ ok: true, text: '' }) };
  const post = (path: string, payload: unknown, token?: string) =>
    fetch(`${ep!.baseUrl}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token ?? ep!.token}` }, body: JSON.stringify(payload) });

  it('401 on a bad bearer, {} for other tools, decision for run_command with the job decoded', async () => {
    const seen: string[] = [];
    const h = createAgyApproveHandler({ always: new AgyAlways(), ask: async (j) => { seen.push(j); return 'once'; } });
    ep = await startConnectorEndpoint(hub, h);
    try {
      expect((await post('/agy/approve?job=a', body('ls'), 'wrong')).status).toBe(401);
      expect(await (await post('/agy/approve?job=a', body('ls', 'view_file'))).json()).toEqual({});
      expect(await (await post('/agy/approve?job=job%2F1', body('ls'))).json()).toEqual({ decision: 'auto_approve' });
      expect(seen).toEqual(['job/1']);
    } finally { await ep.close(); ep = null; }
  });

  it('404 when no handler is wired', async () => {
    ep = await startConnectorEndpoint(hub);
    try { expect((await post('/agy/approve?job=a', body('ls'))).status).toBe(404); } finally { await ep.close(); ep = null; }
  });
});

describe('user-denied tracking', () => {
  it('is set only by a raised card answered no / timed out, per job, and cleared by endJob', async () => {
    const always = new AgyAlways();
    const replies: AgyReply[] = ['no_window', 'once', 'reject'];
    const h = createAgyApproveHandler({ always, ask: async () => replies.shift()! });
    await h('A', body('ls'));
    expect(always.userDenied('A')).toBe(false); // no window: no card was raised
    await h('A', body('ls'));
    expect(always.userDenied('A')).toBe(false);
    await h('A', body('ls'));
    expect(always.userDenied('A')).toBe(true);
    expect(always.userDenied('B')).toBe(false);
    always.endJob('A');
    expect(always.userDenied('A')).toBe(false);
  });
});

describe('withAgyJob', () => {
  const req = { id: 'yuri-conn-1', directory: '', kind: 'agent_shell' };
  it('carries job and directory like the other approval cards', () => {
    expect(withAgyJob(req, { id: 'job_1', task: 'fix it', cwd: '/w/p' })).toEqual({
      ...req, directory: '/w/p', job: { id: 'job_1', agent: 'antigravity', task: 'fix it' },
    });
  });
  it('leaves the request alone for an unknown job', () => {
    expect(withAgyJob(req, undefined)).toBe(req);
  });
});
