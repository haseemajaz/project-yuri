import { describe, it, expect } from 'vitest';
import { matchProject } from './match-project';

const p = (slug: string, name: string, lastActiveAt = 1) => ({ slug, name, rootPath: `/p/${name}`, lastActiveAt });

describe('matchProject', () => {
  const all = [p('project-yuri-abc123', 'project-yuri', 5), p('yuri-code-def456', 'yuri-code', 9), p('api-111111', 'api', 1)];
  it('prefers exact name or slug, then all words contained, then the most recent', () => {
    expect(matchProject('project-yuri', all)?.slug).toBe('project-yuri-abc123');
    expect(matchProject('Project Yuri', all)?.slug).toBe('project-yuri-abc123');
    expect(matchProject('yuri', all)?.slug).toBe('yuri-code-def456');
    expect(matchProject('the api', all)?.slug).toBe('api-111111');
    expect(matchProject('billing', all)).toBeUndefined();
  });
});
