import { describe, expect, it } from 'vitest';
import { GROUP_JOIN_WINDOW_MS, JobGroups, groupAnnouncement } from './job-groups';

describe('JobGroups', () => {
  it('holds each member until the last is back, then gives one combined announcement', () => {
    const g = new JobGroups();
    g.join('review auth', 'j1');
    g.join('review auth', 'j2');
    expect(g.finish('j1', 'frontend report')).toBeNull();
    const combined = g.finish('j2', 'backend report');
    expect(combined).toContain('All 2 parts of "review auth" are back');
    expect(combined).toContain('frontend report');
    expect(combined).toContain('backend report');
    expect(combined).toContain('ONE spoken answer');
  });

  it('passes a job outside any group straight through', () => {
    const g = new JobGroups();
    g.join('review auth', 'j1');
    expect(g.finish('solo', 'solo report')).toBe('solo report');
  });

  it('forgets a group once it is announced, so a reused label starts fresh', () => {
    const g = new JobGroups();
    g.join('r', 'j1');
    expect(g.finish('j1', 'one')).toBe('one');
    g.join('r', 'j2');
    expect(g.finish('j2', 'two')).toBe('two');
  });

  it('caps a group at 6 members; the 7th runs alone', () => {
    const g = new JobGroups();
    for (let i = 0; i < 6; i++) expect(g.join('big', `j${i}`)).toBe(true);
    expect(g.join('big', 'j6')).toBe(false);
  });

  it('a label reused by a later request starts its own group, never merging two requests', () => {
    let now = 0; const g = new JobGroups(() => now);
    g.join('review', 'a1'); g.join('review', 'a2');
    now = GROUP_JOIN_WINDOW_MS + 1;
    g.join('review', 'b1'); g.join('review', 'b2');
    expect(g.finish('a1', 'A1')).toBeNull();
    expect(g.finish('b1', 'B1')).toBeNull();
    const a = g.finish('a2', 'A2')!;
    expect(a).toContain('A1'); expect(a).not.toContain('B1');
    const b = g.finish('b2', 'B2')!;
    expect(b).toContain('B1'); expect(b).not.toContain('A2');
  });

  it('knows which jobs a group still awaits', () => {
    const g = new JobGroups();
    g.join('r', 'j1');
    expect(g.isMember('j1')).toBe(true);
    expect(g.isMember('j2')).toBe(false);
    g.finish('j1', 'done');
    expect(g.isMember('j1')).toBe(false);
  });

  it('a single part is announced as itself', () => {
    expect(groupAnnouncement('g', ['only'])).toBe('only');
  });
});
