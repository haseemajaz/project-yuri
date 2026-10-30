import { describe, expect, it } from 'vitest';
import { changedOnDisk, scanImports } from './import';
describe('scanImports', () => {
  it('finds supported agents, skips nameless Claude files, marks duplicates and hides dismissed files', () => {
    const files: Record<string, string> = {
      '/home/.claude/agents/review.md': '---\nname: Review\ndescription: Inspect code\n---\nReview prompt',
      '/home/.claude/agents/skip.md': '---\ndescription: Skip\n---\nBody',
      '/home/.config/opencode/agents/review.md': '---\ndescription: Also review\nmode: all\n---\nPrompt',
      '/home/.config/opencode/agents/hidden.md': 'Prompt',
    };
    const offers = scanImports({ home: '/home', projectDirs: [], read: (p) => files[p] ?? null, list: (d) => Object.keys(files).filter((p) => p.startsWith(d + '/')).map((p) => p.slice(d.length + 1)), realpath: (p) => p, dismissed: new Set(['/home/.config/opencode/agents/hidden.md']) });
    expect(offers.map((o) => o.name)).toEqual(['Review', 'review']);
    expect(offers[0]!.duplicateOf).toEqual([offers[1]!.path]); expect(offers[1]!.duplicateOf).toEqual([offers[0]!.path]);
  });
  it('skips directory symlinks whose real path escapes the import root', () => {
    const root = '/home/.claude/agents';
    const files = { [`${root}/safe.md`]: '---\nname: Safe\n---\nBody', '/outside/escape/evil.md': '---\nname: Evil\n---\nBody' };
    const offers = scanImports({
      home: '/home', projectDirs: [], read: (p) => files[p as keyof typeof files] ?? null,
      list: (dir) => dir === root ? ['safe.md', 'linked'] : dir === '/outside/escape' ? ['evil.md'] : [],
      realpath: (p) => p === `${root}/linked` ? '/outside/escape' : p,
      dismissed: new Set(),
    });
    expect(offers.map((offer) => offer.name)).toEqual(['Safe']);
  });
  it('detects changes by the imported file hash', () => {
    const specialist = { source: { path: '/agent.md', sha256: 'old' } } as any;
    expect(changedOnDisk(specialist, () => 'new content')).toBe(true);
    expect(changedOnDisk(specialist, () => null)).toBe(false);
  });
});
