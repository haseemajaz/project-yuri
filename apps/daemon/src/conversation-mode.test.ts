import { describe, it, expect } from 'vitest';
import { buildVoiceModeBlock, needsReconnect, parseModeChange } from './conversation-mode';

describe('parseModeChange', () => {
  it('maps spoken modes onto the config, turning the gate on', () => {
    expect(parseModeChange('Live', undefined)).toEqual({ ok: true, change: { gateEnabled: true, gateMode: 'continuous' } });
    expect(parseModeChange('name', 'never')).toEqual({ ok: true, change: { gateEnabled: true, gateMode: 'wakeword', bargeIn: 'off' } });
    expect(parseModeChange('', 'headphones')).toEqual({ ok: true, change: { bargeIn: 'auto' } });
  });

  it('rejects nonsense and empty requests', () => {
    expect(parseModeChange('turbo', undefined).ok).toBe(false);
    expect(parseModeChange('live', 'sometimes').ok).toBe(false);
    expect(parseModeChange(undefined, undefined).ok).toBe(false);
  });
});

describe('buildVoiceModeBlock', () => {
  it('states the current mode and barge-in plainly', () => {
    const out = buildVoiceModeBlock({ gateEnabled: true, gateMode: 'continuous', bargeIn: 'off' });
    expect(out).toContain('Current conversation mode: live conversation. Interrupting you by talking: never.');
    expect(buildVoiceModeBlock({ gateEnabled: false, gateMode: 'wakeword' })).toContain('open mic');
  });
});

describe('needsReconnect', () => {
  it('only when moving into or out of live conversation', () => {
    expect(needsReconnect({ gateEnabled: true, gateMode: 'wakeword' }, { gateEnabled: true, gateMode: 'continuous' })).toBe(true);
    expect(needsReconnect({ gateEnabled: true, gateMode: 'continuous' }, { gateEnabled: true, gateMode: 'classifier' })).toBe(true);
    expect(needsReconnect({ gateEnabled: true, gateMode: 'wakeword' }, { gateEnabled: true, gateMode: 'classifier' })).toBe(false);
  });
});
