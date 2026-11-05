// Proactive detectors: pure, STATELESS checks over the recent awareness rows. Each one
// proposes a candidate with a dedupe key; whether a candidate is ever shown (budget,
// cooldown per key, mid-turn, quiet hours, its lesson's score) is the suggestion service's
// call, not the detector's. Shipped on: the two the interruption literature backs — a
// concrete, user-visible failure. Focus churn is a guess at a mood and ships off.

export type DetectorId = 'repeated-failure' | 'long-stall' | 'focus-churn';

export const DETECTOR_DEFAULTS: Record<DetectorId, boolean> = {
  'repeated-failure': true,
  'long-stall': true,
  'focus-churn': false,
};

export interface DetectorEvent {
  ts: number;
  kind: string;
  app?: string;
  sessionKey?: string;
  summary?: string;
  detail?: unknown;
}

export interface Candidate {
  detector: DetectorId;
  /** `<detector>:<sessionKey or ''>` — what a cooldown is counted against. */
  key: string;
  sessionKey?: string;
  title: string;
  detail: string;
  /** The one awareness line that triggered it, quoted on the card. */
  evidence: string;
  ts: number;
}

const MIN = 60_000;
const FAILURE_WINDOW_MS = 10 * MIN;
const FAILURES_TO_RAISE = 3;
const STALL_FRESH_MS = 10 * MIN;
const CHURN_WINDOW_MS = 10 * MIN;
const SWITCHES_TO_RAISE = 8;

/** awareness.detectors over the shipped defaults; unknown names are dropped. */
export function detectorsOn(overrides: Record<string, boolean>): Record<DetectorId, boolean> {
  const out = { ...DETECTOR_DEFAULTS };
  for (const id of Object.keys(DETECTOR_DEFAULTS) as DetectorId[]) {
    if (typeof overrides[id] === 'boolean') out[id] = overrides[id];
  }
  return out;
}

const stateOf = (e: DetectorEvent): string | undefined => {
  const d = e.detail as { state?: unknown } | undefined;
  return typeof d?.state === 'string' ? d.state : undefined;
};

/** "Claude Code hit an error: …" → "Claude Code" (the agent-forward.ts line shapes). */
const agentName = (summary: string): string => summary.split(/ (?:hit an error|stopped responding|started|finished|ended|asked)/)[0] || 'An agent';

function repeatedFailure(now: number, rows: DetectorEvent[]): Candidate[] {
  const bySession = new Map<string, DetectorEvent[]>();
  for (const e of rows) {
    if (e.kind !== 'agent' || !e.sessionKey || stateOf(e) !== 'error' || e.ts < now - FAILURE_WINDOW_MS) continue;
    bySession.set(e.sessionKey, [...(bySession.get(e.sessionKey) ?? []), e]);
  }
  const out: Candidate[] = [];
  for (const [sessionKey, errs] of bySession) {
    if (errs.length < FAILURES_TO_RAISE) continue;
    const last = errs.reduce((a, b) => (b.ts > a.ts ? b : a));
    const who = agentName(last.summary ?? '');
    out.push({
      detector: 'repeated-failure', key: `repeated-failure:${sessionKey}`, sessionKey, ts: last.ts,
      title: `${who} keeps failing`,
      detail: `${who} has hit an error ${errs.length} times in the last 10 minutes. Want me to look into it?`,
      evidence: last.summary ?? '',
    });
  }
  return out;
}

/** The notch already judges a session stalled (`not_responding`); its newest row says so. */
function longStall(now: number, rows: DetectorEvent[]): Candidate[] {
  const newest = new Map<string, DetectorEvent>();
  for (const e of rows) {
    if (e.kind !== 'agent' || !e.sessionKey) continue;
    const prev = newest.get(e.sessionKey);
    if (!prev || e.ts >= prev.ts) newest.set(e.sessionKey, e);
  }
  const out: Candidate[] = [];
  for (const [sessionKey, e] of newest) {
    if (stateOf(e) !== 'not_responding' || e.ts < now - STALL_FRESH_MS) continue;
    const who = agentName(e.summary ?? '');
    out.push({
      detector: 'long-stall', key: `long-stall:${sessionKey}`, sessionKey, ts: e.ts,
      title: `${who} looks stuck`,
      detail: `${who} stopped responding. Want me to check on it?`,
      evidence: e.summary ?? '',
    });
  }
  return out;
}

function focusChurn(now: number, rows: DetectorEvent[]): Candidate[] {
  const focus = rows.filter((e) => e.kind === 'focus' && e.app && e.ts >= now - CHURN_WINDOW_MS).sort((a, b) => a.ts - b.ts);
  let switches = 0;
  for (let i = 1; i < focus.length; i++) if (focus[i].app !== focus[i - 1].app) switches++;
  if (switches < SWITCHES_TO_RAISE) return [];
  const apps = [...new Set(focus.map((e) => e.app as string))];
  return [{
    detector: 'focus-churn', key: 'focus-churn:', ts: focus[focus.length - 1].ts,
    title: 'Lots of switching',
    detail: `You've switched apps ${switches} times in 10 minutes. Want me to find something for you?`,
    evidence: `Switching between ${apps.slice(0, 4).join(', ')}${apps.length > 4 ? '…' : ''}`,
  }];
}

export function runDetectors(now: number, rows: DetectorEvent[], on: Record<DetectorId, boolean>): Candidate[] {
  return [
    ...(on['repeated-failure'] ? repeatedFailure(now, rows) : []),
    ...(on['long-stall'] ? longStall(now, rows) : []),
    ...(on['focus-churn'] ? focusChurn(now, rows) : []),
  ];
}
