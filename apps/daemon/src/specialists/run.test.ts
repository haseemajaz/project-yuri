import { describe, expect, it } from 'vitest';
import { resolveSpecialistCwd, roleBlock, toSpecialistRun } from './run';
import type { Specialist } from '@yuri/shared-types';

const specialist: Specialist = {
  id: 'sp_1', name: 'Code reviewer', initials: 'CR', goodAt: 'Reviews diffs', instructions: 'Be careful.',
  agent: 'claude', model: 'sonnet', effort: 'high', permission: 'ask', folders: ['/a'], connectors: ['mail'], skills: ['review'],
  color: 'teal', enabled: true, source: null, createdAt: 1, updatedAt: 1, changedBy: 'user',
};

describe('specialist run helpers', () => {
  it('converts permission to the run profile', () => {
    expect(toSpecialistRun(specialist).profile).toBe('routine-allow');
    expect(toSpecialistRun({ ...specialist, permission: 'readonly' }).profile).toBe('readonly');
    expect(toSpecialistRun({ ...specialist, permission: 'edits' }).profile).toBe('routine-allow');
  });
  it('resolveSpecialistCwd keeps a requested folder inside', () => {
    expect(resolveSpecialistCwd({ name: specialist.name, folders: ['/a'] }, '/a/src', '/ws')).toEqual({ ok: true, cwd: '/a/src' });
  });
  it('resolveSpecialistCwd falls back to the first folder, else the workspace', () => {
    expect(resolveSpecialistCwd({ name: specialist.name, folders: ['/a', '/b'] }, undefined, '/ws')).toEqual({ ok: true, cwd: '/a' });
    expect(resolveSpecialistCwd({ name: specialist.name, folders: [] }, undefined, '/ws')).toEqual({ ok: true, cwd: '/ws' });
  });
  it("folder outside the specialist's folders is refused", () => {
    expect(resolveSpecialistCwd({ name: specialist.name, folders: ['/a'] }, '/b', '/ws')).toEqual({ ok: false, error: expect.stringContaining('/a') });
  });
  it('roleBlock omits the skills line when empty', () => {
    expect(roleBlock({ name: 'Researcher', instructions: 'Find sources.', skills: [] })).toBe('## Your role: Researcher\nFind sources.');
  });
});
