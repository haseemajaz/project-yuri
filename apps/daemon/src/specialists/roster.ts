import type { Specialist } from '@yuri/shared-types';

const MAX_LINES = 12;
const MAX_LINE_CHARS = 200;
const INSTRUCTION = 'Pick the one whose line fits, or the one the user named; leave `specialist` out for work none covers. Needs several? One dispatch each, same `group`, one combined answer.';

function agentLabel(agent: Specialist['agent']): string {
  if (agent === 'claude') return 'Claude Code';
  if (agent === 'agy') return 'Antigravity';
  return 'opencode';
}

function rosterLine(text: string): string {
  return text.length <= MAX_LINE_CHARS ? text : `${text.slice(0, MAX_LINE_CHARS - 1).trimEnd()}…`;
}

/** Keeps the live roster small enough to be useful within the voice prompt's fixed tool setup. */
export function rosterBlock(list: Specialist[]): string {
  if (!list.length) return '';
  const capacity = MAX_LINES - 2;
  const members = list.slice(0, capacity).map((specialist) =>
    rosterLine(`- ${specialist.name} (${agentLabel(specialist.agent)}): ${specialist.goodAt}`));
  return ['--- SPECIALISTS ---', ...members, INSTRUCTION].join('\n');
}

function escaped(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function namePattern(name: string): string {
  const clean = name.trim().replace(/^the\s+/i, '');
  return clean.split(/\s+/).map(escaped).join('\\s+');
}

/** Matches a roster name in a direct specialist parameter or a task sentence. */
export function matchSpecialistName(text: string, list: Specialist[]): Specialist | null {
  const input = text.trim();
  if (!input) return null;
  const names = [...list].sort((a, b) => b.name.length - a.name.length);
  return names.find((specialist) => {
    const pattern = namePattern(specialist.name);
    return pattern && new RegExp(`(?:^|\\b)(?:the\\s+)?${pattern}(?=$|\\b)`, 'i').test(input);
  }) ?? null;
}

const ASK = String.raw`(?:use|using|with|via|ask|have|let|get|(?:hand|give|pass|send|delegate)(?:\s+(?:it|this|that|them))?(?:\s+off|\s+over)?\s+to)(?:\s+[\w'-]+){0,2}?\s+`;

/** Finds the longest roster name explicitly requested in the task; a bare mention is not a request. */
export function namedInTask(task: string, list: Specialist[]): Specialist | null {
  const names = [...list].sort((a, b) => b.name.length - a.name.length);
  for (const specialist of names) {
    const pattern = namePattern(specialist.name);
    if (pattern && new RegExp(`\\b${ASK}(?:the\\s+)?${pattern}\\b`, 'i').test(task)) return specialist;
  }
  return null;
}
