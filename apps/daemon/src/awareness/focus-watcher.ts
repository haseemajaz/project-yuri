import { AwarenessStore } from '@yuri/memory-engine';
import { activityLog } from '../activity-log';
import { classifyPermissionError } from '../mac-permissions/permission-errors';
import { executeAppleScript } from '../tools/applescript';
import { FocusDedupe } from './focus-dedupe';

/** Poll cadence. A constant until the `awareness` config section exists — nothing
 *  reads config here yet, so there is nothing to plumb it into. */
const FOCUS_POLL_MS = 10_000;
/** The AppleScript needs assistive access the user may never grant; saying so once
 *  a day surfaces the real cause (§7) without a toast every 10 s. */
const FOCUS_ERROR_REPEAT_MS = 24 * 60 * 60 * 1000;

// Names fetched separately with a try fallback: the single `get {name …, name …}`
// list form dies WHOLE on -1728 when the frontmost app has no window the process
// model can see, losing the app name we could still record. With the try, a missing
// window just yields an empty title.
export const FOCUS_SCRIPT = `tell application "System Events"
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

/** AppleScript sometimes leaves quotes in place around specials; drop a matching pair. */
function dequote(s: string): string {
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).trim() : s;
}

export interface FocusWatchOptions {
  /** Overrides the cadence only — tests pass a short one; production stays at 10 s. */
  pollMs?: number;
  now?: () => number;
  /** Where failures go. activityLog by default; injection keeps a test out of it. */
  onError?: (detail: string) => void;
}

/**
 * Poll the frontmost app + window title every ~10 s and record the samples the
 * deduper calls real. Errors never stop the interval: without assistive access the
 * poll fails forever, and that is still just no data, not a dead watcher.
 */
export function startFocusWatch(store: AwarenessStore, opts: FocusWatchOptions = {}): () => void {
  // Opt-out: the `awareness` config section does not exist yet, so the env var is the
  // only way to turn this off short of a code change.
  if (process.env.YURI_FOCUS_WATCH === '0') return () => {};
  const now = opts.now ?? Date.now;
  const pollMs = opts.pollMs ?? FOCUS_POLL_MS;
  const onError = opts.onError ?? ((detail) => activityLog.record({
    kind: 'error', status: 'failed',
    title: 'ambient awareness · focus unavailable', detail: truncate(detail, 200),
  }));
  const dedupe = new FocusDedupe();
  let lastErrorAt = 0;

  const poll = () => {
    const ts = now();
    const out = executeAppleScript(FOCUS_SCRIPT);
    const sample = parseFocusOutput(out);
    if (!sample) {
      if (out.startsWith('Error: ') && ts - lastErrorAt >= FOCUS_ERROR_REPEAT_MS) {
        lastErrorAt = ts;
        onError(describeFocusError(out));
      }
      return;
    }
    if (dedupe.next({ ...sample, ts }).record) {
      store.record({ ts, kind: 'focus', app: sample.app, title: sample.title });
    }
  };
  poll();
  const timer = setInterval(poll, pollMs);
  return () => { clearInterval(timer); };
}

/** The permission kind is the one the user can actually fix; say what to do, not the raw osascript text. */
function describeFocusError(out: string): string {
  const classified = classifyPermissionError(out);
  if (classified?.kind === 'accessibility') {
    return 'osascript was refused assistive access. Allow osascript under System Settings → Privacy & Security → Accessibility, or the focus watcher sees nothing.';
  }
  return truncate(out.slice('Error: '.length), 200);
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}
