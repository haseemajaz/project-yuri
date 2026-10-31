import { describe, expect, it } from 'vitest';
import { JobGroups, groupAnnouncement } from './job-groups';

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
