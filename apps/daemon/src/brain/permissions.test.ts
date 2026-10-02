import { describe, expect, it } from 'vitest';
import { isPermissionReply, toPermissionReplied, toPermissionRequest } from './permissions';

// Recorded from opencode 1.18.34: a session in one folder reading a file in another.
const asked = {
  type: 'permission.asked',
  properties: {
    id: 'per_1', sessionID: 'ses_1', permission: 'external_directory',
    patterns: ['/Users/ankur/Projects/project-yuri/*'],
    metadata: { filepath: '/Users/ankur/Projects/project-yuri/package.json', parentDir: '/Users/ankur/Projects/project-yuri' },
    always: ['/Users/ankur/Projects/project-yuri/*'],
    tool: { messageID: 'msg_1', callID: 'call_1' },
  },
};

describe('toPermissionRequest', () => {
  it('reads the current permission.asked shape', () => {
    expect(toPermissionRequest(asked, '/w', 5)).toEqual({
      id: 'per_1', sessionId: 'ses_1', directory: '/w', kind: 'external_directory',
      patterns: ['/Users/ankur/Projects/project-yuri/*'], always: ['/Users/ankur/Projects/project-yuri/*'],
      target: '/Users/ankur/Projects/project-yuri/package.json',
      action: 'wants to access files outside its folder', askedAt: 5,
    });
  });

  it('reads the older permission.updated shape', () => {
    const r = toPermissionRequest({
      type: 'permission.updated',
      properties: { id: 'per_2', sessionID: 'ses_2', type: 'bash', pattern: 'rm -rf build', title: 'Run rm', metadata: { command: 'rm -rf build' }, time: { created: 9 } },
    }, '/w');
    expect(r).toMatchObject({ kind: 'bash', patterns: ['rm -rf build'], target: 'rm -rf build', action: 'wants to run a command', askedAt: 9 });
  });

  it('falls back to opencode\'s title for a kind it does not know', () => {
    const r = toPermissionRequest({ type: 'permission.asked', properties: { id: 'p', sessionID: 's', permission: 'lsp', title: 'Start the language server' } }, '/w');
    expect(r?.action).toBe('Start the language server');
  });

  it('ignores other events and requests it cannot answer', () => {
    expect(toPermissionRequest({ type: 'session.idle', properties: {} }, '/w')).toBeNull();
    expect(toPermissionRequest({ type: 'permission.asked', properties: { sessionID: 's' } }, '/w')).toBeNull();
  });
});

describe('toPermissionReplied / isPermissionReply', () => {
  it('reads which request a reply closed', () => {
    expect(toPermissionReplied({ type: 'permission.replied', properties: { sessionID: 's', requestID: 'per_1', reply: 'reject' } }))
      .toEqual({ id: 'per_1', reply: 'reject' });
    expect(toPermissionReplied({ type: 'permission.asked', properties: {} })).toBeNull();
  });
  it('accepts only opencode\'s three replies', () => {
    expect(['once', 'always', 'reject'].every(isPermissionReply)).toBe(true);
    expect(isPermissionReply('allow')).toBe(false);
  });
});
