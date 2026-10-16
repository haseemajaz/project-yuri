// apps/daemon/src/thread/day-label.ts
//
// How a day key reads in the activity log and the Chat view ("Oct 14").

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Built from the key's own parts: a Date would re-read it in some zone and could shift the day. */
export function dayLabel(day: string): string {
  const [, m, d] = day.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}
