import type { MemoryEntry } from '@yuri/memory-engine';
import type { Plan } from '@yuri/memory-engine';

const OPEN_STATUSES = new Set(['pending', 'active']);

/**
 * Renders the federated-memory block injected into the system instruction.
 * Includes all preferences and any open (pending/active) tasks & jobs.
 * Facts and closed tasks/jobs are excluded. Returns '' when nothing qualifies.
 */
export function buildActiveMemoryBlock(memories: MemoryEntry[]): string {
  const preferences = memories.filter((m) => m.type === 'preference');
  const openWork = memories.filter(
    (m) => (m.type === 'task' || m.type === 'job') && m.status !== undefined && OPEN_STATUSES.has(m.status),
  );

  if (preferences.length === 0 && openWork.length === 0) {
    return '';
  }

  const sections: string[] = ['--- ACTIVE MEMORY ---'];

  if (preferences.length > 0) {
    sections.push('Standing preferences:');
    for (const p of preferences) {
      sections.push(`- ${p.content}`);
    }
  }

  if (openWork.length > 0) {
    sections.push('Open tasks & jobs (use update_memory_status with the id):');
    for (const w of openWork) {
      sections.push(`- [${w.id}] (${w.status}) ${w.content}`);
    }
  }

  return sections.join('\n');
}

export interface SystemInstructionParts {
  basePrompt: string;
  identity?: string;
  policy?: string;
  playbook?: string;
  userProfile?: string;
  /** Pre-formatted block from buildActiveMemoryBlock (already includes its header), or '' */
  activeMemory?: string;
  /** Pre-formatted active-plan block from buildActivePlanBlock (already includes its header), or '' */
  activePlan?: string;
  /** Pre-formatted connected-MCP block (already includes its header), or '' */
  mcpContext?: string;
}

/** Assembles the final system instruction in fixed order, omitting empty sections. */
export function buildSystemInstruction(parts: SystemInstructionParts): string {
  const sections: string[] = [parts.basePrompt];

  if (parts.identity) sections.push(parts.identity);
  if (parts.policy) sections.push(parts.policy);
  if (parts.playbook) sections.push(parts.playbook);
  if (parts.userProfile) sections.push(`--- USER PROFILE (user.md) ---\n${parts.userProfile}`);
  if (parts.activeMemory) sections.push(parts.activeMemory);
  if (parts.activePlan) sections.push(parts.activePlan);
  if (parts.mcpContext) sections.push(parts.mcpContext);

  return sections.join('\n\n');
}

/** Renders the active plan block injected into the system instruction. '' if no active plan. */
export function buildActivePlanBlock(plan: Plan | undefined): string {
  if (!plan || plan.status !== 'active') return '';
  const lines: string[] = ['--- ACTIVE PLAN ---', `Goal: ${plan.goal}`, 'Steps:'];
  for (const step of plan.steps) {
    const note = step.note ? ` — ${step.note}` : '';
    lines.push(`- [${step.status}] (${step.id}) ${step.description}${note}`);
  }
  return lines.join('\n');
}
