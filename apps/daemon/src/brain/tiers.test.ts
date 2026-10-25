import { describe, expect, it } from 'vitest';
import { describeTier, jobTier, pickTier, thinkTier, tierModel } from './tiers';
import type { BrainChoice } from './brain-choice';

const proj = ['/Users/a/code/app'];
const base = { task: 'hello', projectDirs: proj, smart: true };

describe('thinkTier', () => {
  it('short plain lookup is fast', () => expect(thinkTier("what's 15% of 240")).toBe('fast'));
  it('short but hard is deep', () => expect(thinkTier('why is the build slow?')).toBe('deep'));
  it('long plain request is deep', () => expect(thinkTier('a'.repeat(200))).toBe('deep'));
  it('exactly 160 chars plain is fast', () => expect(thinkTier('a'.repeat(160))).toBe('fast'));
});

describe('jobTier', () => {
  it('heavy task in a project is max', () =>
    expect(jobTier('refactor the auth module across the app', '/Users/a/code/app', proj)).toBe('max'));
  it('subfolder counts as inside', () =>
    expect(jobTier('implement the parser', '/Users/a/code/app/src/x', proj)).toBe('max'));
  it('sibling with shared prefix is outside', () =>
    expect(jobTier('refactor everything', '/Users/a/code/app-two', proj)).toBe('deep'));
  it('cwd outside projects is deep', () =>
    expect(jobTier('refactor the auth module', '/tmp/x', proj)).toBe('deep'));
  it('no cwd is deep', () => expect(jobTier('refactor it', undefined, proj)).toBe('deep'));
  it('port inside other words does not escalate', () => {
    expect(jobTier('write a report on the build', '/Users/a/code/app', proj)).toBe('deep');
    expect(jobTier('export the contacts list', '/Users/a/code/app', proj)).toBe('deep');
  });
  it('whole word port escalates', () =>
    expect(jobTier('port the daemon to ESM', '/Users/a/code/app', proj)).toBe('max'));
  it('small task in a project is deep', () =>
    expect(jobTier('fix the typo in README', '/Users/a/code/app', proj)).toBe('deep'));
});

describe('pickTier', () => {
  it('summary is fast', () => expect(pickTier({ ...base, kind: 'summary' })).toBe('fast'));
  it('bootstrap and routine are deep', () => {
    expect(pickTier({ ...base, kind: 'bootstrap' })).toBe('deep');
    expect(pickTier({ ...base, kind: 'routine' })).toBe('deep');
  });
  it('think depth maps to tiers', () => {
    expect(pickTier({ ...base, kind: 'think', depth: 'quick' })).toBe('fast');
    expect(pickTier({ ...base, kind: 'think', depth: 'deep' })).toBe('deep');
    expect(pickTier({ ...base, kind: 'think', depth: 'max' })).toBe('max');
  });
  it('think without depth uses the heuristic', () => {
    expect(pickTier({ ...base, kind: 'think', task: 'what time is it' })).toBe('fast');
    expect(pickTier({ ...base, kind: 'think', task: 'refactor the whole auth module' })).toBe('deep');
  });
  it('smart off is always deep', () => {
    expect(pickTier({ ...base, kind: 'summary', smart: false })).toBe('deep');
    expect(pickTier({ ...base, kind: 'think', depth: 'max', smart: false })).toBe('deep');
  });
  it('job depth max is max; no depth uses jobTier', () => {
    expect(pickTier({ ...base, kind: 'job', depth: 'max' })).toBe('max');
    expect(pickTier({ ...base, kind: 'job', task: 'migrate the db layer', cwd: '/Users/a/code/app' })).toBe('max');
    expect(pickTier({ ...base, kind: 'job', task: 'migrate the db layer', cwd: '/tmp' })).toBe('deep');
  });
  it('job depth quick is fast and deep skips jobTier', () => {
    const heavy = { ...base, kind: 'job' as const, task: 'refactor everything', cwd: '/Users/a/code/app' };
    expect(pickTier({ ...heavy, depth: 'quick' })).toBe('fast');
    expect(pickTier({ ...heavy, depth: 'deep' })).toBe('deep');
  });
  it('routine ignores heavy coding without explicit depth', () =>
    expect(pickTier({ ...base, kind: 'routine', task: 'refactor everything', cwd: '/Users/a/code/app' })).toBe('deep'));
});

const claude: BrainChoice = {
  agent: 'claude',
  tiers: { fast: { model: 'haiku', effort: 'low' }, deep: { model: 'sonnet' }, max: { model: 'opus', effort: 'high' } },
};

describe('tierModel', () => {
  it('returns the tier model', () =>
    expect(tierModel(claude, 'max')).toEqual({ tier: 'max', model: { model: 'opus', effort: 'high' } }));
  it('absent max steps down to deep', () =>
    expect(tierModel({ agent: 'claude', tiers: { deep: { model: 'sonnet' } } }, 'max')).toEqual({ tier: 'deep', model: { model: 'sonnet' } }));
  it('absent fast runs as deep', () =>
    expect(tierModel({ agent: 'claude', tiers: { deep: { model: 'sonnet' } } }, 'fast')?.tier).toBe('deep'));
  it('effort override replaces the tier effort', () =>
    expect(tierModel(claude, 'max', 'xhigh')?.model).toEqual({ model: 'opus', effort: 'xhigh' }));
  it('opencode without a deep pin uses its own default', () =>
    expect(tierModel({ agent: 'opencode', tiers: {} }, 'max')).toEqual({ tier: 'deep', model: { model: '' } }));
  it('non-opencode without deep is null', () =>
    expect(tierModel({ agent: 'claude', tiers: {} }, 'deep')).toBeNull());
  it('agy never carries an effort, even when overridden', () => {
    const agy: BrainChoice = { agent: 'agy', tiers: { deep: { model: 'gemini-3.8-flash-high', effort: 'high' } } };
    expect(tierModel(agy, 'deep', 'max')?.model).toEqual({ model: 'gemini-3.8-flash-high' });
  });
});

describe('describeTier', () => {
  it('shows tier and effort', () =>
    expect(describeTier('claude', 'max', { model: 'opus', effort: 'high' })).toBe('claude/opus (max, effort high)'));
  it('omits default or missing effort', () => {
    expect(describeTier('claude', 'deep', { model: 'sonnet', effort: 'default' })).toBe('claude/sonnet (deep)');
    expect(describeTier('claude', 'deep', { model: 'sonnet' })).toBe('claude/sonnet (deep)');
  });
  it('labels an empty model as default', () =>
    expect(describeTier('opencode', 'deep', { model: '' })).toBe('opencode/default (deep)'));
});
