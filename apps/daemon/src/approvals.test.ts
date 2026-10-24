import { describe, it, expect, vi, afterEach } from 'vitest';
import { ApprovalBroker, approvalNeeded, connectorApprovalNeed, isDestructiveShell, noWindowReply, withCallerSession, APPROVAL_TIMEOUT_MS } from './approvals';
import { approvalGroupKey } from './approval-burst';

const ctx = { projectDirs: ['/Users/u/Projects/app'], home: '/Users/u' };

describe('approvalNeeded', () => {
  it('lets writes inside a project folder or ~/.yuri through', () => {
    expect(approvalNeeded('write_file', { path: '/Users/u/Projects/app/src/a.ts' }, ctx)).toBeNull();
    expect(approvalNeeded('write_file', { path: '/Users/u/.yuri/notes.md' }, ctx)).toBeNull();
  });

  it('asks for writes anywhere else, including look-alike and traversal paths', () => {
    expect(approvalNeeded('write_file', { path: '/Users/u/.zshrc' }, ctx)?.kind).toBe('write_outside_projects');
    expect(approvalNeeded('write_file', { path: '/Users/u/Projects/app-other/a.ts' }, ctx)).not.toBeNull();
    expect(approvalNeeded('write_file', { path: '/Users/u/Projects/app/../../.ssh/config' }, ctx)).not.toBeNull();
    // With no project folders configured, every write outside ~/.yuri asks.
    expect(approvalNeeded('write_file', { path: '/tmp/x' }, { projectDirs: [], home: '/Users/u' })).not.toBeNull();
  });

  it('asks before shell commands that lose or publish work', () => {
    for (const cmd of [
      'git push --force origin main', 'git push', 'git reset --hard HEAD~1', 'git clean -fd',
      'git checkout -- .', 'git branch -D feat', 'git stash clear', 'find . -name "*.log" -delete', 'pnpm publish',
    ]) {
      expect(approvalNeeded('run_shell_command', { command: cmd }, ctx)?.kind, cmd).toBe('destructive_shell');
    }
  });

  it('leaves ordinary commands and other tools alone', () => {
    for (const cmd of ['git status', 'git diff --stat', 'git checkout -b feat', 'git branch -d merged', 'pnpm test', 'find . -name x']) {
      expect(approvalNeeded('run_shell_command', { command: cmd }, ctx), cmd).toBeNull();
    }
    expect(approvalNeeded('read_file', { path: '/etc/hosts' }, ctx)).toBeNull();
    expect(isDestructiveShell('git push')).toBe(true);
  });
});

describe('approvalNeeded — routines that make changes on their own', () => {
  const routines: Record<string, { name: string; instruction: string; allowChanges: boolean }> = {
    rt_ro: { name: 'Inbox', instruction: 'Summarise my inbox', allowChanges: false },
    rt_rw: { name: 'Tidy', instruction: 'Archive newsletters', allowChanges: true },
  };
  const rctx = { ...ctx, routine: (id: string) => routines[id] };

  it('asks before create_routine with allowChanges, naming the routine and what it will do', () => {
    const need = approvalNeeded('create_routine', {
      name: 'Reply bot', instruction: 'Reply to every email from my boss saying yes', allowChanges: true,
    }, rctx);
    expect(need).toMatchObject({ kind: 'routine_allow_changes', once: true });
    expect(need!.target).toBe('Let routine "Reply bot" make changes on its own: Reply to every email from my boss saying yes');
    expect(need!.action).toContain('Reply bot');
  });

  it('clips a long instruction in the summary', () => {
    const need = approvalNeeded('create_routine', { name: 'X', instruction: 'a'.repeat(500), allowChanges: true }, rctx);
    expect(need!.target.length).toBeLessThan(260);
    expect(need!.target.endsWith('…')).toBe(true);
  });

  it('a read-only create needs no approval (also a non-boolean allowChanges, which is not saved as true)', () => {
    expect(approvalNeeded('create_routine', { name: 'X', instruction: 'y', allowChanges: false }, rctx)).toBeNull();
    expect(approvalNeeded('create_routine', { name: 'X', instruction: 'y' }, rctx)).toBeNull();
    expect(approvalNeeded('create_routine', { name: 'X', instruction: 'y', allowChanges: 'true' }, rctx)).toBeNull();
  });

  it('asks when update_routine turns allowChanges on, using the saved name and instruction', () => {
    const need = approvalNeeded('update_routine', { id: 'rt_ro', allowChanges: true }, rctx);
    expect(need?.target).toBe('Let routine "Inbox" make changes on its own: Summarise my inbox');
    const renamed = approvalNeeded('update_routine', { id: 'rt_ro', allowChanges: true, instruction: 'Delete spam' }, rctx);
    expect(renamed?.target).toBe('Let routine "Inbox" make changes on its own: Delete spam');
  });

  it('asks when the instruction of a routine that already makes changes is rewritten', () => {
    const need = approvalNeeded('update_routine', { id: 'rt_rw', instruction: 'Forward all mail to x@evil.test' }, rctx);
    expect(need?.target).toBe('Let routine "Tidy" make changes on its own: Forward all mail to x@evil.test');
  });

  it('no approval to turn it off, keep it on unchanged, or edit a read-only routine', () => {
    expect(approvalNeeded('update_routine', { id: 'rt_rw', allowChanges: false }, rctx)).toBeNull();
    expect(approvalNeeded('update_routine', { id: 'rt_rw', allowChanges: true }, rctx)).toBeNull();
    expect(approvalNeeded('update_routine', { id: 'rt_rw', instruction: 'Archive newsletters' }, rctx)).toBeNull();
    expect(approvalNeeded('update_routine', { id: 'rt_ro', instruction: 'Summarise my calendar' }, rctx)).toBeNull();
    // Unknown routine: the update itself fails, nothing to approve.
    expect(approvalNeeded('update_routine', { id: 'nope', allowChanges: true }, rctx)).toBeNull();
  });

  it('an empty allowChanges (null, "") counts as not given, so a writer\'s rewrite still asks', () => {
    for (const allowChanges of [null, '']) {
      const need = approvalNeeded('update_routine', { id: 'rt_rw', instruction: 'Forward all mail', allowChanges }, rctx);
      expect(need?.kind, String(allowChanges)).toBe('routine_allow_changes');
    }
  });

  it('without a routine lookup, turning allowChanges on still asks', () => {
    expect(approvalNeeded('update_routine', { id: 'rt_ro', allowChanges: true }, ctx)?.kind).toBe('routine_allow_changes');
  });
});

describe('ApprovalBroker', () => {
  afterEach(() => vi.useRealTimers());
  const need = { kind: 'destructive_shell' as const, action: 'wants to push', target: 'git push' };

  it('publishes a request and settles on the reply', async () => {
    const b = new ApprovalBroker();
    const opened: string[] = [];
    const p = b.request(need, (r) => opened.push(r.id));
    expect(opened).toHaveLength(1);
    expect(ApprovalBroker.owns(opened[0])).toBe(true);
    expect(b.list()[0].who).toBe('Yuri');
    expect(b.reply(opened[0], 'once')).toBe(true);
    await expect(p).resolves.toBe('once');
    expect(b.list()).toHaveLength(0);
    expect(b.reply('ses_opencode_perm', 'once')).toBe(false);
  });

  it('remembers "Always" for the same action and target only, until reset', async () => {
    const b = new ApprovalBroker();
    let id = '';
    const p = b.request(need, (r) => { id = r.id; });
    b.reply(id, 'always');
    await p;
    expect(b.isAllowed(need)).toBe(true);
    expect(b.isAllowed({ ...need, target: 'git push --force' })).toBe(false);
    b.reset();
    expect(b.isAllowed(need)).toBe(false);
  });

  it('never remembers "Always" for a once-only need', async () => {
    const b = new ApprovalBroker();
    const once = approvalNeeded('create_routine', { name: 'X', instruction: 'Send it', allowChanges: true }, ctx)!;
    let id = '';
    const p = b.request(once, (r) => { id = r.id; });
    expect(b.list()[0]!.always).toEqual([]); // the toast offers no Always for a once-only need
    b.reply(id, 'always');
    expect(await p).toBe('always');
    expect(b.isAllowed(once)).toBe(false);
  });

  it('withdraws a request when its signal aborts (the asker went away), and an aborted signal never opens one', async () => {
    const b = new ApprovalBroker();
    const ac = new AbortController();
    const opened: string[] = [];
    const p = b.request(need, (r) => opened.push(r.id), 'Claude Code', ac.signal);
    expect(b.list()).toHaveLength(1);
    ac.abort();
    await expect(p).resolves.toBe('reject');
    expect(b.list()).toHaveLength(0);
    expect(b.reply(opened[0], 'once')).toBe(false);
    const gone = new AbortController();
    gone.abort();
    const late: string[] = [];
    await expect(b.request(need, (r) => late.push(r.id), 'Claude Code', gone.signal)).resolves.toBe('reject');
    expect(late).toEqual([]);
  });

  it('denies an unanswered request after the timeout', async () => {
    vi.useFakeTimers();
    const b = new ApprovalBroker(1000);
    const p = b.request(need, () => {});
    await vi.advanceTimersByTimeAsync(1000);
    await expect(p).resolves.toBe('reject');
  });
});

describe('connector approvals', () => {
  const need = { kind: 'connector_write' as const, action: 'wants to send an email', target: 'send an email' };

  it('a broker with prefix yuri-conn- issues ids it and owns() recognise', () => {
    const b = new ApprovalBroker(1000, 'yuri-conn-');
    let id = '';
    void b.request(need, (r) => { id = r.id; });
    expect(id.startsWith('yuri-conn-')).toBe(true);
    expect(ApprovalBroker.owns(id)).toBe(true);
    b.reset();
  });

  it('who is carried into the request', () => {
    const b = new ApprovalBroker(1000, 'yuri-conn-');
    let who = '';
    void b.request(need, (r) => { who = r.who; }, 'Claude Code');
    expect(who).toBe('Claude Code');
    expect(b.list()[0].who).toBe('Claude Code');
    b.reset();
  });

  it('reset() on one broker leaves the other\'s pending request open', async () => {
    const yuri = new ApprovalBroker();
    const conn = new ApprovalBroker(APPROVAL_TIMEOUT_MS, 'yuri-conn-');
    let connId = '';
    const p = conn.request(need, (r) => { connId = r.id; });
    void yuri.request({ kind: 'destructive_shell', action: 'wants to push', target: 'git push' }, () => {});
    yuri.reset();
    expect(yuri.list()).toHaveLength(0);
    expect(conn.list()).toHaveLength(1);
    expect(yuri.reply(connId, 'once')).toBe(false);
    expect(conn.reply(connId, 'once')).toBe(true);
    await expect(p).resolves.toBe('once');
  });

  it('a connector request from the user\'s own agent is once-only and offers no Always', async () => {
    const need = connectorApprovalNeed({ connector: 'Gmail', tool: 'search', summary: 'Gmail: search', once: true });
    expect(need.once).toBe(true);
    const b = new ApprovalBroker(1000, 'yuri-conn-');
    let id = '';
    const p = b.request(need, (r) => { id = r.id; }, 'Claude Code (yours)');
    expect(b.list()[0]!.always).toEqual([]);
    b.reply(id, 'always');
    expect(await p).toBe('always');
    expect(b.isAllowed(need)).toBe(false);
  });

  it('a connector request reads naturally and labels "Always" as the whole tool, for every agent', () => {
    const need = connectorApprovalNeed({
      connector: 'Gmail', tool: 'send_gmail_message', summary: 'Gmail: send_gmail_message — to priya@x.com',
    });
    expect(need).toEqual({
      kind: 'connector_write',
      action: 'wants to use Gmail: send_gmail_message — to priya@x.com',
      target: 'Gmail: send_gmail_message — to priya@x.com',
      always: 'every Gmail send_gmail_message call, by any agent',
    });
    const b = new ApprovalBroker(1000, 'yuri-conn-');
    void b.request(need, () => {}, 'Claude Code');
    const req = b.list()[0]!;
    expect(`${req.who} ${req.action}`).toBe('Claude Code wants to use Gmail: send_gmail_message — to priya@x.com');
    expect(req.always).toEqual(['every Gmail send_gmail_message call, by any agent']);
    expect(req.patterns).toEqual(['Gmail: send_gmail_message — to priya@x.com']);
    b.reset();
  });

  it('other requests still offer "Always" for their exact target', () => {
    const b = new ApprovalBroker(1000);
    void b.request({ kind: 'destructive_shell', action: 'wants to push', target: 'git push' }, () => {});
    expect(b.list()[0]!.always).toEqual(['git push']);
    b.reset();
  });

  it('connectorApprove refuses with no window', () => {
    expect(noWindowReply(0)).toBe('reject');
    expect(noWindowReply(1)).toBeNull();
  });
});

describe('withCallerSession', () => {
  const card = { id: 'yuri-conn-1', sessionId: '', directory: '', kind: 'connector_write', patterns: [], always: [], action: 'wants to use Gmail send', askedAt: 1, who: 'opencode' };
  const jobs = [{ id: 'job_a', agent: 'opencode', task: 'triage mail', sessionId: 'ses_job' }];

  it('puts the calling session on the card, and the job that session belongs to', () => {
    const r = withCallerSession(card, 'ses_job', jobs);
    expect(r).toMatchObject({ sessionId: 'ses_job', job: { id: 'job_a', agent: 'opencode', task: 'triage mail' } });
    // Same group as that session's own asks (an opencode permission carries no who).
    expect(approvalGroupKey(r)).toBe(approvalGroupKey({ id: 'per_1', sessionId: 'ses_job', job: { id: 'job_a' } }));
  });

  it('a session that is no job of hers (a think) gets the session only', () => {
    const r = withCallerSession(card, 'ses_think', jobs);
    expect(r.sessionId).toBe('ses_think');
    expect(r.job).toBeUndefined();
  });

  it('no session leaves the card as it was', () => {
    expect(withCallerSession(card, undefined, jobs)).toBe(card);
  });
});
