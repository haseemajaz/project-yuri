import * as path from 'node:path';
import type { BrainId, ReasoningEffort, Specialist } from '@yuri/shared-types';
import type { ProfileName } from '../brain/permission-profiles';

export interface SpecialistRun {
  id: string;
  name: string;
  agent: BrainId;
  model: string;
  effort: ReasoningEffort;
  instructions: string;
  profile: ProfileName;
  folders: string[];
  connectors: string[];
  skills: string[];
  /** The run's hard ceiling (its time limit); the router also stops it after SPECIALIST_IDLE_MS with no step. */
  timeLimitMs: number;
}

export function toSpecialistRun(specialist: Specialist): SpecialistRun {
  return {
    id: specialist.id,
    name: specialist.name,
    agent: specialist.agent,
    model: specialist.model,
    effort: specialist.effort,
    instructions: specialist.instructions,
    // Not `default`: on opencode that profile lets edits, shell and sub-agents run unasked, which
    // breaks "Asks first". `routine-allow` makes each of them ask, and with no grant bound to the
    // run (grants are routine runs only until plan 2's specialist grant) every ask is a card.
    profile: specialist.permission === 'readonly' ? 'readonly' : 'routine-allow',
    folders: specialist.folders,
    connectors: specialist.connectors,
    skills: specialist.skills,
    timeLimitMs: specialist.timeLimitMin * 60_000,
  };
}

export function resolveSpecialistCwd(
  specialist: Pick<SpecialistRun, 'folders' | 'name'>,
  requested: string | undefined,
  workspace: string,
): { ok: true; cwd: string } | { ok: false; error: string } {
  const folders = specialist.folders.map((folder) => path.resolve(folder));
  if (!requested) return { ok: true, cwd: folders[0] ?? path.resolve(workspace) };

  const cwd = path.resolve(requested);
  const allowed = folders.some((folder) => {
    const relative = path.relative(folder, cwd);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
  });
  if (!allowed) return { ok: false, error: `The ${specialist.name} only works in ${folders.join(', ')}` };
  return { ok: true, cwd };
}

export function roleBlock(specialist: Pick<SpecialistRun, 'name' | 'instructions' | 'skills'>): string {
  const role = `## Your role: ${specialist.name}\n${specialist.instructions}`;
  return specialist.skills.length
    ? `${role}\n\nUse these skills when relevant: ${specialist.skills.join(', ')}`
    : role;
}
