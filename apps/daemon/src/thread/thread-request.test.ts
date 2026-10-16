import { describe, it, expect } from 'vitest';
import { parseThreadRequest } from './thread-request';

describe('parseThreadRequest', () => {
  it('defaults only a missing or non-finite limit, and clamps the rest to 1..60', () => {
    expect(parseThreadRequest({}).limit).toBe(14);
    expect(parseThreadRequest({ limit: 'abc' }).limit).toBe(14);
    expect(parseThreadRequest({ limit: Infinity }).limit).toBe(14);
    expect(parseThreadRequest({ limit: 0 }).limit).toBe(1);
    expect(parseThreadRequest({ limit: -3 }).limit).toBe(1);
    expect(parseThreadRequest({ limit: 7.9 }).limit).toBe(7);
    expect(parseThreadRequest({ limit: 500 }).limit).toBe(60);
  });

  it('keeps a YYYY-MM-DD before and treats anything else as absent', () => {
    expect(parseThreadRequest({ before: '2026-10-14' }).before).toBe('2026-10-14');
    expect(parseThreadRequest({ before: 'yesterday' }).before).toBeUndefined();
    expect(parseThreadRequest({ before: '2026-10-14T00:00' }).before).toBeUndefined();
    expect(parseThreadRequest({ before: 20261014 }).before).toBeUndefined();
  });
});
