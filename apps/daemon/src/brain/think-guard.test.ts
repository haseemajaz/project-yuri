import { describe, it, expect } from 'vitest';
import { trivialThinkReason } from './think-guard';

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
