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
  const markSeen = vi.fn(() => 1234); const broadcastPolicy = vi.fn();
  return { svc, history, messages, reply, decisions, markSeen, broadcastPolicy };
}

describe('handleSpecialistMessage', () => {
  it('exposes the planned message types', () => { expect([...SPECIALIST_TYPES]).toEqual(['get_specialists','get_specialist_imports','dismiss_specialist_import','create_specialist','update_specialist','delete_specialist','set_specialist_enabled','undo_specialist_change','get_specialist_history','get_specialist_decisions','set_decision_verdict','delete_specialist_rule','mark_decisions_seen']); });
  it('policy snapshot includes rules and the decisions seen watermark', () => {
    const x = setup();
    expect(specialistPolicyMessage(x.decisions, 1234)).toEqual({ type: 'specialist_policy', rules: [{ id: 'rule1' }], decisionsSeenAt: 1234 });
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
  it('deleting a rule broadcasts policy and marking decisions seen saves a watermark', async () => {
    const x = setup();
    await handleSpecialistMessage(x.svc, x.history, { type: 'delete_specialist_rule', requestId: 'x', id: 'rule1' }, x.reply, x);
    expect(x.decisions.deleteRule).toHaveBeenCalledWith('rule1'); expect(x.broadcastPolicy).toHaveBeenCalled();
    await handleSpecialistMessage(x.svc, x.history, { type: 'mark_decisions_seen' }, x.reply, x);
    expect(x.markSeen).toHaveBeenCalled();
  });
});
