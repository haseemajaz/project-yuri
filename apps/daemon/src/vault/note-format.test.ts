import { describe, it, expect } from 'vitest';
import { makeLinkResolver, noteSummary, normalizeLinkTarget, parseNote, renderNote, resolveLinkTarget } from './note-format';

describe('parseNote', () => {
  it('reads flat and list frontmatter, tags and links', () => {
    const md = '---\ntitle: Conventions\ntags: [yuri/project, "yuri/conventions"]\nsources:\n  - conv:1\n  - job:2\n---\n- Never mock the DB, see [[decisions]] and [[Auth Flow|auth]].\n';
    const n = parseNote(md, 'conventions');
    expect(n.title).toBe('Conventions');
    expect(n.tags).toEqual(['yuri/project', 'yuri/conventions']);
    expect(n.frontmatter.sources).toEqual(['conv:1', 'job:2']);
    expect(n.links).toEqual(['decisions', 'auth flow']);
    expect(n.body.startsWith('- Never mock')).toBe(true);
  });

  it('survives no frontmatter, CRLF, broken yaml, and links inside code', () => {
    const md = '# My Title\r\n\r\nText [[a#Heading]] ![[img.png]]\r\n```\n[[not-a-link]]\n```\n';
    const n = parseNote(md, 'file');
    expect(n.title).toBe('My Title');
    expect(n.links).toEqual(['a', 'img.png']);
    expect(parseNote('---\n: : :\n---\nbody', 'f').title).toBe('f');
    expect(parseNote('---\nunterminated', 'f').body).toBe('---\nunterminated');
  });

  it('reads inline #tags from the body too', () => {
    expect(parseNote('hello #work and #yuri/x', 'f').tags).toEqual(['work', 'yuri/x']);
  });
});

describe('renderNote', () => {
  it('round-trips through parseNote', () => {
    const md = renderNote({ title: 'Log', tags: ['yuri/log'], project: 'p-1' }, '# Log\n');
    const n = parseNote(md, 'x');
    expect(n.frontmatter).toEqual({ title: 'Log', tags: ['yuri/log'], project: 'p-1' });
    expect(n.body).toBe('# Log\n');
  });

  it('round-trips values with commas, quotes, colons and newlines', () => {
    const fm = {
      title: 'Say "hi": ok, now',
      note: 'line one\nline two',
      tags: ['a,b', 'say "x"', "it's", 'multi\nline', 'plain'],
    };
    const n = parseNote(renderNote(fm, 'body\n'), 'x');
    expect(n.frontmatter).toEqual(fm);
    expect(n.body).toBe('body\n');
  });
});

describe('links', () => {
  it('normalizes aliases, headings, block refs and .md', () => {
    expect(normalizeLinkTarget(' Projects/A.md#h|alias ')).toBe('projects/a');
    expect(normalizeLinkTarget('note^block')).toBe('note');
  });

  it('prefers a full path, then the same folder, then the shortest path', () => {
    const all = ['Yuri/projects/a-1/architecture.md', 'Yuri/projects/b-2/architecture.md', 'Notes/architecture.md', 'Yuri/projects/a-1/a-1.md'];
    expect(resolveLinkTarget('architecture', 'Yuri/projects/b-2/b-2.md', all)).toBe('Yuri/projects/b-2/architecture.md');
    expect(resolveLinkTarget('architecture', 'Daily/x.md', all)).toBe('Notes/architecture.md');
    expect(resolveLinkTarget('projects/a-1/architecture', 'Daily/x.md', all)).toBe('Yuri/projects/a-1/architecture.md');
    expect(resolveLinkTarget('missing', 'x.md', all)).toBeUndefined();
  });

  it('makeLinkResolver answers exactly like resolveLinkTarget', () => {
    const all = [
      'Yuri/projects/a-1/architecture.md', 'Yuri/projects/b-2/architecture.md', 'Notes/architecture.md',
      'Yuri/projects/a-1/a-1.md', 'Deep/x/y/Architecture.md', 'Solo.md', 'z/Solo.md', 'Notes/Readme.MD',
    ];
    const resolve = makeLinkResolver(all);
    const cases: Array<[string, string]> = [
      ['architecture', 'Yuri/projects/b-2/b-2.md'], ['architecture', 'Daily/x.md'], ['architecture', 'Deep/x/y/z.md'],
      ['projects/a-1/architecture', 'Daily/x.md'], ['yuri/projects/a-1/architecture', 'x.md'], ['x/y/architecture', 'q.md'],
      ['missing', 'x.md'], ['nope/architecture', 'x.md'], ['solo', 'z/a.md'], ['solo', 'q.md'], ['a-1', 'x.md'], ['readme', 'x.md'],
    ];
    for (const [t, from] of cases) expect(resolve(t, from)).toBe(resolveLinkTarget(t, from, all));
  });

  it('makeLinkResolver resolves 20000 links over 5000 notes in under a second', () => {
    const all = Array.from({ length: 5000 }, (_, i) => `folder-${i % 50}/note-${i % 2500}.md`);
    const start = performance.now();
    const resolve = makeLinkResolver(all);
    let hits = 0;
    for (let i = 0; i < 20000; i++) if (resolve(`note-${i % 3000}`, `folder-${i % 50}/x.md`)) hits++;
    expect(performance.now() - start).toBeLessThan(1000);
    expect(hits).toBeGreaterThan(0);
  });
});

describe('noteSummary', () => {
  it('flattens the first lines of the body', () => {
    expect(noteSummary('# T\n\n- one\n- two\n', 20)).toBe('T · one · two');
  });
});
