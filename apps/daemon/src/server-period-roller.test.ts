import { describe, expect, it, vi } from 'vitest';
import { DaemonServer } from './server';

// startPeriodRoller is called after the thinker warms, which can finish after stop() (a warm still
// running at shutdown). Exercised on a stand-in `this`: building a whole DaemonServer opens the DB.
describe('DaemonServer.startPeriodRoller', () => {
  const start = (self: object) => (DaemonServer.prototype as unknown as { startPeriodRoller(this: object): void }).startPeriodRoller.call(self);

  it('creates no interval and runs no tick once stop() has run', () => {
    const tick = vi.fn(async () => {});
    const setInterval = vi.spyOn(globalThis, 'setInterval');
    const self = { stopped: true, periodRollerTimer: null, periodRoller: { tick }, lessonConsolidator: { tick: vi.fn(async () => {}) } };
    start(self);
    expect(tick).not.toHaveBeenCalled();
    expect(setInterval).not.toHaveBeenCalled();
    expect(self.periodRollerTimer).toBeNull();
    setInterval.mockRestore();
  });

  it('starts the hourly check while running, and tidies lessons only after the roll-up settles', async () => {
    const order: string[] = [];
    let release: () => void = () => {};
    const tick = vi.fn(() => new Promise<void>((r) => { release = () => { order.push('roll'); r(); }; }));
    const tidy = vi.fn(async () => { order.push('tidy'); });
    const self: { stopped: boolean; periodRollerTimer: NodeJS.Timeout | null; periodRoller: { tick: typeof tick }; lessonConsolidator: { tick: typeof tidy } } =
      { stopped: false, periodRollerTimer: null, periodRoller: { tick }, lessonConsolidator: { tick: tidy } };
    start(self);
    expect(tick).toHaveBeenCalledTimes(1);
    expect(tidy).not.toHaveBeenCalled();
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['roll', 'tidy']);
    expect(self.periodRollerTimer).not.toBeNull();
    clearInterval(self.periodRollerTimer!);
  });
});
