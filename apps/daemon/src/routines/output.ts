import { formatLocalDate, formatLocalTime, localParts, systemTimeZone } from './schedule';
import { ROUTINE_GRANT_ARG } from './grants';

/** The spoken summary is capped here whatever the thinker returns; details go to the dashboard. */
export const SUMMARY_MAX = 400;

export interface RunPromptInput {
  name: string;
  instruction: string;
  allowChanges: boolean;
  scheduledFor: number;
  late: boolean;
  now: number;
  tz?: string;
  /** This run's write grant. Required when `allowChanges`; never written into a read-only prompt. */
  grant?: string;
}

/** The instruction wrapped for an unattended run, with the reply format `parseRunOutput` reads. */
export function buildRunPrompt(i: RunPromptInput): string {
  const tz = i.tz ?? systemTimeZone();
  if (i.allowChanges && !i.grant) throw new Error('buildRunPrompt: an allowChanges run needs its grant');
  const now = localParts(i.now, tz);
  const lines = [
    `This runs unattended for the routine "${i.name}" — nobody is watching, so do not ask questions; do what you can and report.`,
    'Use the connected platforms (find_connected_tools / use_connected_tool) to get what you need.',
    `It is now ${formatLocalDate(i.now, tz)} ${now.y}, ${formatLocalTime(i.now, tz)} local time (${tz}).`,
  ];
  if (i.late) {
    lines.push(`This was due at ${formatLocalTime(i.scheduledFor, tz)} (${formatLocalDate(i.scheduledFor, tz)}) and runs late — say so in the summary.`);
  }
  if (i.allowChanges) {
    lines.push(
      'Only make the changes the instruction asks for.',
      // A direct connected tool with a strict input schema may drop an unknown key before the
      // daemon sees it; use_connected_tool's `arguments` always reach the hub intact.
      `Make every change through use_connected_tool, and put "${ROUTINE_GRANT_ARG}": "${i.grant}" inside its "arguments" object so it runs without asking (a change made any other way waits for an on-screen approval nobody will give).`,
      "List every change you made under a 'Changes made' heading in DETAILS; if a step fails, do not retry — list it under 'Not done'.",
    );
  } else {
    lines.push('Do not send, post or change anything — this run is read-only. If the instruction asks for a change, say in DETAILS what you would do instead.');
  }
  lines.push(
    '',
    'Reply in exactly this format:',
    'SUMMARY: <at most 2 short sentences for Yuri to say aloud, plain words, no markdown>',
    'DETAILS:',
    '<markdown with the full findings>',
    '',
    'The instruction:',
    i.instruction,
  );
  return lines.join('\n');
}

type Marker = { kind: 'summary' | 'details'; rest: string };

/** `SUMMARY: x`, `**SUMMARY:** x`, `## Summary` (and the same for DETAILS), any case. A plain
 *  "Summary" without a colon, bold or heading is prose, not a marker. */
function matchMarker(line: string): Marker | null {
  const heading = /^\s*#{1,6}\s*(summary|details)\s*:?\s*$/i.exec(line);
  if (heading) return { kind: heading[1].toLowerCase() as Marker['kind'], rest: '' };
  const bold = /^\s*\*\*(summary|details)\s*:?\s*\*\*\s*:?\s*(.*)$/i.exec(line);
  if (bold) return { kind: bold[1].toLowerCase() as Marker['kind'], rest: bold[2] };
  const plain = /^\s*(summary|details)\s*:\s*(.*)$/i.exec(line);
  if (plain) return { kind: plain[1].toLowerCase() as Marker['kind'], rest: plain[2] };
  return null;
}

function stripMarkdown(s: string): string {
  return s
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*)/gm, '')
    .replace(/[*`]/g, '');
}

function firstSentences(s: string, n: number): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.split(/(?<=[.!?])\s+/).slice(0, n).join(' ');
}

export function clampSummary(s: string, max: number = SUMMARY_MAX): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  let cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  if (space > 0) cut = cut.slice(0, space);
  return `${cut.trimEnd()}…`;
}

/** Splits a run's reply into the spoken summary and the dashboard details. Without markers the
 *  first two sentences become the summary and the whole reply the details. */
export function parseRunOutput(text: string): { summary: string; detailsMd: string } {
  const lines = (text ?? '').split(/\r?\n/);
  let sIdx = -1, dIdx = -1;
  let sRest = '', dRest = '';
  lines.forEach((line, idx) => {
    const m = matchMarker(line);
    if (!m) return;
    if (m.kind === 'summary' && sIdx < 0 && dIdx < 0) { sIdx = idx; sRest = m.rest; }
    else if (m.kind === 'details' && dIdx < 0) { dIdx = idx; dRest = m.rest; }
  });
  const summarise = (s: string) => clampSummary(stripMarkdown(s));

  if (sIdx < 0 && dIdx < 0) {
    const whole = text.trim();
    return { summary: clampSummary(firstSentences(stripMarkdown(whole), 2)), detailsMd: whole };
  }

  const join = (from: number, to: number, first: string) =>
    [first, ...lines.slice(from + 1, to)].join('\n').trim();

  if (sIdx >= 0 && dIdx >= 0) {
    return { summary: summarise(join(sIdx, dIdx, sRest)), detailsMd: join(dIdx, lines.length, dRest) };
  }
  if (sIdx >= 0) {
    // SUMMARY with no DETAILS: the first paragraph is the summary, the rest the details.
    const body = join(sIdx, lines.length, sRest);
    const brk = body.search(/\n\s*\n/);
    if (brk < 0) return { summary: summarise(body), detailsMd: '' };
    return { summary: summarise(body.slice(0, brk)), detailsMd: body.slice(brk).trim() };
  }
  // DETAILS with no SUMMARY: summarise whatever came before it, else the details themselves.
  const before = lines.slice(0, dIdx).join('\n').trim();
  const details = join(dIdx, lines.length, dRest);
  return { summary: clampSummary(firstSentences(stripMarkdown(before || details), 2)), detailsMd: details };
}

export const AUTO_APPROVED_HEADING = '## Changes Yuri approved automatically';
const AUTO_APPROVED_MAX = 30;

/** The run's details plus a section the daemon builds from its grant: every change approved
 *  without a click. The agent's own "Changes made" stays as written; this one does not depend on it. */
export function appendAutoApproved(detailsMd: string, actions: readonly string[]): string {
  if (actions.length === 0) return detailsMd;
  const shown = actions.slice(0, AUTO_APPROVED_MAX).map((a) => `- ${a.replace(/\s+/g, ' ').trim()}`);
  if (actions.length > AUTO_APPROVED_MAX) shown.push(`- …and ${actions.length - AUTO_APPROVED_MAX} more`);
  const section = [AUTO_APPROVED_HEADING, ...shown].join('\n');
  const body = detailsMd.trim();
  return body ? `${body}\n\n${section}` : section;
}
