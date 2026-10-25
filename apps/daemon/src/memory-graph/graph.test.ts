import { describe, it, expect } from 'vitest';
import { buildMemoryGraph, type GraphSources } from './graph';

const day = 86_400_000;
const now = 1000 * day;
const note = (path: string, owner: 'yuri' | 'user', projectSlug: string | null, updatedAt = now) =>
  ({ path, owner, projectSlug, title: path.split('/').pop()!.replace('.md', ''), kind: null, tags: [], updatedAt, hash: 'h', summary: '' });

const base = (): GraphSources => ({
  projects: [{ slug: 'app', rootPath: '/p/app', name: 'App', lastActiveAt: now }],
  notes: [
    note('Yuri/projects/app/app.md', 'yuri', 'app'),
    note('Yuri/projects/app/conventions.md', 'yuri', 'app'),
    note('Daily/today.md', 'user', null),
    note('Old/stale.md', 'user', null, now - 400 * day),
    note('Old/linked.md', 'user', null, now - 400 * day),
  ],
  links: [{ from: 'Yuri/projects/app/app.md', target: 'conventions' }, { from: 'Yuri/projects/app/conventions.md', target: 'linked' }],
  memories: [
    { id: 'm1', key: 'k', content: 'likes tea', timestamp: new Date(now).toISOString(), type: 'preference' },
    { id: 'm2', key: 'k', content: 'drinks tea daily', timestamp: new Date(now).toISOString(), type: 'fact' },
  ],
  persons: [{ id: 'p1', displayName: 'Ankur', lastSeen: now }],
  days: [{ day: '2026-10-14', summary: 'Worked on app login' }],
  recent: { updatedAt: now },
  recentDays: ['2026-10-15', '2026-10-16'],
  dayProjects: [{ day: '2026-10-14', projectSlug: 'app' }, { day: '2026-10-16', projectSlug: 'app' }],
  dayPersons: [{ day: '2026-10-16', personId: 'p1' }],
  memoryVectors: [{ id: 'm1', vec: new Float32Array([1, 0]) }, { id: 'm2', vec: new Float32Array([0.95, 0.1]) }],
  noteVectors: [],
  includeWholeVault: false,
  now,
});

describe('buildMemoryGraph', () => {
  it('builds every node type with the right ids', () => {
    const g = buildMemoryGraph(base());
    const ids = g.nodes.map((n) => n.id);
    expect(ids).toEqual(expect.arrayContaining(['yuri', 'project:app', 'note:Yuri/projects/app/app.md', 'vault:Daily/today.md', 'person:p1', 'day:2026-10-14', 'day:recent', 'mem:m1', 'mem:m2']));
    expect(g.nodes.find((n) => n.id === 'mem:m1')?.type).toBe('preference');
    expect(g.nodes.find((n) => n.id === 'note:Yuri/projects/app/conventions.md')?.project).toBe('app');
  });

  it('links ownership, wikilinks, conversations and similar memories', () => {
    const g = buildMemoryGraph(base());
    const has = (s: string, t: string, kind: string) => g.links.some((l) => l.source === s && l.target === t && l.kind === kind);
    expect(has('yuri', 'project:app', 'owns')).toBe(true);
    expect(has('project:app', 'note:Yuri/projects/app/conventions.md', 'owns')).toBe(true);
    expect(has('note:Yuri/projects/app/app.md', 'note:Yuri/projects/app/conventions.md', 'wikilink')).toBe(true);
    expect(has('note:Yuri/projects/app/conventions.md', 'vault:Old/linked.md', 'wikilink')).toBe(true);
    expect(has('day:2026-10-14', 'project:app', 'about')).toBe(true);
    expect(has('day:recent', 'project:app', 'about')).toBe(true);
    expect(has('day:recent', 'person:p1', 'about')).toBe(true);
    expect(g.links.some((l) => l.kind === 'similar' && [l.source, l.target].sort().join() === 'mem:m1,mem:m2')).toBe(true);
  });

  it('labels day nodes by date, with one Recent node', () => {
    const g = buildMemoryGraph(base());
    expect(g.nodes.find((n) => n.id === 'day:2026-10-14')).toMatchObject({ label: 'Oct 14', type: 'conversation' });
    expect(g.nodes.find((n) => n.id === 'day:recent')?.label).toBe('Recent');
    expect(buildMemoryGraph({ ...base(), recent: null }).nodes.some((n) => n.id === 'day:recent')).toBe(false);
  });

  it('keeps a summarized day that is also a recent candidate on its own node', () => {
    const g = buildMemoryGraph({ ...base(), days: [{ day: '2026-10-15', summary: 'Compacted early' }], recentDays: ['2026-10-15', '2026-10-16'],
      dayProjects: [{ day: '2026-10-15', projectSlug: 'app' }], dayPersons: [] });
    expect(g.links).toContainEqual({ source: 'day:2026-10-15', target: 'project:app', kind: 'about' });
    expect(g.links).not.toContainEqual({ source: 'day:recent', target: 'project:app', kind: 'about' });
  });

  it('hides old unlinked user notes unless the whole vault is asked for, and caps the size', () => {
    expect(buildMemoryGraph(base()).nodes.some((n) => n.id === 'vault:Old/stale.md')).toBe(false);
    expect(buildMemoryGraph(base()).nodes.some((n) => n.id === 'vault:Old/linked.md')).toBe(true);
    expect(buildMemoryGraph({ ...base(), includeWholeVault: true }).nodes.some((n) => n.id === 'vault:Old/stale.md')).toBe(true);
    const capped = buildMemoryGraph({ ...base(), includeWholeVault: true, maxNodes: 9 });
    expect(capped.nodes.length).toBe(9);
    expect(capped.nodes.some((n) => n.id === 'yuri')).toBe(true);
    expect(capped.links.every((l) => capped.nodes.some((n) => n.id === l.source) && capped.nodes.some((n) => n.id === l.target))).toBe(true);
  });

  it('includes harness skills and tips linked to yuri and project', () => {
    const g = buildMemoryGraph({
      ...base(),
      skills: [{ id: 'repo-checks', name: 'skill:repo-checks', project: 'app', updatedAt: now }],
      tips: [{ id: 'tip-1', title: 'Check git diff', updatedAt: now }],
    });
    const skillNode = g.nodes.find((n) => n.id === 'skill:repo-checks');
    expect(skillNode).toBeDefined();
    expect(skillNode?.type).toBe('skill');
    expect(skillNode?.project).toBe('app');

    const tipNode = g.nodes.find((n) => n.id === 'tip:tip-1');
    expect(tipNode).toBeDefined();
    expect(tipNode?.type).toBe('tip');

    expect(g.links).toContainEqual({ source: 'yuri', target: 'skill:repo-checks', kind: 'owns' });
    expect(g.links).toContainEqual({ source: 'project:app', target: 'skill:repo-checks', kind: 'owns' });
    expect(g.links).toContainEqual({ source: 'yuri', target: 'tip:tip-1', kind: 'owns' });
  });
});
