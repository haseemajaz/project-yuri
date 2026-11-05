// apps/daemon/src/projects/bootstrap.ts
//
// The first time she works in a project, she studies it once with the user's
// opencode (their providers, not Gemini quota) and seeds its notes. The daemon
// writes the files — opencode only answers.

export const BOOTSTRAP_PROMPT = [
  'Study this repository READ-ONLY (do not edit, create or delete any file, and do not run commands that change anything).',
  'Then answer with EXACTLY these five markdown sections and nothing else:',
  '## Overview — 2-4 bullets: what this project is and who it is for.',
  '## Architecture — 5-12 bullets: the main parts, how they talk to each other, where the entry points are. Cite file paths.',
  '## Conventions — 3-10 bullets: languages, package manager, test/build commands, code style and rules a contributor must follow (check README, CONTRIBUTING, CLAUDE.md, AGENTS.md if present). Cite file paths.',
  '## Gotchas — 3-8 bullets: common pitfalls, non-obvious requirements, things that break silently or confuse newcomers. (e.g. "Editing packages/*/src without rebuilding causes stale type errors in the daemon.")',
  '## Key Invariants — 2-5 bullets: rules that must NEVER be violated when making changes. (e.g. "All WS message types must be handled on both daemon and renderer sides.")',
  'Every bullet is one self-contained line starting with "- ".',
].join('\n');

const SECTIONS = ['overview', 'architecture', 'conventions', 'gotchas', 'keyinvariants'] as const;

export function parseBootstrapAnswer(text: string): Record<(typeof SECTIONS)[number], string[]> {
  const out: Record<(typeof SECTIONS)[number], string[]> = {
    overview: [],
    architecture: [],
    conventions: [],
    gotchas: [],
    keyinvariants: [],
  };
  let current: (typeof SECTIONS)[number] | null = null;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const h = line.match(/^#{1,4}\s+(.+?)\s*$/);
    if (h) {
      const name = h[1].toLowerCase().replace(/[^a-z]/g, '');
      current = (SECTIONS as readonly string[]).includes(name) ? (name as (typeof SECTIONS)[number]) : null;
      continue;
    }
    const b = line.match(/^\s*[-*]\s+(.+)$/);
    if (current && b) out[current].push(b[1].trim());
  }
  return out;
}

const DAY_MS = 86_400_000;

export function shouldBootstrap(o: { hasArchitecture: boolean; lastAttemptAt?: number; now: number; running: boolean }): boolean {
  if (o.hasArchitecture || o.running) return false;
  return o.lastAttemptAt === undefined || o.now - o.lastAttemptAt >= DAY_MS;
}
