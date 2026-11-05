import { execFile } from 'child_process';
import type { AwarenessStore } from '@yuri/memory-engine';
import { activityLog } from '../activity-log';
import { classifyPermissionError } from '../mac-permissions/permission-errors';
import { FocusDedupe } from './focus-dedupe';
import { focusDetail, isBrowser } from './focus-detail';

/** Poll cadence. A constant until the `awareness` config section exists — nothing
 *  reads config here yet, so there is nothing to plumb it into. */
const FOCUS_POLL_MS = 10_000;
/** The AppleScript needs assistive/automation access the user may never grant; saying
 *  so once a day surfaces the real cause (§7) without a toast every 10 s. */
const FOCUS_ERROR_REPEAT_MS = 24 * 60 * 60 * 1000;
/** The poll must never block the voice process, so osascript runs asynchronously —
 *  but a hung osascript would also stall the cadence. Cap it and fail open. */
const OSASCRIPT_TIMEOUT_MS = 10_000;

// Names fetched separately with a try fallback: the single `get {name …, name …}`
// list form dies WHOLE on -1728 when the frontmost app has no window the process
// model can see, losing the app name we could still record. With the try, a missing
// window just yields an empty title.
const FOCUS_SCRIPT = `tell application "System Events"
set p to first application process whose frontmost is true
set n to name of p
try
set t to name of front window of p
on error
set t to ""
end try
return {n, t}
end tell`;

/** The answer comes back as "app, title" on ONE line — but titles themselves
 *  contain commas, so split on the first only. Exported for tests: osascript's
 *  answer is an untyped string, so the parse is the whole contract. */
export function parseFocusOutput(out: string): { app: string; title: string } | null {
  if (!out || out.startsWith('Error: ')) return null;
  const idx = out.indexOf(',');
  if (idx === -1) return null;
  const app = dequote(out.slice(0, idx).trim());
  if (!app || app === 'missing value') return null;
  const title = dequote(out.slice(idx + 1).trim());
  return { app, title: title === 'missing value' ? '' : title };
}

/** The front tab's URL, asked of ONE browser by its literal name: a `tell application <var>`
 *  cannot load the browser's dictionary, so `active tab` would not even compile. Only run
 *  for an app focus-detail.ts calls a browser, which is frontmost and so already running —
 *  the tell never launches anything. Exported for tests. */
export function browserUrlScript(app: string): string | null {
  if (app === 'Safari') return 'tell application "Safari" to return URL of front document';
  if (app === 'Google Chrome' || app === 'Arc') return `tell application "${app}" to return URL of active tab of front window`;
  return null;
}

/** AppleScript sometimes leaves quotes in place around specials; drop a matching pair. */
function dequote(s: string): string {
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).trim() : s;
}

/** Async osascript. Does NOT throw: every outcome resolves, failures as the same
 *  `'Error: ' + …` marker the interactive helper produced, so the parse and error
 *  gates downstream need no exception handling. execFile runs osascript by argv
 *  (not through a shell), and — unlike the interactive helper's execSync — never
 *  blocks the event loop.
 */
function runOsascript(script: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    execFile('osascript', ['-e', script], { timeout: timeoutMs, encoding: 'utf-8' }, (err, stdout, stderr) => {
      if (!err) { resolve(String(stdout).trim()); return; }
      // stderr carries the osascript error text ('-25211', '-1743', …) that the
      // permission regexes key on; the message fallback covers spawn/timeout errors.
      const text = String(stderr || err.message || '').replace(/\s+/g, ' ').trim();
      resolve(`Error: ${text}`);
    });
  });
}

/** The permission kinds are the ones the user can actually fix; say what to do, not the raw osascript text. */
export function describeFocusError(out: string): string {
  const classified = classifyPermissionError(out);
  if (classified?.kind === 'accessibility') {
    return 'osascript was refused assistive access. Allow osascript under System Settings → Privacy & Security → Accessibility, or the focus watcher sees nothing.';
  }
  if (classified?.kind === 'automation') {
    return 'osascript was refused Apple events. Allow the Yuri → System Events Apple-events prompt — until then the focus watcher sees nothing.';
  }
  return truncate(out.slice('Error: '.length), 200);
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export interface FocusPollerOptions {
  /** Anything with record(): an AwarenessStore in production, a collector in tests. */
  store: Pick<AwarenessStore, 'record'>;
  now: () => number;
  /** The query that yields each raw answer: production runs FOCUS_SCRIPT, tests stub it. */
  query: () => Promise<string>;
  /** The front tab's URL for a browser app (`browserUrlScript`); '' or an `Error: …` is "no url".
   *  Absent = never asked, so no browser ever sees an Apple event from us. */
  urlQuery?: (app: string) => Promise<string>;
  /** Where failures go. activityLog by default; injection keeps a test out of it. */
  onError?: (detail: string) => void;
  /** `awareness.mutedApps`: apps whose focus is never written (case-insensitive name). */
  mutedApps?: string[];
}

/**
 * One poll step, async and driver-ready: await poll() manually in tests, or let
 * startFocusWatch's interval call it. Owns the dedupe and the once-per-24 h error
 * gate; the interval loop lives in startFocusWatch.
 */
export class FocusPoller {
  private stopped = false;
  private dedupe = new FocusDedupe();
  /** -∞ so the FIRST error is never swallowed by its own rate-limit window. */
  private lastErrorAt = -Infinity;

  private readonly muted: Set<string>;

  constructor(private opts: FocusPollerOptions) {
    this.muted = new Set((opts.mutedApps ?? []).map((a) => a.toLowerCase()));
  }

  stop(): void { this.stopped = true; }

  /** Never rejects: the query and the store write are both guarded. Checked before
   *  each step so a stop() lands promptly, even mid-flight. */
  async poll(): Promise<void> {
    if (this.stopped) return;
    const ts = this.opts.now();
    let out: string;
    try {
      out = await this.opts.query();
    } catch (err) {
      // The production query already resolves failures as 'Error: …'; this catch
      // covers an injected one that rejects, so no caller ever sees a rejection.
      out = `Error: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (this.stopped) return;
    const sample = parseFocusOutput(out);
    if (!sample) {
      if (out.startsWith('Error: ')) this.noteError(ts, out);
      return;
    }
    // Before the dedupe: a muted app must not even move the baseline, or switching
    // back to the app before it would read as "identical" and go unrecorded.
    if (this.muted.has(sample.app.toLowerCase())) return;
    try {
      if (this.dedupe.next({ app: sample.app, title: sample.title, ts }).record) {
        // Asked only for a sample that is being written, so a parked browser costs one
        // Apple event per recorded row, not one per 10 s poll.
        const url = isBrowser(sample.app) ? await this.browserUrl(sample.app) : undefined;
        if (this.stopped) return;
        const detail = focusDetail(sample.app, sample.title, url);
        this.opts.store.record({ ts, kind: 'focus', app: sample.app, title: sample.title, ...(detail ? { detail } : {}) });
      }
    } catch (err) {
      this.noteError(ts, `Error: focus sample could not be recorded: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** A refused or failed URL query is just a row without a url — never an error toast. */
  private async browserUrl(app: string): Promise<string | undefined> {
    if (!this.opts.urlQuery) return undefined;
    try {
      const out = (await this.opts.urlQuery(app)).trim();
      return out && !out.startsWith('Error: ') && out !== 'missing value' ? out : undefined;
    } catch {
      return undefined;
    }
  }

  /** Surface the cause once per day; repeats inside the window are swallowed (§7). */
  private noteError(ts: number, out: string): void {
    if (ts - this.lastErrorAt < FOCUS_ERROR_REPEAT_MS) return;
    this.lastErrorAt = ts;
    (this.opts.onError ?? this.defaultOnError())(describeFocusError(out));
  }

  private defaultOnError(): (detail: string) => void {
    return (detail) => activityLog.record({
      kind: 'error', status: 'failed',
      title: 'ambient awareness · focus unavailable', detail: truncate(detail, 200),
    });
  }
}

export interface FocusWatchOptions {
  /** Overrides the cadence only — tests pass a short one; production stays at 10 s. */
  pollMs?: number;
  now?: () => number;
  /** Overrides the osascript command — tests only. */
  query?: () => Promise<string>;
  /** Overrides the browser URL query — tests only. */
  urlQuery?: (app: string) => Promise<string>;
  /** `awareness.urls`: ask the front browser for its page address. Off = never asked (no Automation prompt). */
  urls?: boolean;
  /** Where failures go. activityLog by default; injection keeps a test out of it. */
  onError?: (detail: string) => void;
  /** `awareness.mutedApps`. */
  mutedApps?: string[];
}

/**
 * Poll the frontmost app + window title every ~10 s and record the samples the
 * deduper calls real. Errors never stop the interval: without assistive access the
 * poll fails forever, and that is still just no data, not a dead watcher.
 */
export function startFocusWatch(store: Pick<AwarenessStore, 'record'>, opts: FocusWatchOptions = {}): () => void {
  // On/off is `awareness.enabled` in config.json, decided by the caller (server.ts).
  const poller = new FocusPoller({
    mutedApps: opts.mutedApps,
    store,
    now: opts.now ?? Date.now,
    query: opts.query ?? (() => runOsascript(FOCUS_SCRIPT, OSASCRIPT_TIMEOUT_MS)),
    ...(opts.urls ? {
      urlQuery: opts.urlQuery ?? ((app: string) => {
        const script = browserUrlScript(app);
        return script ? runOsascript(script, OSASCRIPT_TIMEOUT_MS) : Promise.resolve('');
      }),
    } : {}),
    onError: opts.onError,
  });
  // Fire-and-forget, never awaited on the startup path: poll() cannot reject, so
  // there is no unhandled-rejection path here.
  const timer = setInterval(() => { void poller.poll(); }, opts.pollMs ?? FOCUS_POLL_MS);
  void poller.poll();
  return () => { clearInterval(timer); poller.stop(); };
}
