import { describe, expect, it } from 'vitest';
import type { Specialist } from '@yuri/shared-types';
import { matchSpecialistName, namedInTask, rosterBlock } from './roster';

function specialist(name: string, goodAt = 'Reviews code'): Specialist {
  return {
    id: name, name, initials: name.slice(0, 2).toUpperCase(), goodAt, instructions: 'Do the work.',
    agent: 'claude', model: 'sonnet', effort: 'default', permission: 'readonly',
    folders: ['/work'], connectors: [], skills: [], color: 'teal', enabled: true, source: null,
    createdAt: 1, updatedAt: 1, changedBy: 'user',
  };
}

describe('specialist roster', () => {
  it('rosterBlock lists enabled specialists, one line each, capped at 12', () => {
    const block = rosterBlock(Array.from({ length: 15 }, (_, i) => specialist(`Specialist ${i}`, 'x'.repeat(300))));
    const lines = block.split('\n');
    expect(lines).toHaveLength(12);
    expect(lines.slice(1, -1)).toHaveLength(10);
    expect(lines.every((line) => line.length <= 200)).toBe(true);
    expect(lines.at(-1)).toContain('Pick the one whose line fits');
  });

  it('rosterBlock returns empty for an empty roster', () => {
    expect(rosterBlock([])).toBe('');
  });

  it('matchSpecialistName drops a leading "the" and ignores case', () => {
    expect(matchSpecialistName('THE CODE REVIEWER', [specialist('Code reviewer')])?.name).toBe('Code reviewer');
  });

  it('namedInTask finds an ask but not a bare mention', () => {
    const list = [specialist('Researcher')];
    expect(namedInTask('Ask the researcher to look up X', list)?.name).toBe('Researcher');
    expect(namedInTask('The researcher is available', list)).toBeNull();
  });
});
