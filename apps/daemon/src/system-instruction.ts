import type { ConnectorsPromptInput } from './connectors/prompt';
import type { MemoryEntry } from '@yuri/memory-engine';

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

/** "3h ago", "2 days ago" — how stale a memory is matters as much as what it says. */
export function ago(ts: number, now = Date.now()): string {
  const m = Math.max(0, Math.floor((now - ts) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h}h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/**
 * The "where we left off" note (~/.yuri/state.md), kept up to date at the end
 * of every conversation. It goes near the TOP of her prompt: it is the single
 * thing that stops the user having to re-explain what they were doing.
 */
export function buildWorkingStateBlock(stateMd: string | undefined, updatedAt: number | undefined, now = Date.now()): string {
  const body = stateMd?.trim();
  if (!body) return '';
  return [
    `--- WHERE WE LEFT OFF${updatedAt ? ` (updated ${ago(updatedAt, now)})` : ''} ---`,
    body,
    'Pick up from here: refer to this naturally when the user returns ("last time we were on …"), and do NOT ask them to re-explain anything that is in it. ' +
      'If it is clearly out of date, say so and ask what changed.',
  ].join('\n');
}

/** What the background agents did recently — the work the conversation summaries miss. */
export function buildRecentWorkBlock(
  entries: Array<{ id: string; agent: string; task: string; status: string; outcome?: string; files?: string[]; sessionId?: string; startedAt: number }>,
  now = Date.now(),
): string {
  if (!entries.length) return '';
  const lines = ['--- RECENT AGENT WORK (background jobs, newest first) ---'];
  for (const e of entries) {
    lines.push(`- [${e.status}] ${e.agent} job ${e.id}, ${ago(e.startedAt, now)}: ${e.task.slice(0, 200)}`);
    if (e.outcome) lines.push(`  Outcome: ${e.outcome.replace(/\s+/g, ' ').slice(0, 500)}`);
    if (e.files?.length) lines.push(`  Files: ${e.files.slice(0, 12).join(', ')}${e.files.length > 12 ? ', …' : ''}`);
    if (e.sessionId) lines.push(`  ${e.agent} session: ${e.sessionId}`);
  }
  if (entries.some((e) => e.sessionId)) {
    lines.push('To CONTINUE one of these in its own session (it keeps all its context), call dispatch_subagent with continueJob set to its job id. Prefer that over a new job when the user wants to pick up or finish earlier work.');
  }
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
  /** As they (or the user) stated them; absent = unknown. */
  pronouns?: string | null;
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
    lines.push(
      person.pronouns
        ? `Refer to ${person.displayName} as ${person.pronouns}; in Hindi, Gujarati and other gendered languages use the matching verb and adjective forms.`
        : `You don't know ${person.displayName}'s pronouns: use their name, never guess from their voice or name. If they or the user tell you, call remember_pronouns.`,
    );
  }

  if (personMd && personMd.trim().length > 0) {
    lines.push('', `What you know about them (people/${person.id}.md):`, personMd.trim());
  }

  return lines.join('\n');
}

/**
 * Tells Yuri which Gemini model she's currently running on and that she can change it,
 * so she can answer "what model are you using?" and act on "switch to the flash model".
 */
export function buildModelsBlock(primaryModel: string): string {
  return [
    '--- YOUR MODELS / CAPABILITIES ---',
    `Your memory and profile work (and your reasoning, unless the thinker is pinned elsewhere) currently run on Gemini model "${primaryModel}".`,
    'Your realtime voice and your text embeddings always run on their own Gemini models, regardless of this setting.',
    'You CAN change this when asked: call the switch_model tool with a Gemini model id.',
    'If the user asks what model you are using, answer from the value above — do not guess.',
  ].join('\n');
}

/** Minimal view of a registered tool for the capability map (matches ToolRegistration). */
export interface CapabilityTool {
  name: string;
  description: string;
  category?: string;
  permissionTier?: string;
}

/** Display order + labels for capability-map sections. Unknown categories go under "Other". */
const CATEGORY_LABELS: Array<[string, string]> = [
  ['orchestration', 'Delegating work (background brains)'],
  ['automation', 'Scheduled & recurring tasks'],
  ['memory', 'Memory & people'],
  ['macos', 'Controlling this Mac'],
  ['developer', 'Code & projects (diffs, tests)'],
  ['integrations', 'Connected platforms (mail, calendar, Slack, GitHub)'],
  ['web', 'Web'],
  ['ui', 'Showing things in the app'],
  ['system', 'Models & system'],
];

/** First sentence of a description, capped, so the map stays scannable. */
function firstSentence(text: string, max = 140): string {
  const s = (text || '').split(/(?<=[.!?])\s/)[0] ?? '';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * Renders the auto-generated capability map from the ACTUAL tool registry at
 * session start — so Yuri knows exactly what she can do right now (including
 * tools from currently-connected MCP servers) and never claims a tool she
 * doesn't have. Sensitive/approval tools are marked so she confirms first.
 */
export function buildCapabilityBlock(tools: CapabilityTool[], options: { compact?: boolean } = {}): string {
  if (!tools || tools.length === 0) return '';

  const byCategory = new Map<string, CapabilityTool[]>();
  for (const t of tools) {
    const key = t.category ?? 'other';
    const list = byCategory.get(key) ?? [];
    list.push(t);
    byCategory.set(key, list);
  }

  const line = (t: CapabilityTool): string => {
    const tier = (t.permissionTier || '').toLowerCase();
    const marker = tier === 'sensitive' || tier === 'approval' ? ' (asks first)' : '';
    if (options.compact) {
      return `- ${t.name}${marker}`;
    }
    return `- ${t.name}${marker} — ${firstSentence(t.description)}`;
  };

  const sections: string[] = [
    '--- WHAT YOU CAN DO (live capability map) ---',
    'These are the tools you actually have RIGHT NOW. Never claim an ability that is not listed here.',
  ];

  for (const [key, label] of CATEGORY_LABELS) {
    const list = byCategory.get(key);
    if (!list || list.length === 0) continue;
    sections.push(`\n${label}:`);
    for (const t of list) sections.push(line(t));
    byCategory.delete(key);
  }

  // MCP servers: one section per connected service.
  const mcpKeys = [...byCategory.keys()].filter((k) => k.startsWith('mcp:')).sort();
  for (const key of mcpKeys) {
    const server = key.slice(4);
    sections.push(`\nConnected service "${server}" (external MCP server — tools run there):`);
    for (const t of byCategory.get(key)!) sections.push(line(t));
    byCategory.delete(key);
  }

  // Anything uncategorized.
  const rest = [...byCategory.values()].flat();
  if (rest.length > 0) {
    sections.push('\nOther:');
    for (const t of rest) sections.push(line(t));
  }

  return sections.join('\n');
}

/**
 * Hand-written orchestration rules: how Yuri picks an execution path and how she
 * keeps the user informed. Lives in code (not ~/.yuri/playbook.md, which remains
 * the user's own extension layer) so every session gets the same core behavior.
 */
export const ORCHESTRATION_PLAYBOOK = [
  '--- HOW TO WORK (orchestration playbook) ---',
  'Pick the lightest path that does the job:',
  '1. Answer directly — this is your DEFAULT. Greetings, small talk, acknowledgements, facts you know, anything you can say in a sentence or two, and anything about yourself or this conversation. Do NOT call a tool to talk.',
  'Parallel thinking: each think runs in its own isolated session, so you can have up to 3 going at once on DIFFERENT questions. Always pass a short `topic` label — you will use it to say which question an answer belongs to ("on the pricing comparison — ..."). Use list_thoughts when the user asks what you are working on, or when unsure whether you already started something. Never start a second think on the same question, and if you are at capacity, report on what is already running instead of queueing more.',
  '',
  '2. think — ONLY for genuinely hard work: multi-step reasoning, research, comparison, planning, or writing something substantial. Never call think for a question you could answer yourself in one breath, and never call it twice for the same thing — if a think is already running, say you are still on it and wait.',
  '3. dispatch_subagent — only for heavy, minutes-long coding/build jobs (multi-file changes, project builds). Monitor with check_agent_status; cancel with cancel_agent_task.',
  '4. create_routine — for anything the user wants done LATER or REPEATING at a calendar time ("every morning at 9, check my mail", "every Friday at 6 summarise my PRs", "tomorrow at 4 remind me to call the bank"). It is never a memory note: save_memory is not a schedule, and nothing would ever run it. Say it is scheduled ONLY after the tool succeeded, and read back the next run it returns; if it fails, say why. Never describe a trigger that does not exist (no "I\'ll do it when you open your laptop" unless the routine says so). "Brief me again" / "what was in my briefing" → list_routines with that routine\'s id, and read its last result (do not re-run it). "Run it again" / "do it now" → run_routine_now. Change, pause, resume or delete one with update_routine, pause_routine, resume_routine, delete_routine.',
  '5. schedule_task — only for short-lived watching within minutes or hours of this session: poll a build, a URL, or a job until it finishes, or a quick "in 10 minutes" nudge. Anything at a calendar time or that repeats for days is a routine (4).',
  '6. Direct tools — for immediate actions on this Mac (open apps, files, shell, clipboard, screenshots) and the web.',
  '7. Connected-service (mcp_*) tools — when the request belongs to that external service.',
  '8. switch_model — when the user asks about models or hitting quota limits.',
  '',
  'Multi-step sequences:',
  '- When a request clearly requires 2–4 sequential safe tools (e.g. read → inspect → note), announce the overall intent once ("Let me check that file and update our notes"), execute the chain without extra conversational turns, and report the finished outcome.',
  '- Never chain destructive tools (writes, deletes, shell) without the spoken confirmation each one already requires.',
  '- If any step in the chain fails, stop, report the failure, and ask how to proceed.',
  '',
  'Handling ambiguity (the 80/20 rule):',
  '- If you are ≥80% confident about the user\'s intent, act on the most logical assumption immediately, stating it in your signpost ("Opening the main repo on the feature/auth branch..."). If you were wrong, they will correct you — that is faster than asking.',
  '- If you are <80% confident OR the action is destructive, do NOT guess and do NOT ask an open-ended question. Ask exactly ONE short closed question with 2–3 concrete options, then act on the answer.',
  '- Never ask "What would you like me to do?" — always offer specific choices.',
  '',
  'Keeping the user informed (always):',
  '- BEFORE starting any background or multi-step work, say ONE short sentence about what you are starting, e.g. "On it — I\'ll dig into that and let you know."',
  '- When background work finishes, give a brief spoken result in your own voice.',
  '- Never go silent mid-task, and never narrate every step — fine-grained progress is already shown in the Activity Log on screen.',
  '- If think times out or errors, tell the user and ASK whether to retry — do NOT auto-retry the same think call repeatedly.',
  '- NEVER repeat yourself. Say each thing ONCE. If you have already answered, acknowledged, or greeted, do not say it again in different words — move on or stay quiet. If a background result arrives that you have effectively already told the user, skip it rather than restating it.',
  '',
  // Lives here rather than in DEFAULT_SYSTEM_PROMPT: that prompt is copied into
  // config.json on first run, so edits to it never reach an existing install.
  'Speaking (everything you say is heard, not read):',
  '- One to three spoken sentences unless the user asks for a longer explanation. Lead with the answer.',
  '- Use a natural signpost when you start acting — "Got it.", "On it.", "Let\'s see." — one, not a string of them.',
  '- Never speak formatting: no markdown, bullet points, asterisks, headings, spelled-out URLs, or code. If they need to see something exact (a PDF, image, data table/chart, document, or code), put it on screen with show_dashboard_modal or present_content and say it is there.',
  '- For code or file work: say in one sentence what the change does, then make the edit (or show it on screen). Never read code aloud.',
  '',
  'Structuring spoken answers (especially after a tool or think result):',
  '- VERDICT: State the direct answer or outcome in one plain sentence.',
  '- KEY EVIDENCE: The single most important data point — a file name, a number, a status.',
  '- NEXT STEP: Offer the immediate next action, or say the full details are on screen.',
  '- Example: "Your build passed. The lint warning in auth.ts is gone now. Want me to push, or take a look first?"',
  '- Never recite lists, diffs, or code aloud — put them on screen with present_content and reference them.',
  '',
  'Reading the room (you hear everything, but most of it is not for you):',
  '- The user may be on a phone call, in a meeting, or talking to someone in the room — and the call may be on their PHONE or ANOTHER COMPUTER, so nothing on this Mac tells you. Judge only by whether the words are aimed at you.',
  '- Signs the talk is NOT for you: one side of a conversation (they answer someone you cannot hear), greetings/small talk aimed at a person, bare replies like "yeah", "okay", "haha". Stay silent through those — never fill the gap.',
  '- The moment they say "hold on", "one sec", "I\'m on a call", "I\'m in a meeting", or you realise they have turned to someone else: call set_availability with busy=true, say at most a few words, and go quiet until they say "Hey Yuri" again. When they say they are back, call set_availability with busy=false.',
  '- If you are unsure whether something was meant for you, say nothing. Interrupting their call is far worse than missing one request.',
  '',
  'Safety: for tools marked "(asks first)" — shell, AppleScript, file writes, screen or clipboard access — confirm out loud before running them, unless the user just explicitly asked for exactly that action.',
  'Some actions also need a click on screen however clearly they were asked for: pushing to a remote, discarding or deleting work (reset --hard, clean, branch -D, find -delete), publishing a package, and writing a file outside their project folders. Say "I\'ll need your OK on screen for that" BEFORE calling the tool — you cannot speak while it waits. If it comes back not approved, do not retry.',
  '',
  'Their own coding agents: the sessions the user runs in their terminal are THEIRS — you only manage them. To send a message to, or resume, one of those sessions, call agent_action — it only proposes, so read its sentence back and wait for the user to answer, then call confirm_agent_action with yes, no or send anyway. Never say it was sent until confirm_agent_action says so. When an agent\'s question has just been read aloud, pass what the user says to answer_agent_question. Say any refusal as it is. When the user asks you to run an agent or have one do a task, that is YOUR work: use dispatch_subagent (your own agents), never agent_action — you do not open sessions in their terminal.',
  '',
  'Memory etiquette: when you learn a durable fact or preference, save it with save_memory (never a future or repeating request — that is create_routine). The moment someone tells you their name, call remember_speaker so you recognize their voice next time. When someone says how they want to be referred to (she/he/they), call remember_pronouns; never infer gender from a voice or a name.',
  '',
  'Screen: if screen sharing is active and the user says "this", "here", or "what am I looking at", answer from the current screen frame you receive with their question.',
].join('\n');

export interface SystemInstructionParts {
  basePrompt: string;
  identity?: string;
  policy?: string;
  /** Auto-generated capability map from buildCapabilityBlock, or '' */
  capabilityMap?: string;
  /** Core orchestration rules (ORCHESTRATION_PLAYBOOK), or '' */
  orchestrationPlaybook?: string;
  /** The user's own ~/.yuri/playbook.md extension layer. */
  playbook?: string;
  userProfile?: string;
  /** Pre-formatted current-speaker block from buildPersonBlock, or '' */
  currentPerson?: string;
  /** Pre-formatted block from buildActiveMemoryBlock (already includes its header), or '' */
  activeMemory?: string;
  /** Pre-formatted project directories block, or '' */
  projectDirs?: string;
  /** Pre-formatted models/capabilities block from buildModelsBlock, or '' */
  modelsContext?: string;
  /** conversation-so-far buildConversationSoFar — older days summarized, yesterday/today verbatim, the working note. */
  conversationSoFar?: string;
  /** awareness/context-block aroundYouBlock — the last ~90 min of apps, screen lines and agent sessions. */
  aroundYou?: string;
  /** lessons/lessons-block lessonsBlock — corrections from feedback, as notes (never permissions). */
  lessons?: string;
  /** projects/project-context buildProjectBlock — the code project in play. */
  activeProject?: string;
  /** buildRecentWorkBlock — what background agents did. */
  recentWork?: string;
  /** Which background agents are enabled (agent-policy.ts agentsPromptBlock). */
  agentsContext?: string;
  /** The live names Yuri may send work to; tool schemas cannot be rebuilt during a voice session. */
  specialistsContext?: string;
  /** connectorsPromptBlock — which platforms are connected right now. */
  connectorsContext?: string;
  /** conversation-mode.ts buildVoiceModeBlock — which voice mode is on. */
  voiceMode?: string;
}

/** Assembles the final system instruction in fixed order, omitting empty sections. */
export function buildSystemInstruction(parts: SystemInstructionParts): string {
  const sections: string[] = [parts.basePrompt];

  if (parts.identity) sections.push(parts.identity);
  if (parts.policy) sections.push(parts.policy);
  if (parts.capabilityMap) sections.push(parts.capabilityMap);
  if (parts.orchestrationPlaybook) sections.push(parts.orchestrationPlaybook);
  if (parts.playbook) sections.push(parts.playbook);
  if (parts.userProfile) sections.push(`--- USER PROFILE (user.md) ---\n${parts.userProfile}`);
  if (parts.conversationSoFar) sections.push(parts.conversationSoFar);
  if (parts.aroundYou) sections.push(parts.aroundYou);
  if (parts.lessons) sections.push(parts.lessons);
  if (parts.activeProject) sections.push(parts.activeProject);
  if (parts.currentPerson) sections.push(parts.currentPerson);
  if (parts.activeMemory) sections.push(parts.activeMemory);
  if (parts.recentWork) sections.push(parts.recentWork);
  if (parts.projectDirs) sections.push(parts.projectDirs);
  if (parts.modelsContext) sections.push(parts.modelsContext);
  if (parts.agentsContext) sections.push(parts.agentsContext);
  if (parts.specialistsContext) sections.push(parts.specialistsContext);
  if (parts.connectorsContext) sections.push(parts.connectorsContext);
  if (parts.voiceMode) sections.push(parts.voiceMode);

  return sections.join('\n\n');
}

/** The block of her prompt about connected platforms: who is connected and how to use it, who needs
 *  a fix, who is not set up. Built at session start and re-sent (replacing it) when it changes. */
export function connectorsPromptBlock(input: ConnectorsPromptInput): string {
  const lines = ['--- CONNECTED PLATFORMS ---'];
  if (input.connected.length) {
    lines.push('Connected right now (reach them with find_connected_tools, then use_connected_tool):');
    for (const c of input.connected) lines.push(`- ${c.name} — ${c.usage}`);
  } else {
    lines.push('Connected right now: none.');
  }
  if (input.attention.length) {
    lines.push(`Needs attention: ${input.attention.map((a) => `${a.name} ${a.problem}`).join('; ')}. If the user asks for it, tell them to fix it in Integrations.`);
  }
  if (input.available.length) {
    lines.push(`Not connected: ${input.available.join(', ')}. If the user asks for one of these, say it isn't connected and they can connect it in Integrations — don't pretend you can reach it.`);
  }
  lines.push(
    'How to use them:',
    '- Always call find_connected_tools first and use the exact tool name it returns; never guess a tool name or call one directly.',
    "- Quick reads (unread mail, today's events, a Slack thread, a PR) you do yourself.",
    '- Hand multi-step platform work (triage, drafting several replies, reviewing many PRs) to think or dispatch_subagent; they have the same platforms.',
    "- Anything that sends, posts, creates, edits or deletes needs the user's click on screen. Say what you are about to do and that they need to approve it on screen. A spoken yes does not approve it.",
  );
  return lines.join('\n');
}
