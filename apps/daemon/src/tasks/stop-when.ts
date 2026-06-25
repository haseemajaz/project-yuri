// apps/daemon/src/tasks/stop-when.ts
import type { StopWhen } from '@yuri/memory-engine';

export function evaluateStopWhen(
  result: string,
  prev: string | undefined,
  stopWhen: StopWhen,
  exitZero?: boolean,
): boolean {
  if (stopWhen.contains && result.includes(stopWhen.contains)) return true;
  if (stopWhen.matches) {
    try { if (new RegExp(stopWhen.matches, 'i').test(result)) return true; } catch { /* bad regex → ignore */ }
  }
  if (stopWhen.exitZero && exitZero === true) return true;
  if (stopWhen.changed && prev !== undefined && result !== prev) return true;
  return false;
}
