// Ambient awareness — the first of Yuri's AGI loops (spec
// docs/superpowers/specs/2026-11-02-agi-loops-design.md): a passive, local
// timeline of what happens around the user (window focus, screen observations,
// agent sessions) that she can recall and offer help from.
//
// This file holds the CONFIG section only — types, defaults and a tolerant
// parse. Nothing here is wired to the Settings UI yet (later task).

export interface AwarenessScreenConfig {
  /**
   * Minimum gap between two screen samples, in minutes. Every sample costs ONE
   * memory-model call (CLAUDE.md §6), so this is the main throttle. 15 by default.
   */
  minGapMin: number;
  /** Hard cap on screen samples per local day (48 ≈ one every 30 min of a waking day). */
  dailyCap: number;
}

export interface AwarenessProactiveConfig {
  /** Proactive suggestions Yuri may raise per local day. */
  maxPerDay: number;
  /**
   * "22:00-07:30" — local clock window in which nothing is SPOKEN; cards still
   * land. Overnight ranges wrap past midnight. Unset = no quiet window.
   */
  quietHours?: string;
}

export interface AwarenessConfig {
  /** Master switch: false → no producer runs and the timeline stays empty. */
  enabled: boolean;
  screen: AwarenessScreenConfig;
  proactive: AwarenessProactiveConfig;
}

export const DEFAULT_AWARENESS_CONFIG: AwarenessConfig = {
  enabled: true,
  screen: { minGapMin: 15, dailyCap: 48 },
  proactive: { maxPerDay: 3 },
};

/** The screen section on its own, for the daemon's sampler policy defaults. */
export const DEFAULT_AWARENESS_SCREEN: AwarenessScreenConfig = {
  minGapMin: DEFAULT_AWARENESS_CONFIG.screen.minGapMin,
  dailyCap: DEFAULT_AWARENESS_CONFIG.screen.dailyCap,
};

/** HH:mm-HH:mm, allowing the overnight wrap the quiet window exists for. */
const QUIET_HOURS = /^([01]?\d|2[0-3]):([0-5]\d)-([01]?\d|2[0-3]):([0-5]\d)$/;

/** A positive whole number, or the default: junk in a hand-edited file must not boot-fail. */
function wholeNumber(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

/** True only for a real boolean, so `"false"` and `0` keep the default rather than reading as off. */
function bool(raw: unknown, fallback: boolean): boolean {
  return typeof raw === 'boolean' ? raw : fallback;
}

/**
 * Resolves the `awareness` config section against its defaults. Never throws and
 * never returns a partial object: every field is present, so callers need no
 * further validation (same convention as `resolveAgents` in config.ts).
 */
export function parseAwareness(raw: unknown): AwarenessConfig {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const screen = (v.screen && typeof v.screen === 'object' && !Array.isArray(v.screen) ? v.screen : {}) as Record<string, unknown>;
  const proactive = (v.proactive && typeof v.proactive === 'object' && !Array.isArray(v.proactive) ? v.proactive : {}) as Record<string, unknown>;
  const quiet = proactive.quietHours;
  return {
    enabled: bool(v.enabled, DEFAULT_AWARENESS_CONFIG.enabled),
    screen: {
      minGapMin: wholeNumber(screen.minGapMin, DEFAULT_AWARENESS_SCREEN.minGapMin),
      dailyCap: wholeNumber(screen.dailyCap, DEFAULT_AWARENESS_SCREEN.dailyCap),
    },
    proactive: {
      maxPerDay: wholeNumber(proactive.maxPerDay, DEFAULT_AWARENESS_CONFIG.proactive.maxPerDay),
      // A malformed window is dropped, not trusted: speaking during a quiet hour
      // because of a typo would be worse than having no quiet hours.
      ...(typeof quiet === 'string' && QUIET_HOURS.test(quiet.trim()) ? { quietHours: quiet.trim() } : {}),
    },
  };
}
