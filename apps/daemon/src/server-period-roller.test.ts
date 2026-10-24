import { describe, expect, it, vi } from 'vitest';
import { DaemonServer } from './server';

// startPeriodRoller is called after the thinker warms, which can finish after stop() (a warm still
// running at shutdown). Exercised on a stand-in `this`: building a whole DaemonServer opens the DB.
describe('DaemonServer.startPeriodRoller', () => {
  const start = (self: object) => (DaemonServer.prototype as unknown as { startPeriodRoller(this: object): void }).startPeriodRoller.call(self);

  it('creates no interval and runs no tick once stop() has run', () => {
    const tick = vi.fn(async () => {});
    const setInterval = vi.spyOn(globalThis, 'setInterval');
    const self = { stopped: true, periodRollerTimer: null, periodRoller: { tick } };
    start(self);
    expect(tick).not.toHaveBeenCalled();
    expect(setInterval).not.toHaveBeenCalled();
    expect(self.periodRollerTimer).toBeNull();
    setInterval.mockRestore();
  });

  it('starts the hourly check while running', () => {
    const tick = vi.fn(async () => {});
    const self: { stopped: boolean; periodRollerTimer: NodeJS.Timeout | null; periodRoller: { tick: typeof tick } } = { stopped: false, periodRollerTimer: null, periodRoller: { tick } };
    start(self);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(self.periodRollerTimer).not.toBeNull();
    clearInterval(self.periodRollerTimer!);
  });
});
