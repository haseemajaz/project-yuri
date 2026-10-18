import { describe, it, expect, vi, afterEach } from 'vitest';
import { ApprovalBroker, approvalNeeded, connectorApprovalNeed, isDestructiveShell, noWindowReply, APPROVAL_TIMEOUT_MS } from './approvals';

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
