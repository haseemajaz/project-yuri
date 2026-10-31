import { describe, expect, it, vi } from 'vitest';
import { handleSpecialistMessage, SPECIALIST_TYPES, specialistPolicyMessage } from './ws-contract';

function setup() {
  const svc: any = {
    list: vi.fn(() => []), changedByYuri: vi.fn(() => []),
    create: vi.fn(async () => ({ ok: false, errors: { name: 'invalid' } })),
    update: vi.fn(async () => ({ ok: true, specialist: { id: 'sp_1' } })),
    remove: vi.fn(() => true), setEnabled: vi.fn(() => true), undo: vi.fn(() => ({ ok: true, specialist: null })),
  };
  const history = vi.fn(() => ({ rows: [], hasMore: false }));
  const messages: any[] = [];
  const reply = (message: object) => messages.push(message);
  const decisions: any = {
    page: vi.fn(() => ({ rows: [{ id: 'd1' }], hasMore: true })), get: vi.fn((id: string) => id === 'hard' ? { id, kind: 'shell', target: 'rm -rf /', reasonType: 'hard_line' } : { id, kind: 'shell', target: 'git status', reasonType: 'brain' }),
    setVerdict: vi.fn((id: string, verdict: string) => ({ id, verdict })), addRule: vi.fn((rule: any) => ({ ...rule, id: 'rule1' })),
    rules: vi.fn(() => [{ id: 'rule1' }]), deleteRule: vi.fn(() => true),
  };
  const markSeen = vi.fn(() => 1234); const broadcastPolicy = vi.fn(); const markChangesSeen = vi.fn();
  return { svc, history, messages, reply, decisions, markSeen, broadcastPolicy, markChangesSeen };
}

describe('handleSpecialistMessage', () => {
  it('exposes the planned message types', () => { expect([...SPECIALIST_TYPES]).toEqual(['get_specialists','get_specialist_imports','dismiss_specialist_import','create_specialist','update_specialist','delete_specialist','set_specialist_enabled','undo_specialist_change','get_specialist_history','get_specialist_decisions','set_decision_verdict','delete_specialist_rule','mark_decisions_seen','mark_specialist_changes_seen','add_specialist_rule','update_specialist_rule','set_default_rule']); });
  it('policy snapshot includes rules and the decisions seen watermark', () => {
    const x = setup();
    const msg = specialistPolicyMessage(x.decisions, 1234);
    expect(msg).toMatchObject({ type: 'specialist_policy', rules: [{ id: 'rule1' }], decisionsSeenAt: 1234 });
    // The built-in hard lines and shipped defaults ride along for Team → Rules (read-only there).
    expect(msg.builtins.hardLines.length).toBeGreaterThan(0);
    expect(msg.builtins.defaults).toContainEqual({ key: 'default:shell:git status', kind: 'shell', pattern: 'git status', decision: 'allow', editorsOnly: false, enabled: true });
    expect(msg.builtins.defaults).toContainEqual({ key: 'default:shell:pnpm test', kind: 'shell', pattern: 'pnpm test', decision: 'allow', editorsOnly: true, enabled: true });
  });
  describe('hand-written rules', () => {
    const svcWith = (x: ReturnType<typeof setup>) => { x.svc.get = vi.fn((id: string) => (id === 'sp_a' ? { id } : undefined)); return x; };

    it('adds a checked rule as user_edit, scoped to a specialist', async () => {
      const x = svcWith(setup());
      await handleSpecialistMessage(x.svc, x.history, { type: 'add_specialist_rule', requestId: 'a', rule: { kind: 'shell', pattern: '  pnpm test:e2e ', decision: 'allow', specialistId: 'sp_a' } }, x.reply, { ...x, home: '/Users/u' });
      expect(x.decisions.addRule).toHaveBeenCalledWith({ kind: 'shell', pattern: 'pnpm test:e2e', decision: 'allow', specialistId: 'sp_a', source: 'user_edit' });
      expect(x.broadcastPolicy).toHaveBeenCalled();
    });

    it.each([
      [{ kind: 'shell', pattern: 'pnpm test && rm -rf x', decision: 'allow' }, /one simple command/],
      [{ kind: 'shell', pattern: 'grep x . > out.txt', decision: 'allow' }, /always asks/],
      [{ kind: 'edit', pattern: '/', decision: 'allow' }, /too broad/],
      [{ kind: 'edit', pattern: '~', decision: 'allow' }, /too broad/],
      [{ kind: 'read', pattern: 'docs', decision: 'allow' }, /full folder path/],
      [{ kind: 'connector', pattern: '*', decision: 'allow' }, /tool name/],
      [{ kind: 'guidance', pattern: 'x'.repeat(301), decision: 'deny' }, /300/],
      [{ kind: 'shell', pattern: 'pnpm test', decision: 'allow', specialistId: 'sp_gone' }, /no longer exists/],
    ])('refuses %j', async (rule, error) => {
      const x = svcWith(setup());
      await handleSpecialistMessage(x.svc, x.history, { type: 'add_specialist_rule', requestId: 'a', rule }, x.reply, { ...x, home: '/Users/u' });
      expect(x.decisions.addRule).not.toHaveBeenCalled();
      expect(x.messages.at(-1)).toMatchObject({ ok: false, errors: { rule: expect.stringMatching(error) } });
    });

    it('edits a rule through the same checks, keeping its kind', async () => {
      const x = svcWith(setup());
      x.decisions.rules.mockReturnValue([{ id: 'r1', kind: 'edit', pattern: '/Users/u/p/docs', decision: 'deny', source: 'user_verdict', createdAt: 1, specialistId: null }]);
      x.decisions.updateRule = vi.fn((id: string, patch: any) => ({ id, ...patch }));
      await handleSpecialistMessage(x.svc, x.history, { type: 'update_specialist_rule', requestId: 'u', id: 'r1', patch: { pattern: '~/p/notes', specialistId: 'sp_a', kind: 'shell' } }, x.reply, { ...x, home: '/Users/u' });
      expect(x.decisions.updateRule).toHaveBeenCalledWith('r1', { pattern: '/Users/u/p/notes', decision: 'deny', specialistId: 'sp_a' });
    });
  });
  it('returns false for other types', async () => { const x = setup(); expect(await handleSpecialistMessage(x.svc, x.history, { type: 'audio' }, x.reply)).toBe(false); });
  it('create_specialist answers specialist_op_result with errors on bad input', async () => {
    const x = setup(); expect(await handleSpecialistMessage(x.svc, x.history, { type: 'create_specialist', requestId: 'r1', input: {} }, x.reply)).toBe(true);
    expect(x.messages[0]).toEqual({ type: 'specialist_op_result', requestId: 'r1', ok: false, errors: { name: 'invalid' } });
  });
  it('get_specialist_history clamps limit to 200 and echoes requestId', async () => {
    const x = setup(); await handleSpecialistMessage(x.svc, x.history, { type: 'get_specialist_history', requestId: 'h1', limit: 900 }, x.reply);
    expect(x.history).toHaveBeenCalledWith({ limit: 200 }); expect(x.messages[0]).toMatchObject({ type: 'specialist_history', requestId: 'h1', rows: [], hasMore: false });
  });
  it('undo_specialist_change answers ok and passes the versionId', async () => {
    const x = setup(); await handleSpecialistMessage(x.svc, x.history, { type: 'undo_specialist_change', requestId: 'u1', versionId: 'spv_1' }, x.reply);
    expect(x.svc.undo).toHaveBeenCalledWith('spv_1'); expect(x.messages[0]).toMatchObject({ type: 'specialist_op_result', requestId: 'u1', ok: true });
  });
  it('decision paging clamps and echoes request', async () => {
    const x = setup();
    await handleSpecialistMessage(x.svc, x.history, { type: 'get_specialist_decisions', requestId: 'd', limit: 999, specialistId: 'sp1', before: 7 }, x.reply, x);
    expect(x.decisions.page).toHaveBeenCalledWith({ specialistId: 'sp1', before: 7, limit: 200 });
    expect(x.messages[0]).toMatchObject({ type: 'specialist_decisions', requestId: 'd', rows: [{ id: 'd1' }], hasMore: true, request: { specialistId: 'sp1', before: 7, limit: 200 } });
  });
  it('verdict creates a rule and marks the row', async () => {
    const x = setup();
    await handleSpecialistMessage(x.svc, x.history, { type: 'set_decision_verdict', requestId: 'v', id: 'd1', verdict: 'always_fine' }, x.reply, x);
    expect(x.decisions.addRule).toHaveBeenCalledWith({ kind: 'shell', pattern: 'git status', decision: 'allow', source: 'user_verdict' });
    expect(x.decisions.setVerdict).toHaveBeenCalledWith('d1', 'always_fine');
    expect(x.broadcastPolicy).toHaveBeenCalled();
  });
  it('an import keeps its source file, and a reviewed update saves the new hash', async () => {
    const x = setup();
    const offer = { kind: 'claude', path: '/u/.claude/agents/a.md', sha256: 'abc' };
    const imports = { offers: () => [offer], dismiss: vi.fn() } as any;
    x.svc.create.mockResolvedValue({ ok: true, specialist: { id: 'sp_new' } });
    await handleSpecialistMessage(x.svc, x.history, { type: 'create_specialist', requestId: 'c', input: { name: 'A', source: { path: offer.path, sha256: 'abc' } } }, x.reply, x, imports);
    expect(x.svc.create.mock.calls[0][3]).toMatchObject({ kind: 'claude', path: offer.path, sha256: 'abc' });
    await handleSpecialistMessage(x.svc, x.history, { type: 'update_specialist', requestId: 'u', id: 'sp_1', patch: {}, source: { path: offer.path, sha256: 'abc' } }, x.reply, x, imports);
    expect(x.svc.update.mock.calls[0][4]).toMatchObject({ path: offer.path, sha256: 'abc' });
    await handleSpecialistMessage(x.svc, x.history, { type: 'update_specialist', requestId: 'u2', id: 'sp_1', patch: {}, source: { path: offer.path, sha256: 'forged' } }, x.reply, x, imports);
    expect(x.svc.update.mock.calls[1][4]).toBeUndefined();
  });
  it('a decision takes one verdict; the changed row goes back to every window', async () => {
    const x = setup(); const broadcastDecision = vi.fn();
    await handleSpecialistMessage(x.svc, x.history, { type: 'set_decision_verdict', requestId: 'v', id: 'd1', verdict: 'wrong' }, x.reply, { ...x, broadcastDecision });
    expect(broadcastDecision).toHaveBeenCalledWith({ id: 'd1', verdict: 'wrong' });
    x.decisions.get.mockReturnValue({ id: 'd1', kind: 'shell', target: 'git status', reasonType: 'brain', verdict: 'wrong' });
    x.decisions.addRule.mockClear();
    await handleSpecialistMessage(x.svc, x.history, { type: 'set_decision_verdict', requestId: 'v2', id: 'd1', verdict: 'always_fine' }, x.reply, x);
    expect(x.decisions.addRule).not.toHaveBeenCalled();
    expect(x.messages.at(-1)).toMatchObject({ ok: false, errors: { verdict: 'You already answered that one.' } });
  });
  it('a newer verdict on the same pattern replaces the older rule', async () => {
    const x = setup();
    x.decisions.rules.mockReturnValue([{ id: 'old', kind: 'shell', pattern: 'git status', decision: 'deny', source: 'user_verdict' }, { id: 'keep', kind: 'shell', pattern: 'git diff', decision: 'deny', source: 'user_verdict' }]);
    await handleSpecialistMessage(x.svc, x.history, { type: 'set_decision_verdict', id: 'd1', verdict: 'always_fine' }, x.reply, x);
    expect(x.decisions.deleteRule).toHaveBeenCalledWith('old');
    expect(x.decisions.deleteRule).not.toHaveBeenCalledWith('keep');
  });
  it.each([
    ['shell', 'git status && rm -rf build'],
    ['shell', `grep ${'x'.repeat(130)}`],
    ['edit', 'Edit'],
    ['read', '/a.ts'],
  ])('refuses a verdict that would make a too-broad rule (%s %s)', async (kind, target) => {
    const x = setup(); x.decisions.get.mockReturnValue({ id: 'd1', kind, target, reasonType: 'brain', verdict: null });
    await handleSpecialistMessage(x.svc, x.history, { type: 'set_decision_verdict', id: 'd1', verdict: 'always_fine' }, x.reply, x);
    expect(x.decisions.addRule).not.toHaveBeenCalled();
    expect(x.decisions.setVerdict).not.toHaveBeenCalled();
  });
  it('edit verdict scopes the policy to that path directory', async () => {
    const x = setup(); x.decisions.get.mockReturnValue({ id: 'd1', kind: 'edit', target: '/repo/src/a.ts', reasonType: 'brain' });
    await handleSpecialistMessage(x.svc, x.history, { type: 'set_decision_verdict', id: 'd1', verdict: 'wrong' }, x.reply, x);
    expect(x.decisions.addRule).toHaveBeenCalledWith({ kind: 'edit', pattern: '/repo/src', decision: 'deny', source: 'user_verdict' });
  });
  it('verdict on a hard-line row is refused', async () => {
    const x = setup();
    await handleSpecialistMessage(x.svc, x.history, { type: 'set_decision_verdict', requestId: 'v', id: 'hard', verdict: 'always_fine' }, x.reply, x);
    expect(x.messages[0]).toEqual({ type: 'specialist_op_result', requestId: 'v', ok: false, errors: { verdict: 'That one is always yours to decide.' } });
    expect(x.decisions.addRule).not.toHaveBeenCalled();
  });
  it('deleting a rule broadcasts policy and marking decisions seen saves a watermark and re-broadcasts policy', async () => {
    const x = setup();
    await handleSpecialistMessage(x.svc, x.history, { type: 'delete_specialist_rule', requestId: 'x', id: 'rule1' }, x.reply, x);
    expect(x.decisions.deleteRule).toHaveBeenCalledWith('rule1'); expect(x.broadcastPolicy).toHaveBeenCalled();
    await handleSpecialistMessage(x.svc, x.history, { type: 'mark_decisions_seen' }, x.reply, x);
    expect(x.markSeen).toHaveBeenCalled();
    expect(x.broadcastPolicy).toHaveBeenCalledTimes(2);
  });
  it('mark_specialist_changes_seen calls the markChangesSeen dep', async () => {
    const x = setup();
    await handleSpecialistMessage(x.svc, x.history, { type: 'mark_specialist_changes_seen' }, x.reply, x);
    expect(x.markChangesSeen).toHaveBeenCalled();
  });
});

describe('built-in rules in the rules system', () => {
  it('shows a switched-off default as off, and only defaults can be switched', async () => {
    const decisions: any = { rules: vi.fn(() => []) };
    const msg = specialistPolicyMessage(decisions, undefined, new Set(['default:shell:git log']));
    expect(msg.builtins.defaults.find((d) => d.key === 'default:shell:git log')?.enabled).toBe(false);
    expect(msg.builtins.defaults.find((d) => d.key === 'default:shell:git status')?.enabled).toBe(true);
    const setDefaultEnabled = vi.fn(); const broadcastPolicy = vi.fn(); const messages: any[] = [];
    const deps: any = { decisions, markSeen: vi.fn(), broadcastPolicy, setDefaultEnabled };
    await handleSpecialistMessage({} as any, vi.fn() as any, { type: 'set_default_rule', requestId: 's', key: 'default:shell:git log', enabled: false }, (m) => messages.push(m), deps);
    expect(setDefaultEnabled).toHaveBeenCalledWith('default:shell:git log', false);
    expect(broadcastPolicy).toHaveBeenCalled();
    await handleSpecialistMessage({} as any, vi.fn() as any, { type: 'set_default_rule', requestId: 't', key: 'hard:rm', enabled: false }, (m) => messages.push(m), deps);
    expect(setDefaultEnabled).toHaveBeenCalledTimes(1);
    expect(messages.at(-1)).toMatchObject({ ok: false });
  });
});
