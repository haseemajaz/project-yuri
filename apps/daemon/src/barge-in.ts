// apps/daemon/src/barge-in.ts
//
// When mic input is Yuri's own voice coming back, and when it is the user talking
// over her. Pure, so the timing rules are tested rather than tuned by ear.

/**
 * How long after her turn ends the mic is still treated as her echo. Through
 * speakers the last words are still travelling speaker→mic; on headphones nothing
 * bleeds, so the tail only has to cover network jitter.
 */
export function echoTailMs(headphones: boolean): number {
  return headphones ? 400 : 1200;
}

/**
 * Whether an utterance should be dropped as self-echo.
 *
 * A barge-in overrides both halves: the user deliberately cut her off, so what the
 * mic holds is them — dropping it would make the interruption silently vanish.
 */
export function isSelfEcho(s: { responding: boolean; now: number; selfEchoUntilMs: number; bargeInHold: boolean }): boolean {
  if (s.bargeInHold) return false;
  return s.responding || s.now < s.selfEchoUntilMs;
}
