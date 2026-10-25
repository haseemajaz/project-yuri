// apps/daemon/src/brain/claude/argv.ts
//
// The argv for one Claude Code run: the permission profile's flags (pure) and the whole command line.
// Everything that enters argv is validated first; `-p` is a bare boolean flag, so the prompt
// is the LAST element, after `--`: a prompt that starts with `-` can never be parsed as an option. No token or secret ever goes in argv.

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
function runFilesDeny(runsDir: string): string[] {
  // Claude permission rules: `//abs/path` is an absolute filesystem path (one slash is project-relative).
  const glob = `/${runsDir}/**`;
  return ['Read', 'Grep', 'Glob'].map((t) => `${t}(${glob})`);
}

export function claudeProfileArgs(profile: ProfileName, mcpConfig: string | null, runsDir: string = BRAIN_RUNS_DIR): string[] {
  const base = ['--permission-mode', 'default'];
  if (profile === 'summary') {
    // No tools at all, no MCP, one turn: a roll-up reads only its prompt.
    return [...base, '--tools', '', '--strict-mcp-config', '--max-turns', '1'];
  }
  // The prompt tool points at the `yuri` MCP server; without its config every prompt would fail.
  if (!mcpConfig) throw new Error(`Claude profile ${profile} needs an mcp config`);
  let denied: string[];
  switch (profile) {
    case 'readonly':
      denied = [...EDIT_TOOLS, ...SUBAGENT_TOOLS, 'AskUserQuestion', ...runFilesDeny(runsDir)];
      break;
    case 'routine-allow':
      // Edits stay allowed to ask; the routine auto-approver answers them (once).
      denied = [...SUBAGENT_TOOLS, 'AskUserQuestion', ...runFilesDeny(runsDir)];
      break;
    default:
      // Sub-agent calls reach the prompt tool (F0), so they ask on screen; the form tool has no card.
      denied = ['AskUserQuestion'];
  }
  const args = [...base, '--disallowedTools', ...denied];
  args.push('--allowedTools', 'mcp__yuri', '--permission-prompt-tool', PROMPT_TOOL, '--mcp-config', mcpConfig);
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

  const argv = ['-p', '--output-format', 'stream-json', '--verbose', '--model', model];
  const effort = i.model.effort;
  if (effort && EFFORTS.has(effort)) argv.push('--effort', effort);
  argv.push(i.resume ? '--resume' : '--session-id', i.sessionId);
  argv.push('--settings', i.settingsFile);
  argv.push(...claudeProfileArgs(i.profile, i.mcpConfig));
  if (i.briefFile && !i.resume) argv.push('--append-system-prompt-file', i.briefFile);
  // Nothing after the prompt, and every variadic list is already closed by `--`.
  argv.push('--', prompt);
  return argv;
}
