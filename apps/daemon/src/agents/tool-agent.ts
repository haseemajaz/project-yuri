import { PermissionTier } from '@yuri/shared-types';
import type { ToolResult, AgentsConfig } from '@yuri/shared-types';
import { checkDispatch, dispatchToolText, resolveContinuation, type PastJob } from './agent-policy';

import { jobManager } from '../job-manager';
import { persistentMemory } from '@yuri/memory-engine';
import { activityLog } from '../activity-log';
import { opencodeBrain } from '../brain/opencode-brain';
import { gatherContext, embedText } from '../brain/recall';
import { ToolRegistry } from '@yuri/tool-system';
import type { ToolParameter } from '@yuri/tool-system';

import { executeAppleScript } from '../tools/applescript';
import { runShellCommand, isWhitelisted, isDenied } from '../tools/shell';
import { getTaskScheduler } from '../tasks/task-scheduler';
import { typeText, pressKey } from '../tools/keyboard';
import { clickAt, moveTo, getMousePosition } from '../tools/mouse';
import { captureScreen } from '../tools/screen-capture';
import { openPath } from '../tools/open-path';
import { readClipboard, writeClipboard } from '../tools/clipboard';
import * as fileTools from '../tools/filesystem';
import * as appTools from '../tools/app-manager';
import { webSearchTool } from '../tools/web-search';

export interface ToolAgent {
  readonly name: string;
  initialize(): Promise<void>;
  shutdown(): Promise<void>;
  handleToolCall(name: string, args: Record<string, unknown>, sessionId?: string): Promise<ToolResult>;
  getToolDeclarations(): Array<Record<string, unknown>>;
  getRegistry(): ToolRegistry;
  /** Wire the daemon's "save the current speaker's name" handler. Returns a status line. */
  setRememberSpeaker(fn: (name: string) => string): void;
  /** Wire the daemon's do-not-disturb handler ("hold on, I'm on a call"). */
  setAvailability(fn: (busy: boolean, minutes: number | undefined) => string): void;
  /** Wire the daemon's in-flight `think` registry so Yuri can report what she's working on. */
  setListThoughts(fn: () => Array<{ topic: string; runningForSeconds: number }>): void;
  /** Wire the daemon's "switch provider/model" handler. Returns a human-readable status line. */
  setSwitchModel(fn: (provider: string | undefined, model: string | undefined) => string): void;
  /** Wire the daemon's live background-agent settings (Settings → Background agents). */
  setAgentSettings(fn: () => AgentsConfig | undefined): void;
  /** Re-derive dispatch_subagent's description from the current agent settings. */
  refreshAgentTool(): void;
  /** Wire how a past job is found by id (the work log), for continueJob. */
  setPastJobLookup(fn: (id: string) => (PastJob & { status?: string }) | undefined): void;
  runTaskAction(action: { type: string; command?: string; toolName?: string; args?: Record<string, unknown>; text?: string }): Promise<{ text: string; exitZero?: boolean }>;
}

function param(type: ToolParameter['type'], description: string, required = false, items?: ToolParameter): ToolParameter {
  const p: ToolParameter = { type, description, required }
  if (items) p.items = items
  return p
}

/**
 * Category per tool for the capability map in Yuri's system prompt — kept in one
 * place so the full taxonomy is visible at a glance. MCP tools are categorized
 * as `mcp:<server>` at registration time in mcp/server-manager.ts.
 */
const TOOL_CATEGORIES: Record<string, string> = {
  // Orchestration — delegate & monitor background brains
  think: 'orchestration',
  dispatch_subagent: 'orchestration',
  check_agent_status: 'orchestration',
  cancel_agent_task: 'orchestration',
  // Automation — scheduled/recurring background tasks
  schedule_task: 'automation',
  stop_task: 'automation',
  list_tasks: 'automation',
  // Memory — durable recall about the user & people
  save_memory: 'memory',
  get_memories: 'memory',
  update_memory_status: 'memory',
  delete_memory: 'memory',
  remember_speaker: 'memory',
  set_availability: 'orchestration',
  list_thoughts: 'orchestration',
  // macOS control
  execute_applescript: 'macos',
  run_shell_command: 'macos',
  type_text: 'macos',
  press_key: 'macos',
  click_at: 'macos',
  get_mouse_position: 'macos',
  move_mouse_to: 'macos',
  capture_screen: 'macos',
  open_path: 'macos',
  read_clipboard: 'macos',
  write_clipboard: 'macos',
  read_file: 'macos',
  write_file: 'macos',
  list_directory: 'macos',
  search_files: 'macos',
  open_app: 'macos',
  close_app: 'macos',
  get_active_apps: 'macos',
  switch_to_app: 'macos',
  // Web
  web_search: 'web',
  // UI & system
  show_dashboard_modal: 'ui',
  set_mute: 'ui',
  switch_model: 'system',
};

export class ToolAgentImpl implements ToolAgent {
  readonly name = 'tool-agent';
  private registry: ToolRegistry;
  private rememberSpeakerFn: ((name: string) => string) | null = null;
  private availabilityFn: ((busy: boolean, minutes: number | undefined) => string) | null = null;
  private listThoughtsFn: (() => Array<{ topic: string; runningForSeconds: number }>) | null = null;
  private switchModelFn: ((provider: string | undefined, model: string | undefined) => string) | null = null;
  private agentSettingsFn: (() => AgentsConfig | undefined) | null = null;
  private pastJobFn: ((id: string) => (PastJob & { status?: string }) | undefined) | null = null;

  constructor() {
    this.registry = new ToolRegistry();
    this.registerAll();
    // Apply categories in one pass (see TOOL_CATEGORIES for the taxonomy).
    for (const tool of this.registry.list()) {
      const category = TOOL_CATEGORIES[tool.name];
      if (category) tool.category = category;
    }
  }

  setRememberSpeaker(fn: (name: string) => string): void {
    this.rememberSpeakerFn = fn;
  }

  setAvailability(fn: (busy: boolean, minutes: number | undefined) => string): void {
    this.availabilityFn = fn;
  }

  setListThoughts(fn: () => Array<{ topic: string; runningForSeconds: number }>): void {
    this.listThoughtsFn = fn;
  }

  setSwitchModel(fn: (provider: string | undefined, model: string | undefined) => string): void {
    this.switchModelFn = fn;
  }

  setAgentSettings(fn: () => AgentsConfig | undefined): void {
    this.agentSettingsFn = fn;
    this.refreshAgentTool();
  }

  /**
   * The tool's description lists only the agents the user has enabled, so the
   * model is offered exactly what it may use. It is read when the Live session
   * starts (getToolDeclarations), so a change mid-session is ALSO told to her
   * directly by the daemon — this keeps the next session right.
   */
  setPastJobLookup(fn: (id: string) => (PastJob & { status?: string }) | undefined): void {
    this.pastJobFn = fn;
  }

  refreshAgentTool(): void {
    const tool = this.registry.get('dispatch_subagent');
    if (!tool) return;
    const text = dispatchToolText(this.agentSettingsFn?.());
    tool.description = text.description;
    if (tool.parameters.agent) tool.parameters.agent.description = text.agentParam;
  }

  private registerAll(): void {

    this.registry.register({
      name: 'show_dashboard_modal',
      description: 'Show a popup modal on the user\'s UI dashboard to present information, text, code snippets, or markdown visually.',
      parameters: {
        title: param('string', 'The title of the modal window'),
        content: param('string', 'The content to display (text, code, markdown, or a URL for PDF/iframe)'),
        type: param('string', 'The type of content: "text", "code", or "markdown"'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        // This is a BROWSER_TOOL, so it's forwarded to the UI. The handler here is a fallback.
        return { id: crypto.randomUUID(), name: 'show_dashboard_modal', success: true, result: 'Dispatched to UI' };
      },
    });

    this.registry.register({
      name: 'set_mute',
      description: "Mute or unmute the user's microphone when they ask you to (\"mute me\", \"stop listening\", \"mute yourself\", \"you can listen again\"). While muted, nothing they say reaches you — so say so before muting, and tell them the on-screen Mute button is how they turn it back on.",
      parameters: {
        muted: param('boolean', 'true to mute the microphone, false to unmute it', true),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        // A BROWSER_TOOL: the mic lives in the renderer, so this is forwarded to
        // the UI and this handler is only the fallback (see server.ts).
        return {
          id: crypto.randomUUID(), name: 'set_mute', success: true,
          result: args.muted ? 'Microphone muted' : 'Microphone unmuted',
        };
      },
    });

    this.registry.register({
      name: 'think',
      description:
        'Your deep-reasoning brain, for HARD work ONLY: real analysis, research, comparison, multi-step logic, planning, or writing something substantial. It takes seconds to a minute, so do NOT use it for anything you can answer yourself in a sentence or two — greetings, small talk, acknowledgements, simple facts, and questions about yourself or this conversation must be answered DIRECTLY with no tool call. Never call it twice for the same task: if one is already running, tell the user you are still on it and wait. Tell the user you are thinking, then call think — it runs in the background, so keep talking meanwhile. When it finishes you receive the result; relay it ONCE, naturally, in your own voice, and never restate something you have already said. (For large/long-running coding builds, use dispatch_subagent instead.)',
      parameters: {
        task: param('string', 'The full request/question to reason about, in plain language. Include any specifics the brain needs.'),
        topic: param('string', 'A SHORT label for this line of thought (3-6 words, e.g. "the pricing comparison"). You will use it to tell the user which question an answer belongs to, so make it recognisable.', false),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        try {
          const task = args.task as string;
          const context = await gatherContext(task);
          const answer = await opencodeBrain.consult(task, context);
          return { id: crypto.randomUUID(), name: 'think', success: true, result: answer };
        } catch (e: any) {
          return { id: crypto.randomUUID(), name: 'think', success: false, error: e.message };
        }
      },
    });

    this.registry.register({
      name: 'dispatch_subagent',
      description: 'Dispatch a LARGE, long-running coding/build task to a background sub-agent (opencode or claude) that runs asynchronously while you keep talking. Use ONLY for heavy multi-file builds or jobs that take minutes. For quick reasoning/answers, use the `think` tool instead (it returns immediately).',
      parameters: {
        agent: param('string', 'The agent to use: "opencode" or "claude"'),
        task: param('string', 'The detailed prompt/task for the agent to execute'),
        workingDir: param('string', 'Optional absolute path to the directory where the agent should run', false),
        continueJob: param('string', 'Optional: the id of a PAST job (from RECENT AGENT WORK) to continue in that job\'s own session, so the agent keeps everything it already knew and did. Use when the user says "continue/pick up/finish that job". Its agent and folder are reused; workingDir is ignored.', false),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        // The guard: a disabled agent is refused here even if she asks for it —
        // the description and her prompt tell her, this makes it true.
        const cfg = this.agentSettingsFn?.();
        let agent: string;
        let model: string | undefined;
        let cwd = args.workingDir as string | undefined;
        let resume: { sessionId: string; fromJob: string } | undefined;
        if (args.continueJob) {
          const past = this.pastJobFn?.(String(args.continueJob).trim());
          if (past?.status === 'running') {
            return { id: crypto.randomUUID(), name: 'dispatch_subagent', success: false, error: `Job ${past.id} is still running — wait for it to finish (check_agent_status), then continue it.` };
          }
          const cont = resolveContinuation(args.continueJob, past, args.agent, cfg);
          if (!cont.ok) return { id: crypto.randomUUID(), name: 'dispatch_subagent', success: false, error: cont.error };
          const allowed = checkDispatch(cont.agent, cfg);
          agent = cont.agent;
          model = allowed.ok ? allowed.model : undefined;
          cwd = cont.cwd;
          resume = { sessionId: cont.sessionId, fromJob: String(args.continueJob).trim() };
        } else {
          const check = checkDispatch(args.agent, cfg);
          if (!check.ok) {
            return { id: crypto.randomUUID(), name: 'dispatch_subagent', success: false, error: check.error };
          }
          agent = check.agent;
          model = check.model;
        }
        try {
          const job = jobManager.dispatch(agent as any, args.task as string, cwd, { model, resume });
          // Auto-save to persistent memory so UI sees it
          persistentMemory.addMemory(
            `${job.agent.toUpperCase()} JOB [${job.id}]`,
            `Task: ${args.task}`,
            'job',
            'active'
          );
          activityLog.record({
            kind: 'job', title: `job · ${job.agent}${job.continuedFrom ? ' (continued)' : ''}`, status: 'running',
            refId: job.id, detail: String(args.task).slice(0, 120),
            // The log path from the start, so a job that hangs can be inspected
            // while it is still running.
            debug: { logFile: job.logFile, facts: { job: job.id, agent: job.agent, model: job.model ?? '', cwd: job.cwd ?? '', 'continues': job.continuedFrom ?? '', session: job.sessionId ?? '', task: String(args.task) } },
          });
          return {
            id: crypto.randomUUID(), name: 'dispatch_subagent', success: true,
            // Prompt Yuri to tell the user, out loud, that she's started — so they know
            // work is underway without checking the logs/activity panel.
            result: `Job dispatched (ID: ${job.id}). Tell the user right now, in one short spoken sentence and your own voice, that you've started working on this in the background and will report back when it's done. Briefly name what the task is. Then keep the conversation going. Save this Job ID and use check_agent_status to monitor it.`,
          };
        } catch (e: any) {
          return { id: crypto.randomUUID(), name: 'dispatch_subagent', success: false, error: e.message };
        }
      },
    });

    this.registry.register({
      name: 'check_agent_status',
      description: 'Orchestrator Tool: Check the real-time status and read the latest logs of a dispatched background sub-agent job.',
      parameters: {
        jobId: param('string', 'The ID of the job (e.g. job_a1b2c3d4)'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const status = jobManager.getStatus(args.jobId as string);
        const st = (status as any)?.job?.status;
        if (st) activityLog.update(args.jobId as string, { status: st === 'completed' ? 'ok' : st === 'failed' ? 'failed' : 'running', detail: `status: ${st}` });
        return { id: crypto.randomUUID(), name: 'check_agent_status', success: true, result: status };
      },
    });

    this.registry.register({
      name: 'cancel_agent_task',
      description: 'Orchestrator Tool: Cancel/kill a running background sub-agent job.',
      parameters: {
        jobId: param('string', 'The ID of the job to cancel'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const success = jobManager.cancel(args.jobId as string);
        return { id: crypto.randomUUID(), name: 'cancel_agent_task', success, result: success ? 'Cancelled successfully' : 'Failed to cancel (might already be finished or invalid ID)' };
      },
    });

    this.registry.register({
      name: 'save_memory',
      description: 'Save a persistent memory, fact, preference, or background job/task for future recall.',
      parameters: {
        key: param('string', 'Short summary key (e.g. "user_name", "background_job_1")'),
        content: param('string', 'Detailed content of the memory or task'),
        type: param('string', 'Type of memory: "fact", "preference", "task", or "job"'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const emb = await embedText(args.content as string);
        const mem = persistentMemory.addMemory(args.key as string, args.content as string, args.type as any, undefined, emb);
        return { id: crypto.randomUUID(), name: 'save_memory', success: true, result: mem };
      },
    });

    this.registry.register({
      name: 'remember_speaker',
      description:
        "Save the name of the person you are CURRENTLY talking to, bound to their voice, so you greet them by name next time instead of asking again. Call this immediately whenever someone tells you their name or you learn who they are. Do NOT ask for a name if you already greeted them by name.",
      parameters: {
        name: param('string', "The person's name as you should address them", true),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const name = String((args as { name?: unknown })?.name ?? '').trim();
        if (!name) {
          return { id: crypto.randomUUID(), name: 'remember_speaker', success: false, error: 'No name provided' };
        }
        const result = this.rememberSpeakerFn
          ? this.rememberSpeakerFn(name)
          : 'Speaker memory is unavailable right now.';
        return { id: crypto.randomUUID(), name: 'remember_speaker', success: true, result };
      },
    });

    this.registry.register({
      name: 'switch_model',
      description:
        'Change which AI provider/model you use for reasoning ("think"), memory, and profiles. Providers: "gemini" (direct) or "omniroute" (a local gateway aggregating free Groq/NVIDIA models to save Gemini quota). Call this when the user asks you to switch your model or provider (e.g. "switch to Groq", "use Gemini for thinking", "save quota"). Your realtime voice and embeddings always stay on Gemini.',
      parameters: {
        provider: param('string', 'Provider to switch to: "gemini" or "omniroute". Omit to keep the current provider.', false),
        model: param('string', 'Model id for that provider (e.g. "groq/llama-3.3-70b-versatile" or "gemini-2.5-flash"). Omit to keep the current model.', false),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const provider = args.provider ? String(args.provider).trim() : undefined;
        const model = args.model ? String(args.model).trim() : undefined;
        const result = this.switchModelFn
          ? this.switchModelFn(provider, model)
          : 'Model switching is unavailable right now.';
        return { id: crypto.randomUUID(), name: 'switch_model', success: true, result };
      },
    });

    this.registry.register({
      name: 'list_thoughts',
      description:
        "List the lines of thought you currently have reasoning in the background, with how long each has been running. Call this when the user asks what you're working on / doing / thinking about, when you're unsure whether you already started something, or before starting another think so you don't duplicate work.",
      parameters: {},
      permissionTier: PermissionTier.Safe,
      handler: async () => {
        const thoughts = this.listThoughtsFn ? this.listThoughtsFn() : [];
        return {
          id: crypto.randomUUID(), name: 'list_thoughts', success: true,
          result: thoughts.length === 0
            ? { thinking: [], message: 'Nothing is reasoning in the background right now.' }
            : { thinking: thoughts, message: `You have ${thoughts.length} line(s) of thought running. Tell the user what they are, briefly.` },
        };
      },
    });

    this.registry.register({
      name: 'set_availability',
      description:
        "Mute or unmute yourself when the user's attention goes elsewhere. Call with busy=true the moment the user says anything like \"hold on\", \"one sec\", \"I'm on a call\", \"I'm in a meeting\", \"give me a minute\", or you realise they've started talking to someone else — you then stay silent until they say \"Hey Yuri\" again. Call with busy=false when they say they're back or free. IMPORTANT: the call or meeting may be on their phone or another computer, so you cannot see it — trust what they tell you. Acknowledge in a few words and go quiet.",
      parameters: {
        busy: param('boolean', 'true = go quiet (user is busy/on a call), false = resume normal listening', true),
        minutes: param('number', 'Optional: how long to stay quiet, in minutes (default 60)', false),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const busy = (args as { busy?: unknown }).busy === true;
        const rawMinutes = Number((args as { minutes?: unknown }).minutes);
        const minutes = Number.isFinite(rawMinutes) && rawMinutes > 0 ? rawMinutes : undefined;
        const result = this.availabilityFn
          ? this.availabilityFn(busy, minutes)
          : 'Availability control is unavailable right now.';
        return { id: crypto.randomUUID(), name: 'set_availability', success: true, result };
      },
    });

    this.registry.register({
      name: 'get_memories',
      description: 'Retrieve stored persistent memories, tasks, or background jobs.',
      parameters: {
        type: param('string', 'Optional type to filter by: "fact", "preference", "task", or "job"', false),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const mems = persistentMemory.getMemories(args.type as any);
        return { id: crypto.randomUUID(), name: 'get_memories', success: true, result: mems };
      },
    });

    this.registry.register({
      name: 'update_memory_status',
      description: 'Update the status of a saved task or job (e.g. from pending to active or completed).',
      parameters: {
        id: param('string', 'The ID of the memory entry'),
        status: param('string', 'New status: "pending", "active", "completed", or "failed"'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const success = persistentMemory.updateStatus(args.id as string, args.status as any);
        return { id: crypto.randomUUID(), name: 'update_memory_status', success, result: success ? 'Updated' : 'Not found' };
      },
    });

    this.registry.register({
      name: 'delete_memory',
      description: 'Delete a persistent memory entry by its ID.',
      parameters: {
        id: param('string', 'The ID of the memory entry to delete'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const success = persistentMemory.deleteMemory(args.id as string);
        return { id: crypto.randomUUID(), name: 'delete_memory', success, result: success ? 'Deleted' : 'Not found' };
      },
    });

    this.registry.register({
      name: 'execute_applescript',
      description: 'Execute AppleScript on macOS. Use this to control apps (tell application "AppName" to...), automate UI (keystroke, click at), get window info, or perform any macOS automation.',
      parameters: {
        script: param('string', 'Complete AppleScript source code. Example: tell application "System Events" to keystroke "hello"'),
      },
      permissionTier: PermissionTier.Sensitive,
      handler: async (args) => ({
        id: crypto.randomUUID(),
        name: 'execute_applescript',
        success: true,
        result: executeAppleScript(args.script as string),
      }),
    });

    this.registry.register({
      name: 'run_shell_command',
      description: 'Run a shell command on macOS. A broad allowlist of dev/file commands is permitted (git, npm, pnpm, node, mkdir, cp, mv, grep, sed, find, python3, etc.). Destructive patterns (rm -rf, sudo, dd, mkfs, shutdown, pipe-to-shell, redirects to system paths) are always refused. For state-changing commands (writes, installs, git push), confirm with the user in conversation first.',
      parameters: {
        command: param('string', 'Shell command to execute (must start with a whitelisted command)'),
        timeout: param('number', 'Timeout in milliseconds (default 10000)'),
      },
      permissionTier: PermissionTier.Sensitive,
      handler: async (args) => {
        const cmd = args.command as string;
        if (!isWhitelisted(cmd)) {
          return {
            id: crypto.randomUUID(),
            name: 'run_shell_command',
            success: false,
            error: `Command not in whitelist: ${cmd.split(/\s+/)[0]}`,
          };
        }
        return {
          id: crypto.randomUUID(),
          name: 'run_shell_command',
          success: true,
          result: runShellCommand(cmd, (args.timeout as number) || 10000),
        };
      },
    });

    this.registry.register({
      name: 'type_text',
      description: 'Type a string of text using simulated keyboard input',
      parameters: {
        text: param('string', 'The text to type'),
      },
      permissionTier: PermissionTier.Approval,
      handler: async (args) => {
        typeText(args.text as string);
        return { id: crypto.randomUUID(), name: 'type_text', success: true, result: 'Typed successfully' };
      },
    });

    this.registry.register({
      name: 'press_key',
      description: 'Press a keyboard key by macOS key code with optional modifiers',
      parameters: {
        keyCode: param('number', 'macOS key code (e.g. 124 = right arrow, 53 = Escape)'),
        modifiers: param('array', 'Modifier keys like command down, shift down, option down, control down', false, param('string', 'Modifier key name')),
      },
      permissionTier: PermissionTier.Approval,
      handler: async (args) => {
        pressKey(args.keyCode as number, args.modifiers as string[] | undefined);
        return { id: crypto.randomUUID(), name: 'press_key', success: true, result: 'Key pressed' };
      },
    });

    this.registry.register({
      name: 'click_at',
      description: 'Click the mouse at specified screen coordinates',
      parameters: {
        x: param('number', 'X screen coordinate'),
        y: param('number', 'Y screen coordinate'),
      },
      permissionTier: PermissionTier.Approval,
      handler: async (args) => {
        clickAt(args.x as number, args.y as number);
        return { id: crypto.randomUUID(), name: 'click_at', success: true, result: `Clicked at (${args.x}, ${args.y})` };
      },
    });

    this.registry.register({
      name: 'get_mouse_position',
      description: 'Get the current mouse cursor position on screen',
      parameters: {},
      permissionTier: PermissionTier.Safe,
      handler: async () => {
        const pos = getMousePosition();
        return { id: crypto.randomUUID(), name: 'get_mouse_position', success: true, result: pos };
      },
    });

    this.registry.register({
      name: 'move_mouse_to',
      description: 'Move the mouse cursor to specified screen coordinates',
      parameters: {
        x: param('number', 'X screen coordinate'),
        y: param('number', 'Y screen coordinate'),
      },
      permissionTier: PermissionTier.Approval,
      handler: async (args) => {
        moveTo(args.x as number, args.y as number);
        return { id: crypto.randomUUID(), name: 'move_mouse_to', success: true, result: `Moved to (${args.x}, ${args.y})` };
      },
    });

    this.registry.register({
      name: 'capture_screen',
      description: 'Capture the entire screen and return as base64-encoded JPEG',
      parameters: {},
      permissionTier: PermissionTier.Sensitive,
      handler: async () => {
        const image = captureScreen();
        if (image.startsWith('Error:')) {
          return { id: crypto.randomUUID(), name: 'capture_screen', success: false, error: image };
        }
        return { id: crypto.randomUUID(), name: 'capture_screen', success: true, result: image };
      },
    });

    this.registry.register({
      name: 'open_path',
      description: 'Open a file or folder path in Finder, or open it in a specific application. Use this to open directories, projects, or documents in apps like Trae, VS Code, Xcode, Finder, etc.',
      parameters: {
        path: param('string', 'Absolute file system path to open (e.g. /Users/name/Projects/my-app)'),
        appName: param('string', 'Optional application name to open with (e.g. "Finder", "Visual Studio Code", "Trae", "Xcode"). If omitted, opens in the default app for that file type.', false),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const result = openPath(args.path as string, args.appName as string | undefined);
        if (result.startsWith('Error:')) {
          return { id: crypto.randomUUID(), name: 'open_path', success: false, error: result };
        }
        return { id: crypto.randomUUID(), name: 'open_path', success: true, result };
      },
    });

    this.registry.register({
      name: 'read_clipboard',
      description: 'Read the current text content of the system clipboard',
      parameters: {},
      permissionTier: PermissionTier.Sensitive,
      handler: async () => {
        const text = readClipboard();
        return { id: crypto.randomUUID(), name: 'read_clipboard', success: true, result: text };
      },
    });

    this.registry.register({
      name: 'write_clipboard',
      description: 'Write text to the system clipboard',
      parameters: {
        text: param('string', 'Text to copy to the clipboard'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        writeClipboard(args.text as string);
        return { id: crypto.randomUUID(), name: 'write_clipboard', success: true, result: 'Written to clipboard' };
      },
    });

    this.registry.register({
      name: 'read_file',
      description: 'Read the contents of a file from the filesystem',
      parameters: {
        path: param('string', 'Absolute path to the file'),
      },
      permissionTier: PermissionTier.Sensitive,
      handler: async (args) => {
        const result = fileTools.readFile(args.path as string);
        if (result.startsWith('Error:')) {
          return { id: crypto.randomUUID(), name: 'read_file', success: false, error: result };
        }
        return { id: crypto.randomUUID(), name: 'read_file', success: true, result };
      },
    });

    this.registry.register({
      name: 'write_file',
      description: 'Write content to a file on the filesystem',
      parameters: {
        path: param('string', 'Absolute path to the file'),
        content: param('string', 'Content to write to the file'),
      },
      permissionTier: PermissionTier.Sensitive,
      handler: async (args) => {
        const result = fileTools.writeFile(args.path as string, args.content as string);
        if (result.startsWith('Error:')) {
          return { id: crypto.randomUUID(), name: 'write_file', success: false, error: result };
        }
        return { id: crypto.randomUUID(), name: 'write_file', success: true, result };
      },
    });

    this.registry.register({
      name: 'list_directory',
      description: 'List the contents of a directory on the filesystem',
      parameters: {
        path: param('string', 'Absolute path to the directory'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const result = fileTools.listDirectory(args.path as string);
        return { id: crypto.randomUUID(), name: 'list_directory', success: true, result };
      },
    });

    this.registry.register({
      name: 'search_files',
      description: 'Search for files matching a pattern in a directory',
      parameters: {
        pattern: param('string', 'File pattern (e.g. "*.ts", "*.pdf")'),
        path: param('string', 'Directory to search in'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const result = fileTools.searchFiles(args.pattern as string, args.path as string);
        return { id: crypto.randomUUID(), name: 'search_files', success: true, result };
      },
    });

    this.registry.register({
      name: 'open_app',
      description: 'Launch a macOS application by its display name. Use this to start apps like "Safari", "Finder", "Terminal", "Trae", "Visual Studio Code", "Xcode", etc.',
      parameters: {
        name: param('string', 'Application display name (e.g. "Safari", "Finder", "Terminal", "Trae")'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        appTools.openApp(args.name as string);
        return { id: crypto.randomUUID(), name: 'open_app', success: true, result: `Opening ${args.name}` };
      },
    });

    this.registry.register({
      name: 'close_app',
      description: 'Quit a macOS application by its display name',
      parameters: {
        name: param('string', 'Application name to quit'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        appTools.closeApp(args.name as string);
        return { id: crypto.randomUUID(), name: 'close_app', success: true, result: `Closing ${args.name}` };
      },
    });

    this.registry.register({
      name: 'get_active_apps',
      description: 'List all running macOS applications with visible windows',
      parameters: {},
      permissionTier: PermissionTier.Safe,
      handler: async () => {
        const result = appTools.getActiveApps();
        return { id: crypto.randomUUID(), name: 'get_active_apps', success: true, result };
      },
    });

    this.registry.register({
      name: 'switch_to_app',
      description: 'Bring a macOS application to the foreground (activate it). Use this to switch focus to an already running app like "Trae", "Safari", "Finder", etc.',
      parameters: {
        name: param('string', 'Application display name to bring to front'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        appTools.switchToApp(args.name as string);
        return { id: crypto.randomUUID(), name: 'switch_to_app', success: true, result: `Switched to ${args.name}` };
      },
    });

    this.registry.register(webSearchTool);

    this.registry.register({
      name: 'schedule_task',
      description: 'Start a background task. kind="interval" (repeat every everySeconds, e.g. report something), "timer" (fire once after inSeconds — reminders/alarms), or "until" (poll every everySeconds until stopWhen matches, then report once). action.type is "shell" (command), "tool" (toolName+args), or "announce" (text). Set speak=true to say results aloud. Use for "every N…", "remind/wake me in…", "tell me when X is done".',
      parameters: {
        label: param('string', 'Short name for the task (e.g. "memory-watch")'),
        kind: param('string', 'interval | timer | until'),
        everySeconds: param('number', 'Seconds between runs (interval/until). Min 3.', false),
        inSeconds: param('number', 'For timer: fire once after this many seconds', false),
        action: param('object', 'What to run: {type:"shell",command} | {type:"tool",toolName,args} | {type:"announce",text}'),
        speak: param('boolean', 'Speak each result aloud (default true)', false),
        stopWhen: param('object', 'For until: {contains?|matches?|exitZero?|changed?}', false),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        try {
          const t = getTaskScheduler().create({
            label: args.label as string, kind: args.kind as any,
            everySeconds: args.everySeconds as number | undefined,
            inSeconds: args.inSeconds as number | undefined,
            action: args.action as any, stopWhen: args.stopWhen as any,
            speak: args.speak === undefined ? true : Boolean(args.speak),
          });
          return {
            id: crypto.randomUUID(), name: 'schedule_task', success: true,
            result: { id: t.id, label: t.label, _instruction: `Tell the user now, in one short spoken sentence, that you've scheduled "${t.label}" and what it will do.` },
          };
        } catch (e: any) {
          return { id: crypto.randomUUID(), name: 'schedule_task', success: false, error: e.message };
        }
      },
    });

    this.registry.register({
      name: 'stop_task',
      description: 'Stop a running background task by its id or label. Use when the user says "stop that", "cancel the reminder", etc.',
      parameters: {
        idOrLabel: param('string', 'The task id or label to stop'),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        try {
          const stopped = getTaskScheduler().stop(args.idOrLabel as string);
          return { id: crypto.randomUUID(), name: 'stop_task', success: true, result: stopped ? 'stopped' : 'no matching task' };
        } catch (e: any) {
          return { id: crypto.randomUUID(), name: 'stop_task', success: false, error: e.message };
        }
      },
    });

    this.registry.register({
      name: 'list_tasks',
      description: 'List the currently active/scheduled background tasks.',
      parameters: {},
      permissionTier: PermissionTier.Safe,
      handler: async () => {
        try {
          return { id: crypto.randomUUID(), name: 'list_tasks', success: true, result: getTaskScheduler().list() };
        } catch (e: any) {
          return { id: crypto.randomUUID(), name: 'list_tasks', success: false, error: e.message };
        }
      },
    });
  }

  async runTaskAction(action: { type: string; command?: string; toolName?: string; args?: Record<string, unknown>; text?: string }): Promise<{ text: string; exitZero?: boolean }> {
    if (action.type === 'announce') return { text: action.text ?? '' };
    if (action.type === 'shell') {
      const cmd = action.command ?? '';
      if (isDenied(cmd) || !isWhitelisted(cmd)) return { text: `refused: ${cmd}`, exitZero: false };
      const out = runShellCommand(cmd, 10000);
      return { text: out, exitZero: !out.startsWith('Error:') };
    }
    // tool
    const res = await this.handleToolCall(action.toolName ?? '', action.args ?? {});
    return { text: String(res.success ? (res.result ?? 'ok') : res.error), exitZero: res.success };
  }

  async handleToolCall(name: string, args: Record<string, unknown>, sessionId = 'default'): Promise<ToolResult> {
    const tool = this.registry.get(name);
    if (!tool) {
      return {
        id: crypto.randomUUID(),
        name,
        success: false,
        error: `Unknown tool: ${name}`,
      };
    }
    
    if (tool.permissionTier === PermissionTier.Sensitive || tool.permissionTier === PermissionTier.Approval) {
      console.log(`\n[YURI:Security] Executing risky tool '${name}' (Tier: ${tool.permissionTier}). Ensure Yuri asked for verbal/chat confirmation!`);
    }

    return tool.handler(args, { sessionId });
  }

  private toGeminiParam(p: ToolParameter): Record<string, unknown> {
    const result: Record<string, unknown> = {
      type: p.type,
      description: p.description,
    }
    if (p.type === 'array' && p.items) {
      result.items = this.toGeminiParam(p.items)
    }
    if (p.type === 'object' && p.properties) {
      result.properties = Object.fromEntries(
        Object.entries(p.properties).map(([k, v]) => [k, this.toGeminiParam(v)])
      )
    }
    if (p.enum) {
      result.enum = p.enum
    }
    return result
  }

  getToolDeclarations(): Array<Record<string, unknown>> {
    return this.registry.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(tool.parameters).map(([key, p]) => [key, this.toGeminiParam(p)])
        ),
        required: Object.entries(tool.parameters)
          .filter(([, p]) => p.required)
          .map(([key]) => key),
      },
    }));
  }

  getRegistry(): ToolRegistry {
    return this.registry;
  }

  async initialize(): Promise<void> {
    console.log(`[YURI:tool] Agent initialized with ${this.registry.list().length} tools`);
  }

  async shutdown(): Promise<void> {
  }
}
