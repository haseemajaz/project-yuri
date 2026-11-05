// Ambient awareness — the first of Yuri's AGI loops (spec
// docs/superpowers/specs/2026-11-02-agi-loops-design.md): a passive, local
// timeline of what happens around the user (window focus, screen observations,
// agent sessions) that she can recall and offer help from.
//
// This file holds the CONFIG section only — types, defaults and a tolerant
// parse. Nothing here is wired to the Settings UI yet (later task).

export interface AwarenessScreenConfig {
  /**
   * Off by default: every sample is ONE call on the same free-tier text pool that memory
   * extraction and day compaction need (CLAUDE.md §6, 20/day per model). The window title
   * (focus rows) already says most of what a screen line would.
   */
  enabled: boolean;
  /** Minimum gap between two screen samples, in minutes — the main throttle. 30 by default. */
  minGapMin: number;
  /** Hard cap on screen samples per local day. 8 by default. */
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
  /**
   * Browser page addresses (Safari / Chrome / Arc front tab). Off by default: a path can carry an id
   * or a token, and the first lookup makes macOS ask for Automation access to that browser. Window
   * titles are recorded either way.
   */
  urls: boolean;
  /** Apps whose focus is never recorded (a password manager, a private chat). Matched by
   *  name, case-insensitively, before anything is written. */
  mutedApps: string[];
  /** Per-detector overrides of the shipped defaults (daemon `DETECTOR_DEFAULTS`). */
  detectors: Record<string, boolean>;
}

export const DEFAULT_AWARENESS_CONFIG: AwarenessConfig = {
  enabled: true,
  urls: false,
  screen: { enabled: false, minGapMin: 30, dailyCap: 8 },
  proactive: { maxPerDay: 3 },
  mutedApps: [],
  detectors: {},
};

/** The screen section on its own, for the daemon's sampler policy defaults. */
export const DEFAULT_AWARENESS_SCREEN: AwarenessScreenConfig = { ...DEFAULT_AWARENESS_CONFIG.screen };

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
  const muted = Array.isArray(v.mutedApps) ? v.mutedApps : [];
  const detectors = (v.detectors && typeof v.detectors === 'object' && !Array.isArray(v.detectors) ? v.detectors : {}) as Record<string, unknown>;
  return {
    enabled: bool(v.enabled, DEFAULT_AWARENESS_CONFIG.enabled),
    urls: bool(v.urls, DEFAULT_AWARENESS_CONFIG.urls),
    mutedApps: muted.filter((a): a is string => typeof a === 'string' && a.trim() !== '').map((a) => a.trim()),
    detectors: Object.fromEntries(Object.entries(detectors).filter(([, on]) => typeof on === 'boolean')) as Record<string, boolean>,
    screen: {
      enabled: bool(screen.enabled, DEFAULT_AWARENESS_SCREEN.enabled),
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
