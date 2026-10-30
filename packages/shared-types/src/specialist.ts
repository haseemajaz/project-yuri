import type { BrainId, ReasoningEffort } from './config';

export type SpecialistPermission = 'readonly' | 'ask' | 'edits';
export interface Specialist {
  id: string; name: string; initials: string; goodAt: string; instructions: string;
  agent: BrainId; model: string; effort: ReasoningEffort; permission: SpecialistPermission;
  folders: string[]; connectors: string[]; skills: string[]; enabled: boolean;
  source: { kind: 'claude-agent' | 'opencode-agent'; path: string; importedAt: number; sha256: string } | null;
  createdAt: number; updatedAt: number; changedBy: 'user' | 'yuri';
}
export type SpecialistInput = Pick<Specialist, 'name' | 'goodAt' | 'instructions' | 'agent' | 'model' | 'effort' | 'permission' | 'folders' | 'connectors' | 'skills'> & { initials?: string };
export const SPECIALIST_LIMITS = { name: 40, initials: 2, goodAt: 160, instructions: 8000 } as const;

export function initialsFor(name: string): string {
  return name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join('');
}

export function validateSpecialistInput(
  i: unknown,
): { ok: true; value: SpecialistInput } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  if (!i || typeof i !== 'object' || Array.isArray(i)) return { ok: false, errors: { input: 'Input must be an object' } };
  const v = i as Record<string, unknown>;
  const string = (key: string, required: boolean, max: number) => {
    if (typeof v[key] !== 'string' || (required && !(v[key] as string).trim())) errors[key] = `${key} is required`;
    else if ((v[key] as string).length > max) errors[key] = `${key} must be at most ${max} characters`;
  };
  string('name', true, SPECIALIST_LIMITS.name);
  string('goodAt', true, SPECIALIST_LIMITS.goodAt);
  string('instructions', true, SPECIALIST_LIMITS.instructions);
  if (v.initials !== undefined && (typeof v.initials !== 'string' || !v.initials.trim() || v.initials.length > SPECIALIST_LIMITS.initials)) errors.initials = 'initials must be at most 2 characters';
  if (!['opencode', 'claude', 'agy'].includes(String(v.agent))) errors.agent = 'Unknown agent';
  if (typeof v.model !== 'string' || !v.model.trim()) errors.model = 'model is required';
  if (!['default', 'low', 'medium', 'high', 'xhigh', 'max'].includes(String(v.effort))) errors.effort = 'Unknown effort';
  if (!['readonly', 'ask', 'edits'].includes(String(v.permission))) errors.permission = 'Unknown permission';
  for (const key of ['folders', 'connectors', 'skills']) {
    if (!Array.isArray(v[key]) || !(v[key] as unknown[]).every((x) => typeof x === 'string')) errors[key] = `${key} must be an array of strings`;
  }
  if (Array.isArray(v.folders) && v.folders.some((x) => typeof x !== 'string' || !x.startsWith('/'))) errors.folders = 'folders must be absolute paths';
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name: (v.name as string).trim(),
      initials: typeof v.initials === 'string' ? v.initials.trim().toUpperCase() : initialsFor(v.name as string),
      goodAt: (v.goodAt as string).trim(),
      instructions: v.instructions as string,
      agent: v.agent as BrainId,
      model: v.model as string,
      effort: v.effort as ReasoningEffort,
      permission: v.permission as SpecialistPermission,
      folders: v.folders as string[],
      connectors: v.connectors as string[],
      skills: v.skills as string[],
    },
  };
}
