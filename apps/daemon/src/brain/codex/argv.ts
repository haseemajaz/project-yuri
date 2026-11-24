// apps/daemon/src/brain/codex/argv.ts
//
// Builds argv for `codex exec`. See agy/argv.ts for the same pattern.

import type { TierModel } from '../brain-choice';
import type { ProfileName } from '../permission-profiles';

const PLAIN_ID = /^[A-Za-z0-9][\w.\-]*$/;

/** Minimal set of fields we pass to codex exec. */
export interface CodexArgvOptions {
  /** The prompt to send. */
  prompt: string;
  /** The model to use (e.g. gpt-4o, o3). */
  model: TierModel;
  /** Permission profile. */
  profile: ProfileName;
  /** Hard timeout in ms. */
  hardMs: number;
  /** Resume an existing conversation/thread. */
  conversationId?: string;
  /** Brief text from the yuri plugin (prepended to prompt). */
  brief?: string;
}

/**
 * Build argv for `codex exec`. Returns the arguments (without the binary).
 * Throws on an invalid model id.
 */
export function codexArgv(o: CodexArgvOptions): string[] {
  const modelId = o.model.model;
  if (!modelId || !PLAIN_ID.test(modelId)) {
    throw new Error(`Invalid Codex model id: ${JSON.stringify(modelId)}`);
  }

  const args = ['exec'];

  // Model
  args.push('-m', modelId);

  // Output as JSONL for streaming
  args.push('--json');

  // Sandbox/approval policy based on profile
  if (o.profile === 'readonly') {
    args.push('-s', 'read-only');
  } else if (o.profile === 'routine-allow') {
    // Auto-approve in workspace-write sandbox (like agy's hook)
    args.push('-s', 'workspace-write');
    args.push('--approve-for-me');
  } else {
    // Default: ask for approval on shell commands
    args.push('-s', 'workspace-write');
  }

  // Timeout - convert ms to seconds for codex (it doesn't have a direct timeout flag)
  // We'll enforce timeout at the process level instead

  // Resume conversation
  if (o.conversationId) {
    if (!PLAIN_ID.test(o.conversationId)) {
      throw new Error(`Invalid Codex conversation id: ${JSON.stringify(o.conversationId)}`);
    }
    args.push('resume', '--last');
    // Note: codex exec resume --last resumes the most recent; for specific id we'd need different handling
    // For now, we use --last and track conversationId separately
  }

  // Brief is prepended to the prompt
  const fullPrompt = o.brief ? `${o.brief}\n\n---\n\n${o.prompt}` : o.prompt;

  // Prompt goes last (or stdin)
  args.push(fullPrompt);

  return args;
}

/** Environment variables for codex runs. */
export function codexEnv(): Record<string, string> {
  return {
    // Disable telemetry
    CODEX_TELEMETRY: '0',
    // Ensure non-interactive
    CODEX_NON_INTERACTIVE: '1',
  };
}