import { describe, it, expect } from 'vitest';
import { classifyDays } from './classify-days';

const stat = (day: string, unarchived: number) => ({ day, total: unarchived + 1, unarchived, dialogueChars: 10, rawRows: unarchived });

describe('classifyDays', () => {
  it('shows yesterday and today raw, and puts older days in olderDays', () => {
    const r = classifyDays([stat('2026-10-13', 0), stat('2026-10-15', 3), stat('2026-10-16', 2)], '2026-10-16');
    expect(r.recentDays).toEqual(['2026-10-15', '2026-10-16']);
    expect(r.olderDays).toEqual(['2026-10-13']);
  });

  it('sends a yesterday with nothing unarchived to olderDays', () => {
    const r = classifyDays([stat('2026-10-15', 0), stat('2026-10-16', 1)], '2026-10-16');
    expect(r.olderDays).toEqual(['2026-10-15']);
    expect(r.recentDays).toEqual(['2026-10-16']);
  });

  it('never puts today in olderDays, even fully archived', () => {
    const r = classifyDays([stat('2026-10-16', 0)], '2026-10-16');
    expect(r.olderDays).toEqual([]);
  });

  it('ignores future days', () => {
    expect(classifyDays([stat('2026-10-17', 2)], '2026-10-16').olderDays).toEqual([]);
  });
});
