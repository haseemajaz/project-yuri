import { describe, it, expect } from 'vitest';
import { duplicateThink, trivialThinkReason } from './think-guard';

describe('duplicateThink', () => {
  const running = [{ task: 'List my recent Google Drive files and summarise the latest doc', topic: 'recent drive files' }];

  it('catches a rephrasing of a task already running', () => {
    expect(duplicateThink('Check my Google Drive for recent files and summarize the newest document', 'my drive files', running))
      .toBe(running[0]);
  });

  it('catches the same topic label even with different wording', () => {
    expect(duplicateThink('What is new in Drive lately?', 'Recent Drive Files', running)).toBe(running[0]);
  });

  it('lets a different task on the same platform through', () => {
    expect(duplicateThink('Share the Q3 deck on Drive with Priya and set her as editor', 'share q3 deck', running)).toBeUndefined();
  });

  it('lets an unrelated task through', () => {
    expect(duplicateThink('Summarise my unread Gmail from Priya today and draft replies', 'priya emails', running)).toBeUndefined();
  });

  it('is undefined when nothing is running', () => {
    expect(duplicateThink('List my recent Google Drive files', 'drive', [])).toBeUndefined();
  });
});

describe('trivialThinkReason', () => {
  it('refuses thinking about her own small-talk reply', () => {
    expect(trivialThinkReason('The user said "no, nothing". What should I say back?', 'user small talk reply')).not.toBeNull();
    expect(trivialThinkReason('The user asked to enable live conversation mode; how should I respond to them?', 'live conversation mode request')).not.toBeNull();
    expect(trivialThinkReason('Reply to the user who just greeted me warmly after coming back')).not.toBeNull();
  });

  it('refuses tasks too short to be real work', () => {
    expect(trivialThinkReason('what time is it')).not.toBeNull();
  });

  it('lets real work through', () => {
    expect(trivialThinkReason('Compare SQLite and Postgres for a single-user desktop app that stores embeddings', 'storage comparison')).toBeNull();
    expect(trivialThinkReason('Draft a reply to John\'s email about moving the launch to Monday, keeping it short', 'reply to John')).toBeNull();
    expect(trivialThinkReason('Plan the migration of the memory engine to hybrid search, step by step')).toBeNull();
  });
});
