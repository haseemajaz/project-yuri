import { describe, it, expect } from 'vitest';
import { parseActivityPageRequest } from './activity-page';

describe('parseActivityPageRequest', () => {
  it('defaults and echoes seq', () => {
    expect(parseActivityPageRequest({ seq: 3 })).toEqual({ seq: 3, query: { limit: 100 } });
    expect(parseActivityPageRequest(undefined).seq).toBe(0);
  });
  it('clamps limit', () => {
    expect(parseActivityPageRequest({ limit: 9999 }).query.limit).toBe(200);
    expect(parseActivityPageRequest({ limit: -5 }).query.limit).toBe(1);
    expect(parseActivityPageRequest({ limit: 'x' }).query.limit).toBe(100);
  });
  it('drops unknown kinds/statuses', () => {
    const r = parseActivityPageRequest({ kinds: ['tool', 'bogus', 7], statuses: ['failed', 'nope'] });
    expect(r.query.kinds).toEqual(['tool']);
    expect(r.query.statuses).toEqual(['failed']);
    expect(parseActivityPageRequest({ kinds: ['bogus'] }).query.kinds).toBeUndefined();
  });
  it('validates the cursor and trims query', () => {
    expect(parseActivityPageRequest({ before: { ts: 5, id: 'a' } }).query.before).toEqual({ ts: 5, id: 'a' });
    expect(parseActivityPageRequest({ before: { ts: 'x', id: 'a' } }).query.before).toBeUndefined();
    expect(parseActivityPageRequest({ query: '  hi  ' }).query.query).toBe('hi');
    expect(parseActivityPageRequest({ query: '   ' }).query.query).toBeUndefined();
    expect(parseActivityPageRequest({ query: 'a'.repeat(500) }).query.query).toHaveLength(200);
  });
});
