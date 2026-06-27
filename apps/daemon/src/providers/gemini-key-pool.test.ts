import { describe, it, expect } from 'vitest';
import { GeminiKeyPool } from './gemini-key-pool';

const GATE = ['big', 'small']; // pretend 'big' = high-RPD, 'small' = low-RPD

describe('GeminiKeyPool', () => {
  it('picks the first key + the highest-priority model when all healthy', () => {
    const pool = new GeminiKeyPool(['k0', 'k1'], () => 1000);
    expect(pool.pick(GATE)).toEqual({ keyIndex: 0, model: 'big' });
  });

  it('drains the top model across ALL keys before falling to the next model', () => {
    let t = 1000;
    const pool = new GeminiKeyPool(['k0', 'k1'], () => t);
    pool.note429(0, 'big', 60_000); // key0/big exhausted
    expect(pool.pick(GATE)).toEqual({ keyIndex: 1, model: 'big' }); // → key1/big, not key0/small
    pool.note429(1, 'big', 60_000); // both keys' big exhausted
    expect(pool.pick(GATE)).toEqual({ keyIndex: 0, model: 'small' }); // → fall to next model
  });

  it('returns null only when every (key, model) combo is cooling', () => {
    const pool = new GeminiKeyPool(['k0'], () => 1000);
    pool.note429(0, 'big', 60_000);
    pool.note429(0, 'small', 60_000);
    expect(pool.pick(GATE)).toBeNull();
    expect(pool.isExhausted(GATE)).toBe(true);
  });

  it('recovers a (key, model) after its cooldown expires', () => {
    let t = 1000;
    const pool = new GeminiKeyPool(['k0'], () => t);
    pool.note429(0, 'big', 30_000);
    expect(pool.pick(['big'])).toBeNull();
    t = 1000 + 31_000;
    expect(pool.pick(['big'])).toEqual({ keyIndex: 0, model: 'big' });
  });

  it('maps a key index back to its key string', () => {
    const pool = new GeminiKeyPool(['k0', 'k1'], () => 1000);
    expect(pool.keyAt(1)).toBe('k1');
  });

  it('reports health per key+model for the UI', () => {
    const pool = new GeminiKeyPool(['k0', 'k1'], () => 1000);
    pool.note429(0, 'big', 60_000);
    const h = pool.health();
    expect(h).toHaveLength(2);
    expect(h[0].coolingModels).toEqual({ big: 61_000 });
    expect(h[1].coolingModels).toEqual({});
  });
});
