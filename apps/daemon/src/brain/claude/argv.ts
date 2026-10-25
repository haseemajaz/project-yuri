// apps/daemon/src/brain/claude/argv.ts
//
// The argv for one Claude Code run: the permission profile's flags (pure) and the whole command line.
// Everything that enters argv is validated first; the prompt is the value right after `-p`, so a
// prompt that starts with `-` is still read as the prompt. No token or secret ever goes in argv.

import type { TierModel } from '../brain-choice';
import type { ProfileName } from '../permission-profiles';
import { BRAIN_RUNS_DIR } from '../run-files';

const MODEL_RE = /^[A-Za-z0-9][\w.\-[\]]*$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const PROMPT_TOOL = 'mcp__yuri__approval_prompt';

const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
// Both names: which one --disallowedTools matches is checked live (C4); denying both is harmless.
const SUBAGENT_TOOLS = ['Task', 'Agent'];

/** Deny reading Yuri's own run files (briefs, MCP configs) — a think must not read them. */
function runFilesDeny(): string[] {
  const glob = `${BRAIN_RUNS_DIR}/**`;
  return ['Read', 'Grep', 'Glob'].map((t) => `${t}(${glob})`);
}

export function claudeProfileArgs(profile: ProfileName, mcpConfig: string | null): string[] {
  const base = ['--permission-mode', 'default'];
  if (profile === 'summary') {
    // No tools at all, no MCP, one turn: a roll-up reads only its prompt.
    return [...base, '--tools', '', '--strict-mcp-config', '--max-turns', '1'];
  }
  let denied: string[];
  switch (profile) {
    case 'readonly':
      denied = [...EDIT_TOOLS, ...SUBAGENT_TOOLS, 'AskUserQuestion', ...runFilesDeny()];
      break;
    case 'routine-allow':
      // Edits stay allowed to ask; the routine auto-approver answers them (once).
      denied = [...SUBAGENT_TOOLS, 'AskUserQuestion', ...runFilesDeny()];
      break;
    default:
      // Sub-agent calls reach the prompt tool (F0), so they ask on screen; the form tool has no card.
      denied = ['AskUserQuestion'];
  }
  const args = [...base, '--disallowedTools', ...denied];
  if (mcpConfig) {
    args.push('--allowedTools', 'mcp__yuri', '--permission-prompt-tool', PROMPT_TOOL, '--mcp-config', mcpConfig);
  } else {
    args.push('--permission-prompt-tool', PROMPT_TOOL);
  }
  return args;
}

export interface ClaudeArgvInput {
  prompt: string;
  sessionId: string;
  resume?: boolean;
  model: TierModel;
  profile: ProfileName;
  mcpConfig: string | null;
  briefFile?: string;
  /** The brief's text, prepended to the prompt on resume (the file flag is ignored then). */
  briefText?: string;
  settingsFile: string;
}

export function claudeArgv(i: ClaudeArgvInput): string[] {
  const model = i.model.model || 'sonnet';
  if (!MODEL_RE.test(model)) throw new Error(`invalid Claude model id: ${JSON.stringify(model)}`);
  if (!UUID_RE.test(i.sessionId)) throw new Error('invalid Claude session id');

  let prompt = i.prompt;
  if (i.resume && i.briefText) prompt = `${i.briefText}\n\n## Your task\n${i.prompt}`;

  const argv = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--model', model];
  const effort = i.model.effort;
  if (effort && EFFORTS.has(effort)) argv.push('--effort', effort);
  argv.push(i.resume ? '--resume' : '--session-id', i.sessionId);
  argv.push('--settings', i.settingsFile);
  argv.push(...claudeProfileArgs(i.profile, i.mcpConfig));
  if (i.briefFile && !i.resume) argv.push('--append-system-prompt-file', i.briefFile);
  return argv;
}
