import { describe, it, expect } from 'vitest';
import { frameHash } from './frame-hash';

describe('frameHash', () => {
  it('is stable: the same frame always hashes the same', () => {
    expect(frameHash('/9j/4AAQSkZJRgABAQ')).toBe(frameHash('/9j/4AAQSkZJRgABAQ'));
  });

  it('changes when a single character differs', () => {
    expect(frameHash('/9j/4AAQSkZJRgABAQ')).not.toBe(frameHash('/9j/4AAQSkZJRgABAq'));
  });

  it('changes when only the tail differs (a widening cursor, a new line)', () => {
    expect(frameHash('frameAAAABBBB')).not.toBe(frameHash('frameAAAABBBC'));
  });

  it('hashes only the characters it is given, not their position', () => {
    expect(frameHash('AB')).not.toBe(frameHash('BA'));
  });

  it('returns an empty hash for an empty frame, so nothing is sampled', () => {
    expect(frameHash('')).toBe('');
  });

  it('is a fixed-width lowercase hex string, safe to keep in memory and compare', () => {
    const hash = frameHash('/9j/4AAQSkZJRgABAQ');
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('stays cheap on a real frame size (a 100 KB base64 JPEG)', () => {
    const frame = 'ABCD'.repeat(25_600); // ~102 KB
    const started = Date.now();
    const hash = frameHash(frame);
    expect(hash).toMatch(/^[0-9a-f]{16}$/);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
