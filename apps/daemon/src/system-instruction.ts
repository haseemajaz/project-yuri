import type { MemoryEntry } from '@yuri/memory-engine';
import type { ConversationSummary } from '@yuri/memory-engine';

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

/**
 * Renders a digest of recent past conversations so Yuri has continuity across
 * sessions ("we talked about X yesterday"). Returns '' when there are none.
 */
export function buildRecentConversationsBlock(summaries: ConversationSummary[]): string {
  const withText = summaries.filter((s) => s.summary && s.summary.trim().length > 0);
  if (withText.length === 0) return '';
  const lines = ['--- RECENT CONVERSATIONS ---', 'Summaries of our recent sessions (most recent first):'];
  for (const s of withText) {
    lines.push(`- ${s.summary}`);
  }
  lines.push('If the user refers to something from before, search your memory with the think tool rather than guessing.');
  return lines.join('\n');
}

/**
 * Renders the project directories block so Yuri knows which user projects to work with.
 * Returns '' when none are configured.
 */
export function buildProjectDirsBlock(dirs: string[]): string {
  if (!dirs || dirs.length === 0) return '';
  const lines = [
    '--- PROJECT DIRECTORIES ---',
    'The user has granted you access to the following project directories. These are your primary workspace areas:',
    ...dirs.map((d) => `- ${d}`),
    '',
    'Use listDirectory, readFile, writeFile, searchFiles, and openPath within these directories to assist with the user\'s projects.',
  ];
  return lines.join('\n');
}

/** Minimal view of the person Yuri is currently speaking with (from PersonStore). */
export interface CurrentPerson {
  id: string;
  displayName: string | null;
  isNew: boolean;
}

/**
 * Renders the "who am I talking to" block. For a recognized person it injects
 * their name + saved profile so Yuri greets them and recalls context. For an
 * unrecognized voice it tells Yuri to find out who they are.
 */
export function buildPersonBlock(person: CurrentPerson | undefined, personMd: string | undefined): string {
  if (!person) return '';
  const lines = ['--- CURRENT SPEAKER ---'];

  if (person.isNew || !person.displayName) {
    lines.push(
      "You're hearing a voice you don't recognize yet. Naturally find out who you're speaking with " +
        '(ask their name) so you can remember them next time. Do not assume this is your primary user.',
    );
  } else {
    lines.push(`You are speaking with ${person.displayName}. Greet them naturally by name.`);
  }

  if (personMd && personMd.trim().length > 0) {
    lines.push('', `What you know about them (people/${person.id}.md):`, personMd.trim());
  }

  return lines.join('\n');
}

/**
 * Tells Yuri which provider/model she's currently running on and that she can change it,
 * so she can answer "what model are you using?" and act on "switch to Groq".
 */
export function buildModelsBlock(provider: string, primaryModel: string): string {
  return [
    '--- YOUR MODELS / CAPABILITIES ---',
    `Your reasoning ("think"), memory, and profile work currently run on provider "${provider}" with model "${primaryModel}".`,
    'Your realtime voice and your text embeddings always run on Gemini, regardless of this setting.',
    'You CAN change this when asked: call the switch_model tool with provider "gemini" (direct) or "omniroute" (a local gateway aggregating free Groq/NVIDIA models to save Gemini quota), and optionally a model id.',
    'If the user asks what model or provider you are using, answer from the values above — do not guess.',
  ].join('\n');
}

export interface SystemInstructionParts {
  basePrompt: string;
  identity?: string;
  policy?: string;
  playbook?: string;
  userProfile?: string;
  /** Pre-formatted current-speaker block from buildPersonBlock, or '' */
  currentPerson?: string;
  /** Pre-formatted block from buildActiveMemoryBlock (already includes its header), or '' */
  activeMemory?: string;
  /** Pre-formatted recent-conversations block (already includes its header), or '' */
  recentConversations?: string;
  /** Pre-formatted connected-MCP block (already includes its header), or '' */
  mcpContext?: string;
  /** Pre-formatted project directories block, or '' */
  projectDirs?: string;
  /** Pre-formatted models/capabilities block from buildModelsBlock, or '' */
  modelsContext?: string;
}

/** Assembles the final system instruction in fixed order, omitting empty sections. */
export function buildSystemInstruction(parts: SystemInstructionParts): string {
  const sections: string[] = [parts.basePrompt];

  if (parts.identity) sections.push(parts.identity);
  if (parts.policy) sections.push(parts.policy);
  if (parts.playbook) sections.push(parts.playbook);
  if (parts.userProfile) sections.push(`--- USER PROFILE (user.md) ---\n${parts.userProfile}`);
  if (parts.currentPerson) sections.push(parts.currentPerson);
  if (parts.activeMemory) sections.push(parts.activeMemory);
  if (parts.recentConversations) sections.push(parts.recentConversations);
  if (parts.mcpContext) sections.push(parts.mcpContext);
  if (parts.projectDirs) sections.push(parts.projectDirs);
  if (parts.modelsContext) sections.push(parts.modelsContext);

  return sections.join('\n\n');
}
