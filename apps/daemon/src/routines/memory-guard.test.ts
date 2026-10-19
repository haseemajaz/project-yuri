// apps/daemon/src/routines/memory-guard.test.ts
import { describe, it, expect } from 'vitest';
import { duplicatesRoutine, isScheduledRequest, looksLikeSchedule } from './memory-guard';

describe('looksLikeSchedule', () => {
  it('spots recurring and timed requests', () => {
    expect(looksLikeSchedule('Morning Briefing Rule: After 9 AM every morning, check my mail')).toBe(true);
    expect(looksLikeSchedule('every Friday at 6 pm summarise my open PRs')).toBe(true);
    expect(looksLikeSchedule('remind me at 4 to call the bank')).toBe(true);
    expect(looksLikeSchedule('send me a digest daily')).toBe(true);
    expect(looksLikeSchedule('check the build every 30 minutes')).toBe(true);
  });
  it('leaves standing preferences alone', () => {
    expect(looksLikeSchedule('prefers concise answers')).toBe(false);
    expect(looksLikeSchedule('every time I ask for code use TypeScript')).toBe(false);
    expect(looksLikeSchedule('')).toBe(false);
  });
});

describe('duplicatesRoutine', () => {
  const briefing = [{ name: 'Morning briefing', instruction: 'Check all mail from the last 2 days' }];
  it('is true for a schedule-like note that shares a content word with a routine', () => {
    expect(duplicatesRoutine('Check mail every morning at 9', briefing)).toBe(true);
  });
  it('is false with no routines', () => {
    expect(duplicatesRoutine('Check mail every morning at 9', [])).toBe(false);
  });
  it('is false when the note is not schedule-like', () => {
    expect(duplicatesRoutine('Check mail carefully', briefing)).toBe(false);
  });
  it('is false when it shares only stopwords', () => {
    expect(duplicatesRoutine('every Friday water the plants', [{ name: 'PR digest', instruction: 'Summarise open pull requests from GitHub' }])).toBe(false);
  });
});

describe('isScheduledRequest', () => {
  it('refuses a timed request to do something', () => {
    expect(isScheduledRequest('Morning Briefing Rule: After 9 AM every morning, check my mail and summarise it')).toBe(true);
    expect(isScheduledRequest('at 9 brief me on my inbox')).toBe(true);
    expect(isScheduledRequest('check mail at 9 on weekdays')).toBe(true);
    expect(isScheduledRequest('after my first greeting every day, give me the weather')).toBe(true);
    expect(isScheduledRequest('remind me at 4 to call the bank')).toBe(true);
  });
  it('allows preferences and habits that merely mention a time', () => {
    for (const t of [
      'prefers no meetings after 2 pm', 'drinks coffee every morning', 'uses TypeScript every day',
      'likes a weekly summary format', 'prefers replies before 10 am',
    ]) expect(isScheduledRequest(t), t).toBe(false);
  });
  it('needs a time as well as a request', () => {
    expect(isScheduledRequest('always check types before committing')).toBe(false);
  });
});
