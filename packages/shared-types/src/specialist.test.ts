import { describe, expect, it } from 'vitest';
import { initialsFor, validateSpecialistInput } from './specialist';

describe('initialsFor', () => {
  it.each([['Code reviewer', 'CR'], ['Researcher', 'R'], ['  inbox   helper ', 'IH'], ['a b c', 'AB']])('%s → %s', (n, i) => expect(initialsFor(n)).toBe(i));
});

describe('validateSpecialistInput', () => {
  const good = { name: 'Code reviewer', goodAt: 'Reviews a diff', instructions: 'Review it.', agent: 'claude', model: 'sonnet', effort: 'default', permission: 'readonly', folders: ['/tmp/x'], connectors: [], skills: [] };
  it('accepts a full input and fills initials', () => { const r = validateSpecialistInput(good); expect(r.ok && r.value.initials).toBe('CR'); });
  it('rejects a 41-char name', () => { const r = validateSpecialistInput({ ...good, name: 'x'.repeat(41) }); expect(!r.ok && r.errors.name).toMatch(/40/); });
  it('requires goodAt', () => { const r = validateSpecialistInput({ ...good, goodAt: '' }); expect(!r.ok && r.errors.goodAt).toBeTruthy(); });
  it('rejects a relative folder', () => { const r = validateSpecialistInput({ ...good, folders: ['src'] }); expect(!r.ok && r.errors.folders).toBeTruthy(); });
  it('rejects an unknown permission', () => { const r = validateSpecialistInput({ ...good, permission: 'yolo' }); expect(!r.ok && r.errors.permission).toBeTruthy(); });
});
