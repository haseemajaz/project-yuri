// apps/daemon/src/harness/brief.ts
//
// Structured brief builder and reply parser for Yuri's harness layer (H1).
// Provides one consistent contract (Goal, Workspace, Context, Rules, Done When,
// Check, Reply, Unknown) across all brain runs.

import type { ProfileName } from '../brain/permission-profiles';

export const CONTEXT_BYTE_BUDGET = 4096;
export const FAST_CONTEXT_BYTE_BUDGET = 2048;
export const MAX_CONTEXT_BYTE_BUDGET = 8192;
export const SPOKEN_MAX_CHARS = 400;

export interface BriefInput {
  kind: 'think' | 'job' | 'routine';
  /** The user's request verbatim. */
  task: string;
  /** Directory where the run takes place, or undefined for in-memory/temp reasoning. */
  workspace?: string;
  /** Permission profile: readonly, routine-allow, or default. */
  profile?: ProfileName;
  /** Standing context: recall, project memory, connectors. */
  context?: string;
  /** Applicable skills or tips. */
  skills?: string[];
  /** Optional execution budget. */
  budget?: { maxCostUsd?: number; timeoutMs?: number };
  /** Deterministic check instruction (jobs only). */
  check?: string;
  /** Reasoning tier: controls scratchpad depth and context budget. Defaults to 'deep'. */
  tier?: 'fast' | 'deep' | 'max';
}

function contextBudgetForTier(tier: 'fast' | 'deep' | 'max'): number {
  switch (tier) {
    case 'fast': return FAST_CONTEXT_BYTE_BUDGET;
    case 'max': return MAX_CONTEXT_BYTE_BUDGET;
    default: return CONTEXT_BYTE_BUDGET;
  }
}

function reasoningSection(tier: 'fast' | 'deep' | 'max'): string | null {
  if (tier === 'fast') return null;
  const steps = [
    '1. GATHER: List the specific files, data points, or evidence you examined.',
    '2. ANALYZE: State your key observations, patterns, and any contradictions found.',
    '3. CONCLUDE: State your answer and the reasoning chain that supports it, citing file paths or line numbers.',
  ];
  if (tier === 'max') {
    steps.push('4. ALTERNATIVES: List 2–3 alternative approaches you considered and why you rejected them.');
  }
  return 'Before writing your Reply, work through these steps in this section:\n' + steps.join('\n') +
    '\nThis section is for your own structured thinking — it will not be spoken aloud.';
}

function replyContract(tier: 'fast' | 'deep' | 'max'): string {
  if (tier === 'fast') {
    return 'Reply in exactly this format:\nSPOKEN: <1–2 short sentences for Yuri to say aloud, plain words, no markdown. Must contain the direct answer.>\nOmit DETAILS if the answer is trivial.';
  }
  const base = 'Reply in exactly this format:\nSPOKEN: <1–2 short sentences for Yuri to say aloud, plain words, no markdown. Must contain the direct answer.>\nDETAILS:\n<markdown with your complete findings, reasoning, or answer>\n<Every factual claim about code, files, or data must cite a file path, line number, or command output. Unsupported claims must be flagged as [assumption].>';
  if (tier === 'max') {
    return base + '\n<Include a ## Alternatives considered section listing 2–3 approaches you evaluated and why you chose this one.>';
  }
  return base;
}

/** Clamps a context string to the given byte budget. */
export function clampContextBytes(context: string, budget = CONTEXT_BYTE_BUDGET): string {
  const trimmed = (context ?? '').trim();
  if (!trimmed) return '';
  const buf = Buffer.from(trimmed, 'utf8');
  if (buf.length <= budget) return trimmed;

  // Find a clean boundary within the budget
  const truncatedBuf = buf.subarray(0, budget - 60);
  let safeStr = truncatedBuf.toString('utf8');
  // Avoid malformed trailing characters
  const lastNewline = safeStr.lastIndexOf('\n');
  if (lastNewline > safeStr.length * 0.7) {
    safeStr = safeStr.slice(0, lastNewline);
  }
  return `${safeStr.trimEnd()}\n\n[...context truncated to stay within byte budget...]`;
}

/** Rules section based on the permission profile. */
function profileRules(profile?: ProfileName): string {
  switch (profile) {
    case 'readonly':
      return 'Read-only run: do not create, modify, or delete any files or directories. Do not execute commands with side-effects or mutations. If a change is needed, describe what you would do in DETAILS instead.';
    case 'routine-allow':
      return "Routine-allow run: file edits and connector writes within the routine's scope proceed automatically. Shell commands and subagents are NOT pre-approved and will wait for user confirmation on screen (avoid them unless essential).";
    case 'default':
    default:
      return 'Default permissions: inspect files and plan freely. File edits, shell commands, and destructive actions will prompt the user for approval on screen.';
  }
}

/** Done When criteria per run kind. */
function doneWhenCriteria(kind: BriefInput['kind']): string {
  switch (kind) {
    case 'think':
      return "You have answered the user's question directly with clear reasoning and evidence.";
    case 'routine':
      return 'All information requested by the routine is gathered and reported.';
    case 'job':
      return 'The requested build, refactoring, or code changes are fully implemented.';
  }
}

/**
 * Builds the structured brief Markdown for a run.
 */
export function buildBrief(i: BriefInput): string {
  const sections: string[] = [];
  const tier = i.tier ?? 'deep';

  // 1. Goal (verbatim)
  sections.push('# Goal', i.task.trim());

  // 2. Workspace
  const wsText = i.workspace?.trim()
    ? i.workspace.trim()
    : 'Neutral workspace: in-memory reasoning; do not write files.';
  sections.push('# Workspace', wsText);

  // 3. Context (budgeted)
  const clampedContext = clampContextBytes(i.context ?? '', contextBudgetForTier(tier));
  if (clampedContext) {
    sections.push('# Context', clampedContext);
  }

  // 4. Skills (if any)
  if (i.skills && i.skills.length > 0) {
    sections.push('# Skills & Guidance', i.skills.map((s) => `- ${s}`).join('\n'));
  }

  // 5. Rules
  sections.push('# Rules', profileRules(i.profile));

  // 6. Done When
  sections.push('# Done when', doneWhenCriteria(i.kind));

  // 6b. Depth & Reasoning (deep and max tiers)
  if (tier === 'max') {
    sections.push('# Depth', 'Explore the problem space thoroughly before concluding. Consider edge cases, failure modes, and long-term implications.');
  }
  const reasoning = reasoningSection(tier);
  if (reasoning) {
    sections.push('# Reasoning', reasoning);
  }

  // 7. Check (jobs only)
  if (i.kind === 'job') {
    const checkText = i.check?.trim() || 'Verify that changed files compile, tests pass if available, and syntax is valid before finishing.';
    sections.push('# Check', checkText);
  }

  // 8. Reply contract
  sections.push('# Reply', replyContract(tier));

  // 9. Unknown
  sections.push(
    '# Unknown',
    'If any required information, context, or file is missing or uncertain, state the gap clearly under a heading or in DETAILS. Never invent facts, file paths, functions, or answers.',
  );

  return sections.join('\n\n');
}

type MarkerKind = 'spoken' | 'details';
interface Marker { kind: MarkerKind; rest: string }

function matchMarker(line: string): Marker | null {
  const heading = /^\s*#{1,6}\s*(spoken|summary|details)\s*:?\s*$/i.exec(line);
  if (heading) {
    const name = heading[1].toLowerCase();
    return { kind: name === 'details' ? 'details' : 'spoken', rest: '' };
  }
  const bold = /^\s*\*\*(spoken|summary|details)\s*:?\s*\*\*\s*:?\s*(.*)$/i.exec(line);
  if (bold) {
    const name = bold[1].toLowerCase();
    return { kind: name === 'details' ? 'details' : 'spoken', rest: bold[2] };
  }
  const plain = /^\s*(spoken|summary|details)\s*:\s*(.*)$/i.exec(line);
  if (plain) {
    const name = plain[1].toLowerCase();
    return { kind: name === 'details' ? 'details' : 'spoken', rest: plain[2] };
  }
  return null;
}

function stripMarkdown(s: string): string {
  return s
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s*)/gm, '')
    .replace(/[*`_]/g, '')
    .trim();
}

function firstSentences(s: string, n = 2): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const parts = flat.split(/(?<=[.!?])\s+/);
  return parts.slice(0, n).join(' ');
}

export function clampSpoken(s: string, max = SPOKEN_MAX_CHARS): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  let cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  if (space > 0) cut = cut.slice(0, space);
  return `${cut.trimEnd()}…`;
}

/**
 * Extracts the spoken response and full details from a model's reply.
 * Generalises parseRunOutput to handle SPOKEN: / SUMMARY: and DETAILS: markers.
 */
export function parseSpokenReply(text: string): { spoken: string; details?: string } {
  const raw = (text ?? '').trim();
  if (!raw) return { spoken: 'No answer was provided.' };

  const lines = raw.split(/\r?\n/);
  let sIdx = -1;
  let dIdx = -1;
  let sRest = '';
  let dRest = '';

  lines.forEach((line, idx) => {
    const m = matchMarker(line);
    if (!m) return;
    if (m.kind === 'spoken' && sIdx < 0 && dIdx < 0) {
      sIdx = idx;
      sRest = m.rest;
    } else if (m.kind === 'details' && dIdx < 0) {
      dIdx = idx;
      dRest = m.rest;
    }
  });

  if (sIdx >= 0) {
    // Collect lines between sIdx and dIdx (or end of string)
    const end = dIdx >= 0 ? dIdx : lines.length;
    const spokenLines: string[] = [];
    if (sRest.trim()) spokenLines.push(sRest.trim());
    for (let i = sIdx + 1; i < end; i++) {
      spokenLines.push(lines[i]);
    }
    const rawSpoken = spokenLines.join(' ').trim();
    const cleanSpoken = clampSpoken(stripMarkdown(rawSpoken));

    let details: string | undefined;
    if (dIdx >= 0) {
      const detailLines: string[] = [];
      if (dRest.trim()) detailLines.push(dRest.trim());
      for (let i = dIdx + 1; i < lines.length; i++) {
        detailLines.push(lines[i]);
      }
      details = detailLines.join('\n').trim();
    }
    return { spoken: cleanSpoken || clampSpoken(stripMarkdown(firstSentences(raw))), details: details || undefined };
  }

  // No markers: take first two sentences as spoken, entire text as details
  const clean = stripMarkdown(firstSentences(raw, 2));
  return {
    spoken: clampSpoken(clean) || 'Finished reasoning.',
    details: raw,
  };
}
