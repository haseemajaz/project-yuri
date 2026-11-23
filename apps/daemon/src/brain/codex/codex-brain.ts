// apps/daemon/src/brain/codex/codex-brain.ts
//
// Codex exec-server as Yuri's brain: persistent WebSocket connection, sessions managed server-side.
// Mirrors OpencodeBrain architecture.

import fs from 'node:fs';
import path from 'node:path';
import type { ActivityLog } from '../../activity-log';
import { DECLINED_TEXT as DECLINED, redactGrants } from '../../job-progress';
import type { Usage } from '../../spend/usage';
import type { BrainId, TierModel } from '../brain-choice';
import {
  BrainTimeout,
  BrainUnavailable,
  thinkHardCap,
  type Brain,
  type BrainCapabilities,
  type BrainModelOption,
  type BrainStatus,
  type RunJobOptions,
  type SessionDigest,
  type SpendInput,
  type StageEvent,
  type ThinkRequest,
} from '../brain';
import type { YuriForm } from '../forms';
import type { PermissionReply, PermissionRequest } from '../permissions';
import { BRAIN_RUNS_DIR } from '../run-files';
import { RunApprovals, type RunApprovalsDeps } from '../run-approvals';
import { RunQuestions } from '../run-questions';
import type { BrainRun, BrainRunKind, BrainRuns } from '../runs';
import { UsageTally } from '../usage-tally';
import type { Worker } from '../workers';
import { CODEX_SHELL_TOOLS, CODEX_SUBAGENT_TOOLS } from './approve';
import { codexArgv, codexEnv } from './argv';
import { createCodexClient, type CodexClient } from './client';
import { ensureCodexServer, stopCodexServer, buildCodexConfig } from './runtime';

const STATUS_TTL_MS = 10 * 60_000;
const MODELS_TTL_MS = 60 * 60_000;
const JOB_TIMEOUT_MS = 15 * 60_000;
const SUMMARY_TIMEOUT_MS = 90_000;
const THINK_IDLE_MS = 35_000;
const SHUTDOWN_GRACE_MS = 6_000;
const VERSION_TIMEOUT_MS = 10_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_INSTALLED = "Codex CLI isn't installed";
const NOT_SIGNED_IN = "Codex CLI isn't authenticated — run `codex login` in a terminal";

export interface CodexBrainDeps {
  runs: BrainRuns;
  approvals: { grants: Pick<import('../../routines/grants').RoutineGrants, 'forRun'>; activity: Pick<ActivityLog, 'record'>; timeoutMs?: number; judge?: RunApprovalsDeps['judge']; hasWindow?: RunApprovalsDeps['hasWindow']; speakDeny?: RunApprovalsDeps['speakDeny'] };
  questions: RunQuestions;
  endpoint: () => { url: string; token: string; baseUrl?: string } | null;
  briefFor(run: BrainRun): Promise<string>;
  homeDir?: string;
  runsDir?: string;
  now?: () => number;
}

interface RunSpec {
  kind: BrainRunKind;
  task: string;
  prompt: string;
  cwd: string;
  title: string;
  profile: import('../permission-profiles').ProfileName;
  model: TierModel;
  resumeConversationId?: string;
  jobId?: string;
  routineRunId?: string;
  specialistId?: string;
  specialist?: import('../../specialists/run').SpecialistRun;
  workers: Worker[];
  hardMs: number;
  idleMs?: number;
  signal?: AbortSignal;
  onSession?: (conversationId: string) => void;
  onStage?: (s: StageEvent) => void;
  onEvent?: (e: import('./client').ServerNotification) => void;
  onLateUsage?: (u: Usage) => void;
}

interface RunOutcome {
  conversationId: string;
  finalText: string | null;
  declined: boolean;
  early: boolean;
  secs: string;
  result?: import('./client').ThreadItem;
  kind: 'done' | 'timeout' | 'stalled' | 'error' | 'aborted';
}

interface LiveRun {
  conversationId: string;
  interrupt(): void;
  declined: boolean;
  feed: StageFeed;
}

const errText = (err: unknown): string => (err as Error)?.message ?? String(err);

function clipLine(s: string, n = 120): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

function redactSecrets(s: string): string {
  return redactGrants(s)
    .replace(/\bBearer\s+\S+/gi, 'Bearer ***')
    .replace(/\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD))=\S+/g, '$1=***')
    .replace(/--password(?:=|\s+)\S+/g, '--password ***');
}

function stderrHint(stderr: string): string {
  const line = stderr.split('\n').map((l) => l.trim()).find(Boolean);
  return line ? `: ${clipLine(redactSecrets(line), 160)}` : '';
}

const spendLabel = (m: TierModel): string =>
  `codex/${m.model || 'gpt-4o'}${m.effort && m.effort !== 'default' ? ` (effort ${m.effort})` : ''}`;

const toolLabel = (name: string): string => name;

function toolWhat(input: unknown): { command?: string; file?: string } {
  const o = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  const command = s(o.command) ?? s(o.cmd) ?? s(o.script);
  if (command) return { command: command.split('\n')[0]! };
  const file = s(o.path) ?? s(o.file_path) ?? s(o.file) ?? s(o.directory);
  return file ? { file } : {};
}

function toolStage(name: string, input: unknown): StageEvent {
  const tool = toolLabel(name);
  const { command, file } = toolWhat(input);
  let detail: string;
  if (command) detail = `Running: ${command}`;
  else if (file) detail = `${/write|edit|patch/i.test(name) ? 'Editing' : 'Reading'} ${file}`;
  else detail = `Using ${tool}`;
  const what = command ?? file;
  return {
    stage: 'using_tool',
    detail: clipLine(redactSecrets(detail)),
    logLine: clipLine(redactSecrets(what ? `${tool} ${what}` : tool)),
  };
}

class StageFeed {
  private last: StageEvent['stage'] | null = null;
  constructor(private readonly onStage?: (s: StageEvent) => void) {}
  emit(s: StageEvent): void {
    if (!this.onStage) return;
    if (s.stage !== 'using_tool' && s.stage === this.last) return;
    this.last = s.stage;
    try { this.onStage(s); } catch (e) { console.error('[YURI:brain] onStage failed:', e); }
  }
  event(e: import('./client').ServerNotification): void {
    if (e.method === 'thread/started') this.emit({ stage: 'starting', logLine: 'Started' });
    else if (e.method === 'turn/started') this.emit({ stage: 'thinking' });
    else if (e.method === 'item/started') {
      const item = (e as any).params.item;
      if (item.type === 'tool_call') {
        this.emit(toolStage(item.name ?? '', item.arguments ?? {}));
      } else if (item.type === 'message' && item.content) {
        this.emit({ stage: 'writing', logLine: 'Writing the reply…' });
      }
    } else if (e.method === 'error') {
      this.emit({ stage: 'failed', detail: (e as any).params.message });
    }
  }
}

const jobDeclined = (): Error => Object.assign(new Error(DECLINED), { name: 'JobDeclined' });
const aborted = (): Error => Object.assign(new Error('cancelled'), { name: 'AbortError' });

export class CodexBrain implements Brain {
  readonly id = 'codex' as const;

  readonly capabilities: BrainCapabilities = {
    toolFreeRuns: true,
    approvals: 'cards',
    yuriTools: false,
    chooseSessionId: false,
    reportsCost: false,
    persistsAlways: false,
    enforcedReadonly: false,
    auditedEdits: false,
  };

  onSpend: ((r: SpendInput) => void) | null = null;
  onPermission: ((p: PermissionRequest) => void) | null = null;
  onPermissionResolved: ((id: string, reply: string) => void) | null = null;
  onForm: ((f: YuriForm) => void) | null = null;
  onFormResolved: ((id: string) => void) | null = null;

  private readonly deps: CodexBrainDeps;
  private readonly questions: RunQuestions;
  private readonly now: () => number;
  private readonly tally: UsageTally;
  private readonly approvals: RunApprovals;
  private readonly live = new Map<string, LiveRun>();
  private client: CodexClient | null = null;
  private serverUrl: string | null = null;
  private serverToken: string | null = null;
  private current: BrainStatus = { state: 'idle', binary: null, agent: 'codex' };
  private statusListener: ((s: BrainStatus) => void) | null = null;
  private checkedAt = 0;
  private checking: Promise<void> | null = null;
  private persistFailNoted = false;
  private stopping = false;
  private models: { at: number; list: BrainModelOption[] } | null = null;

  constructor(deps: CodexBrainDeps) {
    this.deps = deps;
    this.questions = deps.questions;
    this.now = deps.now ?? Date.now;
    this.tally = new UsageTally(this.now);
    this.approvals = new RunApprovals({
      prefix: 'xperm_',
      runs: deps.runs,
      grants: deps.approvals.grants,
      activity: deps.approvals.activity,
      judge: deps.approvals.judge,
      hasWindow: deps.approvals.hasWindow,
      speakDeny: deps.approvals.speakDeny,
      interrupt: (token) => this.declineRun(token),
      persistAlways: () => { throw new Error('Codex does not support "Always"'); },
      shellTools: CODEX_SHELL_TOOLS,
      subagentTools: CODEX_SUBAGENT_TOOLS,
      ...(deps.approvals.timeoutMs !== undefined ? { timeoutMs: deps.approvals.timeoutMs } : {}),
    });

    this.approvals.onPermission = (p) => {
      const r = this.liveBySession(p.sessionId);
      r?.feed.emit({ stage: 'waiting_approval', detail: 'Waiting for your OK' });
      this.hold(p.id, r);
      this.onPermission?.(p);
    };
    this.approvals.onResolved = (id, reply) => {
      this.release(id);
      this.onPermissionResolved?.(id, reply);
    };
    this.questions.onForm = (f) => {
      const r = this.liveBySession(f.sessionId);
      r?.feed.emit({ stage: 'waiting_answer', detail: 'Waiting for your answer' });
      this.hold(f.id, r);
      this.onForm?.(f);
    };
    this.questions.onResolved = (id) => {
      this.release(id);
      this.onFormResolved?.(id);
    };
  }

  get status(): BrainStatus {
    return this.current;
  }

  setOnStatusChange(fn: (s: BrainStatus) => void): void {
    this.statusListener = fn;
  }

  async warm(): Promise<void> {
    try { await this.ensureStatus(); } catch (e) { console.warn('[YURI:brain] Codex status check failed:', errText(e)); }
  }

  async recheck(): Promise<void> {
    this.checkedAt = 0;
    await this.warm();
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    // Expire all pending approvals/forms
    for (const token of [...this.live.keys()]) {
      this.approvals.expireRun(token);
      this.deps.questions.expireRun(token);
    }
    // Disconnect client
    if (this.client) {
      this.client.disconnect();
      this.client = null;
    }
    // Stop the exec-server
    stopCodexServer((msg) => console.log(msg));
  }

  private hold(id: string, r: LiveRun | undefined): void {
    if (!r) return;
    // For Codex server, we don't have a hold/release mechanism like runCodex
    // The server handles its own idle timeouts
  }

  private release(id: string): void {
    // No-op for server-based approach
  }

  private setStatus(s: BrainStatus): void {
    const prev = this.current;
    this.current = s;
    const same = prev.state === s.state
      && (prev as { detail?: string }).detail === (s as { detail?: string }).detail
      && prev.version === s.version;
    if (same) return;
    try { this.statusListener?.(s); } catch (e) { console.error('[YURI:brain] status listener failed:', e); }
  }

  private async ensureStatus(): Promise<void> {
    if (this.checkedAt && this.now() - this.checkedAt < STATUS_TTL_MS) return Promise.resolve();
    if (!this.checking) {
      this.checking = this.checkVersion().finally(() => { this.checking = null; });
    }
    return this.checking;
  }

  private async checkVersion(): Promise<void> {
    let s: BrainStatus;
    try {
      // Use a simple exec to check version
      const { execFile } = await import('node:child_process');
      const { code, stdout } = await new Promise<{ code: number; stdout: string }>((resolve) => {
        execFile('codex', ['--version'], { timeout: VERSION_TIMEOUT_MS }, (err, stdout) => {
          if (!err) return resolve({ code: 0, stdout: String(stdout) });
          const code = (err as NodeJS.ErrnoException).code;
          if (typeof code === 'number') return resolve({ code, stdout: String(stdout ?? '') });
          resolve({ code: -1, stdout: '' });
        });
      });
      const version = stdout.match(/\d+\.\d+\.\d+/)?.[0];
      s = code === 0
        ? { state: 'ready', binary: 'codex', agent: 'codex', ...(version ? { version } : {}) }
        : { state: 'failed', binary: 'codex', agent: 'codex', detail: `\`codex --version\` exited with code ${code}` };
    } catch (err) {
      const enoent = (err as NodeJS.ErrnoException).code === 'ENOENT';
      s = { state: 'failed', binary: null, agent: 'codex', detail: enoent ? NOT_INSTALLED : `Codex CLI could not be checked (${errText(err).slice(0, 120)})` };
      if (!enoent) {
        this.checkedAt = this.now() - STATUS_TTL_MS + 30_000;
        this.setStatus(s);
        return;
      }
    }
    this.checkedAt = this.now();
    this.setStatus(s);
  }

  private async ensureClient(): Promise<CodexClient> {
    if (this.client && this.client.isConnected()) return this.client;
    
    const homeDir = this.deps.homeDir ?? process.env.HOME ?? process.cwd();
    const { url, token } = await ensureCodexServer(
      (msg) => console.log(msg),
      { now: this.now, homeDir }
    );
    
    this.serverUrl = url;
    this.serverToken = token;
    
    this.client = createCodexClient({
      url,
      token,
      log: (msg) => console.log(msg),
      onNotification: (notification) => this.handleNotification(notification),
      onClose: () => {
        this.client = null;
        this.setStatus({ state: 'failed', binary: 'codex', agent: 'codex', detail: 'Disconnected from exec-server' });
      },
      onError: (err) => {
        console.error('[YURI:codex] Client error:', err);
        this.client = null;
        this.setStatus({ state: 'failed', binary: 'codex', agent: 'codex', detail: err.message });
      }
    });
    
    await this.client.connect();
    await this.client.initialize({
      clientInfo: { name: 'Yuri', version: '1.0' },
      capabilities: { protocolVersion: '1' }
    });
    
    this.setStatus({ state: 'ready', binary: 'codex', agent: 'codex' });
    return this.client;
  }

  private handleNotification(notification: import('./client').ServerNotification): void {
    // Route notifications to the appropriate live run
    if (notification.method === 'item/started' || notification.method === 'item/completed') {
      const params = (notification as any).params;
      const conversationId = params.threadId;
      const r = this.liveBySession(conversationId);
      r?.feed.event(notification);
    } else if (notification.method === 'turn/started' || notification.method === 'turn/completed') {
      const params = (notification as any).params;
      const conversationId = params.threadId;
      const r = this.liveBySession(conversationId);
      r?.feed.event(notification);
    } else if (notification.method === 'error') {
      // Broadcast error to all live runs?
      for (const r of this.live.values()) {
        r.feed.event(notification);
      }
    }
    // Forward to any listener
    // (We don't have a generic onEvent callback in the new spec)
  }

  private async execute(spec: RunSpec): Promise<RunOutcome> {
    const endpoint = this.deps.endpoint();
    if (!endpoint) throw new BrainUnavailable("Yuri's connector endpoint isn't running");
    
    let conversationId = spec.resumeConversationId ?? '';
    const run = this.deps.runs.start({
      agent: 'codex' as BrainId, sessionId: conversationId || 'pending', kind: spec.kind, cwd: spec.cwd, title: spec.title, workers: spec.workers,
      ...(spec.jobId ? { jobId: spec.jobId } : {}),
      ...(spec.routineRunId ? { routineRunId: spec.routineRunId } : {}),
      ...(spec.specialistId ? { specialistId: spec.specialistId } : {}),
    });
    const token = run.token;
    let files: import('../run-files').RunFiles | null = null;
    const t0 = this.now();
    
    try {
      let brief = '';
      try { brief = await this.deps.briefFor(run); } catch (e) { console.warn('[YURI:brain] Codex brief failed; running without it:', errText(e)); }
      const resume = !!spec.resumeConversationId;
      
      const { writeRunFiles } = await import('../run-files');
      files = writeRunFiles(this.deps.runsDir ?? BRAIN_RUNS_DIR, {
        ...(brief && !resume ? { brief } : {}),
        ...(endpoint ? { mcp: { endpointUrl: endpoint.url, token, consumer: 'Yuri (codex)', tokenFromEnv: true } } : {}),
      });
      
      const client = await this.ensureClient();
      
      // Start or resume thread
      if (resume && conversationId) {
        const res = await client.threadResume({ threadId: conversationId });
        conversationId = res.threadId;
      } else {
        const profileMap: Record<string, import('./client').AskForApproval> = {
          readonly: 'never',
          'routine-allow': { granular: { sandbox_approval: true, rules: false, skill_approval: false, request_permissions: false, mcp_elicitations: false } },
          default: 'on-request'
        };
        const approvalPolicy = profileMap[spec.profile] ?? 'on-request';
        const sandboxMap: Record<string, import('./client').SandboxMode> = {
          readonly: 'read-only',
          'routine-allow': 'workspace-write',
          default: 'workspace-write'
        };
        
        const res = await client.threadStart({
          cwd: spec.cwd,
          model: spec.model.model,
          approvalPolicy,
          sandbox: sandboxMap[spec.profile] ?? 'workspace-write',
          baseInstructions: brief || undefined,
        });
        conversationId = res.threadId;
      }
      
      spec.onSession?.(conversationId);
      
      // Send the turn
      const input: import('./client').UserInput[] = [
        { type: 'text', text: spec.prompt, text_elements: [] }
      ];
      
      const turnRes = await client.turnStart({
        threadId: conversationId,
        input,
        cwd: spec.cwd,
        approvalPolicy: spec.profile === 'readonly' ? 'never' : 'on-request',
      });
      
      const feed = new StageFeed(spec.onStage);
      const entry: LiveRun = { 
        conversationId, 
        interrupt: () => client.turnInterrupt({ threadId: conversationId, turnId: turnRes.turnId }),
        declined: false, 
        feed 
      };
      this.live.set(token, entry);
      
      let finalText: string | null = null;
      let completed = false;
      let lastItemId: string | null = null;
      
      // Wait for turn completion via notifications
      // We'll poll the thread status or wait for a completion signal
      const maxWaitMs = spec.hardMs;
      const startWait = this.now();
      
      while (!completed && this.now() - startWait < maxWaitMs) {
        await new Promise(r => setTimeout(r, 500));
        
        // Check thread status
        try {
          const thread = await client.threadRead({ threadId: conversationId });
          if (thread.status === 'completed' || thread.status === 'failed' || thread.status === 'archived') {
            completed = true;
            // Get the last assistant message
            const lastItem = thread.items.filter(i => i.type === 'agentMessage').pop();
            if (lastItem && 'text' in lastItem) {
              finalText = (lastItem as any).text;
            }
            break;
          }
        } catch (e) {
          console.warn('[YURI:codex] Failed to read thread:', errText(e));
        }
      }
      
      if (!completed) {
        // Timeout - interrupt the turn
        try { await client.turnInterrupt({ threadId: conversationId, turnId: turnRes.turnId }); } catch {}
        return {
          conversationId,
          finalText: null,
          declined: entry.declined,
          early: false,
          secs: ((this.now() - t0) / 1000).toFixed(1),
          kind: 'timeout'
        };
      }
      
      const secs = ((this.now() - t0) / 1000).toFixed(1);
      return {
        conversationId,
        finalText,
        declined: entry.declined,
        early: false,
        secs,
        kind: finalText ? 'done' : 'error'
      };
      
    } finally {
      this.live.delete(token);
      this.deps.runs.end(token, 'done');
      files?.cleanup();
      this.approvals.expireRun(token);
      this.deps.questions.expireRun(token);
    }
  }

  private declineRun(token: string): void {
    const r = this.live.get(token);
    if (!r) return;
    r.declined = true;
    r.interrupt();
  }

  private liveBySession(conversationId: string): LiveRun | undefined {
    for (const r of this.live.values()) if (r.conversationId === conversationId) return r;
    return undefined;
  }

  private markNotSignedIn(): void {
    this.checkedAt = this.now();
    this.setStatus({ state: 'failed', binary: 'codex', agent: 'codex', detail: NOT_SIGNED_IN });
  }

  private static failure(o: RunOutcome, job: boolean, timeoutMs: number): Error {
    const msg = o.finalText ? `${o.finalText}` : `Codex failed (${o.kind}) after ${o.secs}s`;
    if (o.kind === 'timeout') return job ? new Error(`timed out after ${Math.round(timeoutMs / 60_000)} min`) : new BrainTimeout();
    if (o.kind === 'stalled') return new BrainTimeout();
    return new Error(msg.slice(0, 500));
  }

  private static answer(o: RunOutcome): string | null {
    return o.finalText?.trim() ?? null;
  }

  private thinkDir(): string {
    const dir = path.join(this.deps.runsDir ?? BRAIN_RUNS_DIR, '..', 'workspace');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
    return dir;
  }

  async attemptThink(req: ThinkRequest): Promise<{ text: string; sessions: string[] }> {
    await this.assertUsable().catch((err) => { throw Object.assign(err, { sessions: [] as string[] }); });
    const sessions: string[] = [];
    const label = `codex/${req.model.model || 'gpt-4o'}`;
    try {
      const o = await this.execute({
        kind: 'think', task: req.task, prompt: req.prompt, cwd: req.cwd || this.thinkDir(),
        title: req.task.split('\n')[0]!.slice(0, 60) || 'think',
        profile: req.profile, model: req.model, workers: req.workers,
        hardMs: thinkHardCap(req), idleMs: THINK_IDLE_MS,
        onSession: (sid) => sessions.push(sid),
        ...(req.onStage ? { onStage: req.onStage } : {}),
        ...(req.signal ? { signal: req.signal } : {}),
        onLateUsage: (usage) => {
          try {
            this.onSpend?.({ source: 'think', agent: 'codex', refId: sessions[0]!, label: `${req.task.split('\n')[0]} · ${spendLabel(req.model)}`, usage });
          } catch (e) { console.error('[YURI:brain] onSpend failed:', e); }
        },
      });
      if (o.declined) {
        req.trace.push(`${label}: you declined, stopped after ${o.secs}s`);
        return { text: DECLINED, sessions };
      }
      const text = CodexBrain.answer(o);
      if (text?.trim()) {
        req.trace.push(`${label}: answered in ${o.secs}s${o.early ? ' (result still pending; its usage is booked when it comes)' : o.result ? '' : ' (no result event; no usage)'}`);
        return { text, sessions };
      }
      const why = o.kind === 'timeout' ? `timed out after ${o.secs}s`
        : o.kind === 'stalled' ? `hung — no activity for ${THINK_IDLE_MS / 1000}s (after ${o.secs}s)`
        : `${o.kind}${o.result ? ` (${o.result.type})` : ''} after ${o.secs}s`;
      req.trace.push(`${label}: ${why}`);
      const err = o.kind === 'done' && o.result?.type === 'agentMessage' ? new Error('empty answer from Codex') : CodexBrain.failure(o, false, req.timeoutMs);
      throw err;
    } catch (err) {
      throw Object.assign(err instanceof Error ? err : new Error(errText(err)), { sessions: [...sessions] });
    }
  }

  async summarise(
    text: string,
    maxChars: number,
    opts: { timeoutMs?: number; model: TierModel; onStage?: (s: StageEvent) => void },
  ): Promise<string> {
    await this.assertUsable();
    const prompt = `Summarise these day summaries into one paragraph of at most ${maxChars} characters. Keep names, decisions, open threads and dates. Use only what is written here.\n\n${text}`;
    const timeoutMs = opts.timeoutMs ?? SUMMARY_TIMEOUT_MS;
    const o = await this.execute({
      kind: 'summary', task: 'summary', prompt, cwd: this.thinkDir(), title: 'summary', profile: 'summary', model: opts.model,
      workers: [], hardMs: timeoutMs, ...(opts.onStage ? { onStage: opts.onStage } : {}),
      onLateUsage: () => {},
    });
    const answer = CodexBrain.answer(o);
    if (answer?.trim()) return answer.trim();
    if (o.kind === 'done' && o.result?.type === 'agentMessage') throw new Error('empty answer from Codex');
    throw CodexBrain.failure(o, false, timeoutMs);
  }

  async runJob(task: string, cwd: string, opts: RunJobOptions & { model: TierModel }): Promise<string> {
    const timeoutMs = opts.timeoutMs ?? JOB_TIMEOUT_MS;
    if (opts.resumeSessionId !== undefined && !UUID_RE.test(opts.resumeSessionId)) {
      throw new Error(`the session ${JSON.stringify(opts.resumeSessionId).slice(0, 60)} can't be continued in Codex — start a new job instead`);
    }
    if (opts.resumeSessionId && this.deps.runs.bySession(opts.resumeSessionId)?.state === 'running') {
      throw new Error('that Codex session is still running — wait for it to finish, or start a new job');
    }
    await this.assertUsable();
    const lines: string[] = [];
    let text = '';
    const flushText = () => {
      const t = text.trim();
      text = '';
      if (t) lines.push(t);
    };
    const progress = () => {
      if (!opts.onProgress) return;
      try { opts.onProgress(redactGrants([...lines, text.trim()].filter(Boolean).join('\n'))); } catch (err) { console.error('[YURI:brain] onProgress failed:', err); }
    };
    const kind: BrainRunKind = opts.routineRunId ? 'routine' : (opts.kind ?? 'job');
    const profile: import('../permission-profiles').ProfileName = opts.profile ?? (opts.agent === 'plan' ? 'readonly' : 'default');
    const o = await this.execute({
      kind, task, prompt: task, cwd, profile, model: opts.model, workers: opts.workers ?? [],
      title: task.split('\n')[0]!.slice(0, 80) || 'job',
      hardMs: timeoutMs,
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.resumeSessionId ? { resumeConversationId: opts.resumeSessionId } : {}),
      ...(opts.jobId ? { jobId: opts.jobId } : {}),
      ...(opts.routineRunId ? { routineRunId: opts.routineRunId } : {}),
      ...(opts.specialist ? { specialistId: opts.specialist.id } : {}),
      ...(opts.onStage ? { onStage: opts.onStage } : {}),
      ...(opts.onSession ? { onSession: opts.onSession } : {}),
      onEvent: (e) => {
        if (e.method === 'item/completed') {
          const params = (e as any).params;
          if (params.item.type === 'agentMessage' && params.item.text) {
            text += params.item.text;
            progress();
            return;
          }
        }
        const line = this.formatEvent(e);
        if (!line) return;
        flushText();
        lines.push(line);
        progress();
      },
    });
    console.log(`[YURI:brain] Codex job ${o.conversationId} ended ${o.kind} in ${o.secs}s`);
    if (o.declined) throw jobDeclined();
    if (opts.signal?.aborted || o.kind === 'aborted') throw aborted();
    const answer = CodexBrain.answer(o);
    if (answer?.trim()) return answer;
    if (o.kind === 'done' && o.result?.type === 'agentMessage') return '(job finished with no text output)';
    throw CodexBrain.failure(o, true, timeoutMs);
  }

  private formatEvent(e: import('./client').ServerNotification): string | null {
    if (e.method === 'thread/started') return `▸ started (${(e as any).params.threadId.slice(0, 8)})`;
    if (e.method === 'item/started') {
      const params = (e as any).params;
      if (params.item.type === 'tool_call') {
        const { command, file } = toolWhat(params.item.arguments ?? {});
        const what = command ?? file;
        return `→ ${toolLabel(params.item.name ?? '')}${what ? `  ${clipLine(what)}` : ''}`;
      }
    }
    if (e.method === 'item/completed') {
      const params = (e as any).params;
      if (params.item.type === 'tool_output') {
        return params.item.error ? `✗ ${toolLabel(params.item.name ?? '')} didn't run` : null;
      }
      if (params.item.type === 'error') {
        return `✗ ${params.item.error?.message ?? 'error'}`;
      }
    }
    if (e.method === 'error') {
      return `▸ ended: ${(e as any).params.message}`;
    }
    return null;
  }

  takeUsage(ids: string[]): Usage | null {
    return this.tally.take(ids);
  }

  reopenUsage(id: string): void {
    this.tally.reopen(id);
  }

  listPermissions(): PermissionRequest[] {
    return this.approvals.list();
  }

  async replyPermission(id: string, reply: PermissionReply): Promise<{ ok: boolean; error?: string }> {
    return this.approvals.reply(id, reply);
  }

  ownsPermission(id: string): boolean {
    return this.approvals.owns(id);
  }

  ownsForm(id: string): boolean {
    return this.questions.owns(id);
  }

  listForms(): YuriForm[] {
    return this.questions.list();
  }

  async replyForm(id: string, answers: Record<string, unknown>): Promise<boolean> {
    return this.questions.reply(id, answers);
  }

  private ownRun(sid: string): BrainRun | undefined {
    const r = this.deps.runs.bySession(sid);
    return r && r.agent === 'codex' ? r : undefined;
  }

  ownsSession(id: string): boolean {
    return !!this.ownRun(id);
  }

  async sessionInfo(sid: string): Promise<{ directory?: string; title?: string } | null> {
    const r = this.ownRun(sid);
    return r ? { directory: r.cwd, title: r.title } : null;
  }

  async sessionKind(sid: string): Promise<string | undefined> {
    return this.ownRun(sid)?.kind;
  }

  async sessionWorkers(sid: string): Promise<Worker[]> {
    return [...(this.ownRun(sid)?.workers ?? [])];
  }

  async digestSession(sid: string, _dir: string): Promise<SessionDigest | null> {
    const r = this.ownRun(sid);
    return r ? { outcome: '', files: [], compacted: false } : null;
  }

  async openInTerminalCommand(sid: string, _dir: string): Promise<{ command: string; env: Record<string, string> } | null> {
    if (!sid || sid === 'pending') return null;
    return { command: `codex exec resume --last`, env: {} };
  }

  async listModels(): Promise<BrainModelOption[] | null> {
    if (this.models && this.now() - this.models.at < MODELS_TTL_MS) return this.models.list;
    try {
      const client = await this.ensureClient();
      // There's no models/list in the current protocol, fallback to CLI
      const { execFile } = await import('node:child_process');
      const out = await new Promise<{ code: number; stdout: string }>((resolve) => {
        execFile('codex', ['models'], { timeout: VERSION_TIMEOUT_MS }, (err, stdout) => {
          if (!err) return resolve({ code: 0, stdout: String(stdout) });
          resolve({ code: -1, stdout: '' });
        });
      });
      if (out.code !== 0) return null;
      const list: BrainModelOption[] = [];
      for (const line of out.stdout.split('\n')) {
        const [id, ...rest] = line.trim().split(/\s+/);
        if (!id) continue;
        list.push({ model: id, label: rest.join(' ') || id, efforts: ['low', 'medium', 'high'] });
      }
      if (!list.length) return null;
      this.models = { at: this.now(), list };
      return list;
    } catch {
      return null;
    }
  }

  private async assertUsable(): Promise<void> {
    await this.ensureStatus();
    if (this.current.state === 'failed') throw new BrainUnavailable(this.current.detail ?? 'Codex CLI is unavailable');
  }
}