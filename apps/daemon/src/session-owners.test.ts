import { describe, it, expect } from 'vitest';
import { shouldStartSession, shouldEndSession, endSessionAction, primaryAfterVoiceChange, primaryAfterClaim, shouldRunHeldReconnect, claimDecision } from './session-owners';

describe('shouldStartSession', () => {
  const idle = { voiceClients: 1, hasKey: true, active: false, starting: false, reconnecting: false };

  it('starts when a window asked for voice, a key exists and nothing is up', () => {
    expect(shouldStartSession(idle)).toBe(true);
  });

  it('never starts for a data-only link (no voice clients)', () => {
    expect(shouldStartSession({ ...idle, voiceClients: 0 })).toBe(false);
  });

  it('does not start without a key', () => {
    expect(shouldStartSession({ ...idle, hasKey: false })).toBe(false);
  });

  it('joins rather than starting a second session', () => {
    expect(shouldStartSession({ ...idle, active: true })).toBe(false);
    expect(shouldStartSession({ ...idle, starting: true })).toBe(false);
    expect(shouldStartSession({ ...idle, reconnecting: true })).toBe(false);
  });
});

describe('shouldEndSession', () => {
  it('ends once the last voice client is gone', () => {
    expect(shouldEndSession({ voiceClients: 0, active: true, hasConversation: true })).toBe(true);
  });

  it('keeps the session while any window still wants voice', () => {
    expect(shouldEndSession({ voiceClients: 1, active: true, hasConversation: true })).toBe(false);
  });

  it('still finalizes a conversation whose session already died', () => {
    expect(shouldEndSession({ voiceClients: 0, active: false, hasConversation: true })).toBe(true);
  });

  it('does nothing when there is neither a session nor a conversation', () => {
    // A data-only window closing must not reset approvals etc. for nothing.
    expect(shouldEndSession({ voiceClients: 0, active: false, hasConversation: false })).toBe(false);
  });
});

describe('endSessionAction', () => {
  const base = { voiceClients: 0, active: true, hasConversation: true, starting: false, reconnecting: false };

  it('ends at once when nothing is in flight', () => {
    expect(endSessionAction(base)).toBe('end');
  });

  it('defers while a start or reconnect is in flight — closing now would be overwritten when it lands', () => {
    expect(endSessionAction({ ...base, starting: true })).toBe('defer');
    expect(endSessionAction({ ...base, reconnecting: true })).toBe('defer');
    // Stopped mid-start, before anything existed: still deferred, so the
    // session the start is about to open gets closed when it lands.
    expect(endSessionAction({ ...base, active: false, hasConversation: false, starting: true })).toBe('defer');
  });

  it('keeps the session while a voice client remains, in flight or not', () => {
    expect(endSessionAction({ ...base, voiceClients: 1 })).toBe('keep');
    expect(endSessionAction({ ...base, voiceClients: 1, starting: true })).toBe('keep');
  });

  it('has nothing to do with no session, no conversation and nothing in flight', () => {
    expect(endSessionAction({ ...base, active: false, hasConversation: false })).toBe('keep');
  });
});

describe('primaryAfterVoiceChange', () => {
  it('keeps a primary that is a voice client', () => {
    expect(primaryAfterVoiceChange('a', ['a', 'b'])).toBe('a');
  });

  it('moves primary off a voice-off window onto a voice client', () => {
    // The hidden tray won focus at launch; the dashboard then turned voice on.
    expect(primaryAfterVoiceChange('tray', ['dash'])).toBe('dash');
    expect(primaryAfterVoiceChange(null, ['dash'])).toBe('dash');
  });

  it('leaves primary alone when no window wants voice', () => {
    expect(primaryAfterVoiceChange('tray', [])).toBe('tray');
    expect(primaryAfterVoiceChange(null, [])).toBe(null);
  });
});

describe('primaryAfterClaim', () => {
  it('lets the focused window take primary when no window has voice on', () => {
    expect(primaryAfterClaim('tray', 'dash', [])).toBe('tray');
  });

  it('lets a voice window take primary from another voice window', () => {
    expect(primaryAfterClaim('tray', 'dash', ['dash', 'tray'])).toBe('tray');
  });

  it('ignores a claim from a voice-off window while another has voice on', () => {
    // Focusing a window with voice off must not leave her deaf and mute.
    expect(primaryAfterClaim('tray', 'dash', ['dash'])).toBe('dash');
  });

  it('ignoring a claim still lands primary on a voice window', () => {
    expect(primaryAfterClaim('tray', null, ['dash'])).toBe('dash');
    expect(primaryAfterClaim('tray', 'other', ['dash'])).toBe('dash');
  });
});

describe('shouldRunHeldReconnect', () => {
  it('runs a goAway/close held back during a start once the start lands', () => {
    expect(shouldRunHeldReconnect({ held: 'goAway', active: true, voiceClients: 1 })).toBe(true);
  });

  it('drops it when nothing was held, the start failed, or nobody wants voice any more', () => {
    expect(shouldRunHeldReconnect({ held: null, active: true, voiceClients: 1 })).toBe(false);
    expect(shouldRunHeldReconnect({ held: 'goAway', active: false, voiceClients: 1 })).toBe(false);
    expect(shouldRunHeldReconnect({ held: 'goAway', active: true, voiceClients: 0 })).toBe(false);
  });
});

describe('claimDecision', () => {
  const base = { claimant: 'notch', primary: 'dash', voiceClients: ['dash', 'notch'] };

  it('applies a claim at once when she is not responding', () => {
    expect(claimDecision({ ...base, responding: false })).toEqual({ apply: 'notch', defer: null });
  });

  it('defers a switch while she is responding (no two windows on her voice)', () => {
    expect(claimDecision({ ...base, responding: true })).toEqual({ apply: null, defer: 'notch' });
  });

  it('a claim from the current primary mid-turn cancels any pending switch', () => {
    expect(claimDecision({ ...base, claimant: 'dash', responding: true })).toEqual({ apply: null, defer: null });
  });

  it('never defers a voice-off claimant (primaryAfterClaim still rules)', () => {
    expect(claimDecision({ claimant: 'tray', primary: 'dash', voiceClients: ['dash'], responding: true })).toEqual({ apply: null, defer: null });
    expect(claimDecision({ claimant: 'tray', primary: 'dash', voiceClients: ['dash'], responding: false })).toEqual({ apply: 'dash', defer: null });
  });
});
