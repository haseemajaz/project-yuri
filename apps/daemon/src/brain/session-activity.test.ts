import { describe, expect, it } from 'vitest';
import { attemptStalled, attemptVerdict, eventSessionId } from './session-activity';

describe('attemptVerdict', () => {
  const base = { attemptStart: 0, idleMs: 35_000, hardDeadline: 240_000 };

  it('lets a busy turn run past the usual 90 s budget', () => {
    // The real case: Drive/Docs tool steps still arriving at 95 s.
    expect(attemptVerdict({ ...base, now: 95_000, lastActivity: 90_000 })).toBe('ok');
  });

  it('stops a silent turn after idleMs', () => {
    expect(attemptVerdict({ ...base, now: 130_000, lastActivity: 90_000 })).toBe('stalled');
  });

  it('stops even a busy turn at the hard cap', () => {
    expect(attemptVerdict({ ...base, now: 240_000, lastActivity: 239_000 })).toBe('out_of_time');
  });
});

describe('eventSessionId', () => {
  it('reads the session from each event shape', () => {
    expect(eventSessionId({ type: 'session.status', properties: { sessionID: 'ses_a' } })).toBe('ses_a');
    expect(eventSessionId({ type: 'message.part.updated', properties: { part: { sessionID: 'ses_b' } } })).toBe('ses_b');
    expect(eventSessionId({ type: 'message.updated', properties: { info: { sessionID: 'ses_c' } } })).toBe('ses_c');
  });

  it('is null for global or malformed events', () => {
    expect(eventSessionId({ type: 'server.connected', properties: {} })).toBeNull();
    expect(eventSessionId(null)).toBeNull();
    expect(eventSessionId({ properties: { part: { sessionID: 3 } } })).toBeNull();
  });
});

describe('attemptStalled', () => {
  const idleMs = 35_000;

  it('a 60 s turn that keeps producing events is not stalled', () => {
    // The real case: nemotron working through four Notion tool steps.
    expect(attemptStalled({ now: 60_000, attemptStart: 0, lastActivity: 59_000, idleMs })).toBe(false);
  });

  it('stalls after idleMs with no event at all', () => {
    expect(attemptStalled({ now: 35_000, attemptStart: 0, idleMs })).toBe(true);
    expect(attemptStalled({ now: 34_999, attemptStart: 0, idleMs })).toBe(false);
  });

  it('stalls after idleMs of silence since the last event', () => {
    expect(attemptStalled({ now: 80_000, attemptStart: 0, lastActivity: 45_000, idleMs })).toBe(true);
  });

  it('ignores activity from before this attempt started', () => {
    expect(attemptStalled({ now: 120_000, attemptStart: 100_000, lastActivity: 10_000, idleMs })).toBe(false);
  });
});

describe('eventSessionId (v2)', () => {
  it('reads data.sessionID and data.form.sessionID', () => {
    expect(eventSessionId({ type: 'permission.asked', data: { sessionID: 'ses_v2' } })).toBe('ses_v2');
    expect(eventSessionId({ type: 'form.created', data: { form: { sessionID: 'ses_f' } } })).toBe('ses_f');
  });
});
