// apps/daemon/src/projects/agent-brief.ts
//
// The compact project context prepended to every coding agent's task, so opencode,
// Claude Code and Antigravity CLI start a job knowing what Yuri knows about the repo.

export interface BriefInput {
  name: string;
  facts: string[];
  rules: string[];
  conventions: string[];
  gotchas: string[];
  relevant: Array<{ title: string; path: string; excerpt: string }>;
  recentLog: string[];
}

export function buildAgentBrief(input: BriefInput, budgetChars = 6000): string {
  const list = (title: string, items: string[]) => (items.length ? `${title}:\n${items.map((i) => `- ${i}`).join('\n')}` : '');
  const parts = [
    `## Project context (from Yuri's memory of ${input.name} — may be stale; the code wins)`,
    input.facts.join(' · '),
    list('Key rules', input.rules),
    list('Conventions', input.conventions),
    list('Gotchas', input.gotchas),
    list('Relevant notes', input.relevant.map((r) => `${r.title} (${r.path}): ${r.excerpt}`)),
    list('Recent work', input.recentLog),
  ].filter(Boolean);
  let out = '';
  for (const p of parts) {
    const next = out ? `${out}\n\n${p}` : p;
    if (next.length <= budgetChars) { out = next; continue; }
    const room = budgetChars - out.length - 4;
    if (room > 60) out = `${out}\n\n${p.slice(0, room - 2)}…`;
    break;
  }
  return out;
}

export function composeAgentPrompt(task: string, brief?: string): string {
  return brief?.trim() ? `${brief.trim()}\n\n## Your task\n${task}` : task;
}
