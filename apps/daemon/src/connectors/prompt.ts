import type { ConnectorView } from './hub';

/** What Yuri is told about connectors: who is connected (and how to use it), who needs a fix, who is not set up. */
export interface ConnectorsPromptInput {
  connected: Array<{ name: string; usage: string }>;
  attention: Array<{ name: string; problem: string }>;
  available: string[];
}

/** Collapses whitespace (no newline can forge prompt structure) and caps length. */
function clean(s: string, max: number): string {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

const PROBLEMS: Partial<Record<ConnectorView['status'], string>> = {
  needs_auth: 'needs signing in again',
  error: 'has an error',
  not_installed: "isn't installed",
  connecting: 'is still connecting',
};

/** Pure: connector views → the three lists, each sorted by name. */
export function connectorsPromptInput(views: ConnectorView[]): ConnectorsPromptInput {
  const connected: ConnectorsPromptInput['connected'] = [];
  const attention: ConnectorsPromptInput['attention'] = [];
  const available: string[] = [];
  for (const v of views) {
    const name = clean(v.manifest.name, 60);
    if (v.status === 'connected') connected.push({ name, usage: clean(v.manifest.usage ?? v.manifest.description, 300) });
    else if (v.status === 'disconnected') available.push(name);
    else {
      const problem = PROBLEMS[v.status];
      if (problem) attention.push({ name, problem: clean(problem, 80) });
    }
  }
  connected.sort(byName);
  attention.sort(byName);
  available.sort((a, b) => a.localeCompare(b));
  return { connected, attention, available };
}

/** A stable string of membership + problems (not usage text), to tell whether anything changed. */
export function connectorsSignature(input: ConnectorsPromptInput): string {
  // `connecting` is transient: signed as not-connected (as if still disconnected), so the flip costs no notice.
  const connecting = input.attention.filter((a) => a.problem === PROBLEMS.connecting).map((a) => a.name);
  return JSON.stringify([
    input.connected.map((c) => c.name),
    input.attention.filter((a) => a.problem !== PROBLEMS.connecting).map((a) => `${a.name}:${a.problem}`),
    [...input.available, ...connecting].sort((a, b) => a.localeCompare(b)),
  ]);
}

/** Tell the live session only when the signature moved from what it was last told. */
export function shouldNotify(prevSig: string | null, nextSig: string): boolean {
  return prevSig !== nextSig;
}

/** The thinker's short section: connected platforms only. Empty when none, so nothing is added. */
export function connectorsThinkerContext(input: ConnectorsPromptInput): string {
  if (!input.connected.length) return '';
  return [
    '--- CONNECTED PLATFORMS ---',
    ...input.connected.map((c) => `- ${c.name} — ${c.usage}`),
    'Use the yuri MCP tools for these platforms; writes ask the user on screen.',
  ].join('\n');
}
