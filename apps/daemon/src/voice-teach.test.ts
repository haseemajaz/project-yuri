import { describe, expect, it } from 'vitest';
import { checkTeachSample, TeachSamples, teachTarget, TEACH_MIN_SECONDS } from './voice-teach';

/** `seconds` of a 220 Hz tone at `amp` (0–1), as 16 kHz PCM16. */
function tone(seconds: number, amp: number): Buffer {
  const n = Math.round(seconds * 16000);
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(Math.sin(i / 11.6) * amp * 32767))), i * 2);
  return b;
}

describe('checkTeachSample', () => {
  it('accepts a clear recording', () => {
    expect(checkTeachSample(tone(4, 0.2))).toMatchObject({ ok: true });
  });

  it('refuses one that is too short, too quiet or clipped', () => {
    expect(checkTeachSample(tone(TEACH_MIN_SECONDS - 0.5, 0.2))).toMatchObject({ ok: false, error: expect.stringMatching(/short/) });
    expect(checkTeachSample(tone(4, 0.01))).toMatchObject({ ok: false, error: expect.stringMatching(/quiet/) });
    expect(checkTeachSample(tone(4, 3))).toMatchObject({ ok: false, error: expect.stringMatching(/loud/) });
  });
});

describe('TeachSamples', () => {
  it('hands back each accepted sample once, skipping unknown ids', () => {
    const s = new TeachSamples();
    const a = s.add(new Float32Array([1]));
    const b = s.add(new Float32Array([2]));
    expect(s.take([a, b, 'nope', a])).toHaveLength(2);
    expect(s.take([a])).toHaveLength(0);
    expect(s.take('not a list')).toEqual([]);
  });

  it('forgets samples after 30 minutes', () => {
    let now = 0;
    const s = new TeachSamples(() => now);
    const a = s.add(new Float32Array([1]));
    now = 31 * 60_000;
    expect(s.take([a])).toHaveLength(0);
  });
});

describe('teachTarget', () => {
  it('takes a person id, else a tidy name, else nothing', () => {
    expect(teachTarget({ personId: 'p1', name: 'x' })).toEqual({ personId: 'p1' });
    expect(teachTarget({ name: '  Ritu   S ' })).toEqual({ name: 'Ritu S' });
    expect(teachTarget({ name: ' ' })).toBeNull();
    expect(teachTarget({ name: 'x'.repeat(41) })).toBeNull();
    expect(teachTarget({})).toBeNull();
  });
});
