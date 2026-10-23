import { readFileSync } from 'node:fs';
import { describe, expect, it, test } from 'vitest';
import { PERMISSION_ACTIONS, isPermissionReply, toPermissionReplied, toPermissionRequest } from './permissions';

describe('isPermissionReply', () => {
  it('accepts only opencode\'s three replies', () => {
    expect(['once', 'always', 'reject'].every(isPermissionReply)).toBe(true);
    expect(isPermissionReply('allow')).toBe(false);
  });
});

describe('PERMISSION_ACTIONS', () => {
  it('labels the kinds the v2 mapper produces', () => {
    expect(PERMISSION_ACTIONS.bash).toBe('wants to run a command');
    expect(PERMISSION_ACTIONS.task).toBe('wants to start a sub-agent');
  });
});

const fx = (n: string) => JSON.parse(readFileSync(new URL(`./__fixtures__/v2/${n}.json`, import.meta.url), 'utf8')).value

describe('toPermissionRequest (v2)', () => {
  test('maps a shell permission.asked to kind bash', () => {
    const r = toPermissionRequest(fx('permission-asked-shell'), 1)!
    expect(r).toMatchObject({
      id: 'per_1628256f1001PEVS4gwzf6nSlk',
      sessionId: 'ses_e9d7deab5ffevK1tVe686WfiTS',
      directory: '/private/tmp/claude-501/oc-spike/work',
      kind: 'bash',
      patterns: ['echo hi'],
      always: ['echo *'],
      target: 'echo hi',
      askedAt: 1792654071537,
    })
  })
  test('edit→edit with file target; mcp passes through with action as target', () => {
    const e = toPermissionRequest(fx('permission-asked-edit'))!
    expect(e).toMatchObject({ kind: 'edit', target: 'note.txt', always: ['*'] })
    const m = toPermissionRequest(fx('permission-asked-mcp'))!
    expect(m).toMatchObject({ kind: 'echo_echo', target: 'echo_echo', patterns: ['*'] })
  })
  test('edit target comes from metadata.files[0].file, not resources[0]', () => {
    const r = toPermissionRequest({ type: 'permission.asked', data: { id: 'p', sessionID: 's', action: 'edit', resources: ['rel.txt'], metadata: { files: [{ file: '/abs/real.txt' }] } } })!
    expect(r.target).toBe('/abs/real.txt')
  })
  test('subagent→task; missing save → []; missing location → ""; now fallback', () => {
    const r = toPermissionRequest({ type: 'permission.asked', data: { id: 'p', sessionID: 's', action: 'subagent', resources: ['x'] } }, 42)!
    expect(r).toMatchObject({ kind: 'task', always: [], directory: '', askedAt: 42 })
  })
  test('rejects other events and malformed data', () => {
    expect(toPermissionRequest({ type: 'session.idle', data: {} })).toBeNull()
    expect(toPermissionRequest({ type: 'permission.asked', data: { id: 'p' } })).toBeNull()
    expect(toPermissionRequest(null)).toBeNull()
  })
})

describe('toPermissionReplied (v2)', () => {
  test('maps to {id: requestID, reply}', () => {
    expect(toPermissionReplied(fx('permission-replied'))).toEqual({ id: 'per_1628256f1001PEVS4gwzf6nSlk', reply: 'once' })
    expect(toPermissionReplied({ type: 'permission.replied', data: {} })).toBeNull()
    expect(toPermissionReplied({ type: 'x' })).toBeNull()
  })
})
