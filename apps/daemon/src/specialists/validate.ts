import * as path from 'node:path';
import type { BrainCapabilities } from '../brain/brain';
import type { BrainId, ReasoningEffort, Specialist, SpecialistInput, SpecialistPermission } from '@yuri/shared-types';

export interface AgentFacts {
  agent: BrainId;
  state: string;
  detail?: string;
  capabilities: BrainCapabilities;
  models: Array<{ id: string; efforts: ReasoningEffort[] }>;
}

const AGENT_LABELS: Record<BrainId, string> = {
  opencode: 'opencode',
  claude: 'Claude Code',
  agy: 'Antigravity',
  codex: 'Codex',
};

function inside(child: string, parent: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

export function checkAgainstAgent(
  input: SpecialistInput,
  facts: AgentFacts | undefined,
  projectDirs: string[],
  connectedIds: string[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!facts || facts.agent !== input.agent) {
    errors.agent = 'This agent is unavailable';
    return errors;
  }
  if (!facts.models.some((model) => model.id === input.model)) errors.model = 'This model is not offered by the selected agent';
  // "default" is no effort choice at all (opencode: no variant), so every model takes it; opencode
  // lists only real variants and would otherwise refuse Default on every model.
  if (input.agent !== 'agy' && input.effort !== 'default' && !facts.models.find((model) => model.id === input.model)?.efforts.includes(input.effort)) {
    errors.effort = 'This effort is not offered for the selected model';
  }
  const support = levelSupport(facts)[input.permission];
  if (!support.ok) errors.permission = support.why ?? 'This permission level is not supported';
  if (input.folders.some((folder) => !projectDirs.some((projectDir) => inside(folder, projectDir)))) {
    errors.folders = 'Every folder must be inside one of your project folders';
  }
  if (input.connectors.some((id) => !connectedIds.includes(id))) errors.connectors = 'Choose only connected integrations';
  return errors;
}

export function levelSupport(facts: AgentFacts | undefined): Record<SpecialistPermission, { ok: boolean; why?: string }> {
  const capabilities = facts?.capabilities;
  return {
    readonly: capabilities?.enforcedReadonly
      ? { ok: true }
      : { ok: false, why: "This agent can't keep a read-only run from editing your files" },
    ask: capabilities && capabilities.approvals !== 'none'
      ? { ok: true }
      : { ok: false, why: 'This agent cannot ask you to approve requests' },
    edits: capabilities?.auditedEdits && capabilities.approvals !== 'none'
      ? { ok: true }
      : { ok: false, why: "This agent's edits can't be recorded for your review" },
  };
}

export function runRefusal(specialist: Specialist, facts: AgentFacts | undefined): string | null {
  const label = AGENT_LABELS[specialist.agent];
  if (!facts || facts.state === 'failed') {
    const detail = facts?.detail ?? 'is unavailable';
    return `The ${specialist.name} runs on ${label}, which ${detail}`;
  }
  const support = levelSupport(facts)[specialist.permission];
  if (!support.ok) {
    if (specialist.permission === 'readonly') return `The ${specialist.name} runs on ${label}, which can't keep a read-only run from editing your files`;
    if (specialist.permission === 'edits') return `The ${specialist.name} runs on ${label}, whose edits can't be recorded for your review`;
    return `The ${specialist.name} runs on ${label}, which can't ask you to approve requests`;
  }
  return null;
}
