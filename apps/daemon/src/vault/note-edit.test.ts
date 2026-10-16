import { describe, it, expect } from 'vitest';
import { appendLogEntry, cachingEmbed, listBullets, mergeBullets, removeBullets, semanticFilter, touchUpdated } from './note-edit';
import { parseNote } from './note-format';

const base = '---\ntitle: Conventions\n---\n# Conventions\n\nPart of [[app]].\n\n- use pnpm\n';

describe('mergeBullets', () => {
  it('adds new bullets, skips normalized duplicates, keeps hand-written content', () => {
    const r = mergeBullets(base, ['Use PNPM.', 'never mock the DB', '  ']);
    expect(r.added).toEqual(['never mock the DB']);
    expect(r.md).toContain('Part of [[app]].');
    expect(listBullets(r.md)).toEqual(['use pnpm', 'never mock the DB']);
  });

  it('moves the oldest bullets to ## Archive past the cap, and archived ones are not re-added', () => {
    let md = base;
    md = mergeBullets(md, ['b', 'c'], 2).md;
    expect(listBullets(md)).toEqual(['b', 'c']);
    expect(listBullets(md, { includeArchive: true })).toEqual(['b', 'c', 'use pnpm']);
    expect(md.indexOf('## Archive')).toBeGreaterThan(md.indexOf('- c'));
    expect(mergeBullets(md, ['use pnpm'], 2).added).toEqual([]);
  });

  it('recreates a missing frontmatter-less file sensibly', () => {
    expect(listBullets(mergeBullets('', ['x']).md)).toEqual(['x']);
  });
});

describe('removeBullets', () => {
  it('removes matching bullets case-insensitively', () => {
    const r = removeBullets(base, 'PNPM');
    expect(r.removed).toBe(1);
    expect(listBullets(r.md)).toEqual([]);
  });
});

describe('appendLogEntry', () => {
  it('puts the newest first and rolls the oldest into Earlier', () => {
    let md = '# Work log\n';
    for (let i = 1; i <= 3; i++) {
      md = appendLogEntry(md, { at: new Date(Date.UTC(2026, 9, i, 10, 0)), agent: 'opencode', status: 'completed', task: `task ${i}\nmore`, outcome: 'ok', files: ['a.ts'] }, 2);
    }
    expect(md.indexOf('task 3')).toBeLessThan(md.indexOf('task 2'));
    expect(md).not.toContain('task 1');
    expect(md).toContain('## Earlier');
    expect(md).toContain('- 2026-10: 1 entry');
    expect(md).toContain('Files: a.ts');
    expect(md).not.toContain('more');
  });
});

describe('semanticFilter', () => {
  it('drops candidates too close to an existing bullet, and passes everything through when embedding fails', async () => {
    const vecs: Record<string, number[]> = { 'use pnpm': [1, 0], 'pnpm only': [0.99, 0.05], 'no mocks': [0, 1] };
    const embed = async (t: string) => (vecs[t] ? new Float32Array(vecs[t]) : null);
    expect(await semanticFilter(['use pnpm'], ['pnpm only', 'no mocks'], embed)).toEqual(['no mocks']);
    expect(await semanticFilter(['use pnpm'], ['zzz'], async () => null)).toEqual(['zzz']);
  });

  it('embeds one text at a time', async () => {
    let inFlight = 0;
    let max = 0;
    const embed = async () => {
      inFlight++; max = Math.max(max, inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return new Float32Array([1, 0]);
    };
    await semanticFilter(['a', 'b', 'c', 'd'], ['x', 'y'], embed);
    expect(max).toBe(1);
  });
});

describe('cachingEmbed', () => {
  it('embeds a normalized text once, skips caching failures, and evicts the oldest past the cap', async () => {
    const calls: string[] = [];
    const cache = new Map<string, Float32Array>();
    const embed = cachingEmbed(async (t) => { calls.push(t); return t === 'fail' ? null : new Float32Array([t.length]); }, cache, 2);
    await embed('Use  pnpm');
    await embed('use pnpm ');
    expect(calls).toEqual(['Use  pnpm']);
    await embed('fail');
    await embed('fail');
    expect(calls.filter((c) => c === 'fail')).toHaveLength(2);
    await embed('b');
    await embed('c');
    expect(cache.size).toBe(2);
    await embed('use pnpm');
    expect(calls.filter((c) => c.toLowerCase().includes('pnpm'))).toHaveLength(2);
  });
});

describe('touchUpdated', () => {
  it('stamps updated and appends unique sources', () => {
    const md = touchUpdated(touchUpdated(base, 'conv:1'), 'conv:1');
    const fm = parseNote(md, 'x').frontmatter;
    expect(typeof fm.updated).toBe('string');
    expect(fm.sources).toEqual(['conv:1']);
  });
});

describe('hand-edited content is preserved', () => {
  const fmBlock = '---\n# my comment\ntitle: Conventions\nmeta:\n  nested: 1\nnotes: |\n  line one\n  line two\nupdated: 2020-01-01\n---\n';

  it('leaves frontmatter byte-for-byte through merge/remove; touchUpdated edits only updated/sources', () => {
    const md = `${fmBlock}# Conventions\n\n- use pnpm\n`;
    expect(mergeBullets(md, ['x']).md.startsWith(fmBlock)).toBe(true);
    expect(removeBullets(md, 'pnpm').md.startsWith(fmBlock)).toBe(true);
    const out = touchUpdated(md, 'conv:1');
    const before = fmBlock.split('\n');
    const after = out.slice(0, out.indexOf('\n---\n', 4) + 5).split('\n');
    const changed = after.filter((l) => !before.includes(l));
    expect(changed.length).toBe(2);
    expect(changed.some((l) => l.startsWith('updated: 2'))).toBe(true);
    expect(changed).toContain('sources: [conv:1]');
    expect(out).toContain('notes: |\n  line one\n  line two\n');
    expect(out).toContain('# my comment\n');
  });

  it('does not invent a frontmatter block for unterminated or absent ones', () => {
    const open = '---\ntitle: x\n\n- a\n';
    expect(mergeBullets(open, ['b']).md.startsWith('---\ntitle: x\n')).toBe(true);
    expect(mergeBullets(open, ['b']).md).not.toContain('---\n\n---');
    expect(touchUpdated('# plain\n', 's')).toBe('# plain\n');
  });

  it('archives a bullet together with its indented sub-bullets', () => {
    const md = '# N\n\n- a\n  - a1\n- b\n';
    const out = mergeBullets(md, ['c'], 2).md;
    expect(out).toBe('# N\n\n- b\n- c\n\n## Archive\n\n- a\n  - a1\n');
  });

  it('keeps hand-added sections through log rollover', () => {
    let md = '# Work log\n\n## Notes\nkeep me\n';
    for (let i = 1; i <= 3; i++) {
      md = appendLogEntry(md, { at: new Date(Date.UTC(2026, 9, i, 10, 0)), agent: 'a', status: 'completed', task: `task ${i}` }, 2);
    }
    expect(md).toContain('## Notes\nkeep me');
    expect(md).toContain('task 3');
    expect(md).toContain('task 2');
    expect(md).not.toContain('task 1');
    expect(md).toContain('- 2026-10: 1 entry');
  });
});
