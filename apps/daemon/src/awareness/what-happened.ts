// `yuri_what_happened`: "what was I doing at 3pm?" answered from the awareness rows — a
// local time-range read, no model call. Pure: the route parses the range and formats the
// rows the store returns for it.
import { clock, type AroundYouEvent } from './context-block';

const MIN = 60_000;
/** "at" means the half hour around that moment. */
const AT_HALF_WIDTH_MS = 15 * MIN;
/** Neither given: what just happened. */
const DEFAULT_WINDOW_MS = 90 * MIN;
/** One call answers about a day at most; a wider ask is cut to its last 24 h. */
const MAX_RANGE_MS = 24 * 60 * MIN;
const MAX_LINES = 60;
const MAX_DOCS = 3;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export interface WhatHappenedArgs { at?: string; from?: string; to?: string }

function parseTime(raw: string): number | null {
  if (!ISO.test(raw.trim())) return null;
  const ms = Date.parse(raw.trim());
  return Number.isNaN(ms) ? null : ms;
}

const BAD_TIME = 'Give times as ISO 8601, like 2026-11-02T15:00 (local time unless it ends in Z or an offset).';

export function whatHappenedRange(args: WhatHappenedArgs, now: number): { from: number; to: number } | { error: string } {
  if (args.at) {
    const at = parseTime(args.at);
    if (at === null) return { error: BAD_TIME };
    return { from: at - AT_HALF_WIDTH_MS, to: at + AT_HALF_WIDTH_MS };
  }
  if (args.from || args.to) {
    const from = args.from ? parseTime(args.from) : null;
    const to = args.to ? parseTime(args.to) : now;
    if ((args.from && from === null) || to === null) return { error: BAD_TIME };
    const start = from ?? to - DEFAULT_WINDOW_MS;
    if (start >= to) return { error: '"from" must be before "to".' };
    return { from: Math.max(start, to - MAX_RANGE_MS), to };
  }
  return { from: now - DEFAULT_WINDOW_MS, to: now };
}

function docOf(e: AroundYouEvent): string {
  const d = (e.detail && typeof e.detail === 'object' ? e.detail : {}) as { doc?: unknown; url?: unknown };
  return typeof d.doc === 'string' && d.doc ? d.doc : typeof d.url === 'string' ? d.url : '';
}

function matches(e: AroundYouEvent, q: string): boolean {
  return [e.app, e.title, e.summary, docOf(e)].some((f) => typeof f === 'string' && f.toLowerCase().includes(q));
}

/** Oldest first; one line per stretch on an app, agent and screen lines as they are. */
export function formatWhatHappened(rows: AroundYouEvent[], opts: { query?: string; timeZone?: string }): string[] {
  const q = opts.query?.trim().toLowerCase();
  const kept = [...rows].sort((a, b) => a.ts - b.ts).filter((e) => !q || matches(e, q));
  const lines: Array<{ ts: number; text: string }> = [];

  let span: { app: string; start: number; docs: string[] } | null = null;
  const close = (end?: number) => {
    if (!span) return;
    const range = end === undefined ? clock(span.start, opts.timeZone) : `${clock(span.start, opts.timeZone)}–${clock(end, opts.timeZone)}`;
    lines.push({ ts: span.start, text: `${range} · ${span.app}${span.docs.length ? ` (${span.docs.join(', ')})` : ''}` });
    span = null;
  };
  for (const e of kept) {
    if (e.kind === 'focus' && e.app) {
      if (span && span.app !== e.app) close(e.ts);
      if (!span) span = { app: e.app, start: e.ts, docs: [] };
      const doc = docOf(e);
      if (doc && !span.docs.includes(doc) && span.docs.length < MAX_DOCS) span.docs.push(doc);
    } else if (e.summary && (e.kind === 'agent' || e.kind === 'screen')) {
      lines.push({ ts: e.ts, text: `${clock(e.ts, opts.timeZone)} · ${e.kind === 'screen' ? 'On screen: ' : ''}${e.summary}` });
    }
  }
  close();

  if (!lines.length) return ['Nothing was recorded then.'];
  const out = lines.sort((a, b) => a.ts - b.ts).map((l) => l.text);
  return out.length > MAX_LINES ? [...out.slice(0, MAX_LINES), `… and ${out.length - MAX_LINES} more.`] : out;
}
