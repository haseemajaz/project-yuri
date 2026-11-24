import { spawn, type ChildProcessByStdio } from 'child_process';
import type { Readable } from 'stream';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { Worker } from './brain/opencode-brain';
import { brain } from './brain/brain-router';
import type { Depth } from './brain/tiers';
import type { BrainId, ReasoningEffort } from './brain/brain-choice';
import type { ProfileName } from './brain/permission-profiles';
import { expandedPath, findExecutable } from './system-path';
import { AgyEventFormatter, DECLINED_TEXT, agyArgs, agyBlockedMessage, agyEndedBlocked, agyEnv, agyCloseMessage, agyDeniedTools, agyFailureMessage, agyRunFailed, formatClaudeEvent, LineSplitter, quotaError } from './job-progress';
import { codexArgv, codexEnv } from './brain/codex/argv';
import { runCodex, type CodexRunHandle } from './brain/codex/run';
import { composeAgentPrompt } from './projects/agent-brief';
import { claudeJobEnv, claudeMcpArgs, currentAgentMcp } from './connectors/consumers';
import { isInstalled as agyHookInstalled } from './agy/approval-hook';
import { changedSince, gitStatusEntries } from './tools/git-tools';
import type { SpendRecord } from './spend/ledger';
import type { SpecialistRun } from './specialists/run';
import { fromAgyResult, fromClaudeResult, type Usage } from './spend/usage';

const formatWait = (ms: number): string => {
  const m = Math.floor(ms / 60_000);
  const sec = Math.round((ms % 60_000) / 1000);
  return [m ? `${m} min` : '', sec || !m ? `${sec} s` : ''].filter(Boolean).join(' ');
};

/** Under the plugin client's 10 min 30 s wait, with room for the answer to travel back. */
const DELEGATE_WAIT_MS = 9 * 60_000 + 30_000;

/** How her own job's brain is named in its log and messages. */
const BRAIN_LABEL: Record<string, string> = { opencode: 'opencode', claude: 'Claude Code', agy: 'Antigravity' };
const brainLabel = (agent: string): string => BRAIN_LABEL[agent] ?? agent;

export interface Job {
  id: string;
  /** opencode / claude / antigravity for a dispatched worker; for her own job (`viaBrain`), the brain that ran it (opencode, claude, agy). */
  agent: string;
  task: string;
  /** Yuri's project context, prepended to the task the agent receives (shown in its tab). */
  brief?: string;
  pid?: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  logFile: string;
  startTime: number;
  /** The agent's own session: opencode's (for "Open in opencode"), or Claude
   *  Code's / agy's conversation id (from its stream). What lets a later job continue this one. */
  sessionId?: string;
  /** The past job this one continues, in that job's session. */
  continuedFrom?: string;
  /** The model the agent was told to use, when it takes one (Settings → Background agents). */
  model?: string;
  /** Set when it ends — what the Activity view shows when a job fails. */
  endTime?: number;
  cwd?: string;
  exitCode?: number | null;
  signal?: string | null;
  /** Why it failed, when the reason is not just an exit code (spawn error, SDK error). */
  error?: string;
  /** Set for a scheduled routine's run: it owns its own delivery, so no generic "job finished" announcement. */
  origin?: 'routine';
  /** Run for an opencode session (dispatchAndWait): its spend is booked as `delegated`. */
  delegated?: boolean;
  /** What a CLI agent reported at the end of its run (her own jobs read the brain's tally instead). */
  usage?: Usage;
  /** Her own job, run on her chosen brain (dispatched as 'opencode'), not a named worker's process. */
  viaBrain?: boolean;
  specialistId?: string;
  specialistName?: string;
}

export interface DispatchOpts {
  specialist?: SpecialistRun;
  /** Set by dispatchAndWait: books the job's spend as `delegated`. */
  delegated?: boolean;
  model?: string;
  resume?: { sessionId: string; fromJob: string };
  brief?: string;
  /** What the agent receives instead of composeAgentPrompt(task, brief); `task` stays the display label. */
  prompt?: string;
  /** opencode agent to run as (e.g. 'plan'). opencode jobs only. */
  opencodeAgent?: string;
  /** Permission profile for the job's session; wins over the one `opencodeAgent` implies
   *  (plan → readonly, else default). opencode jobs only. */
  profile?: ProfileName;
  /** Background CLIs the opencode session may hand work to. opencode jobs only. */
  workers?: Worker[];
  /** The routine run this job is (tagged on its session, which is then a `routine` session). opencode jobs only. */
  routineRunId?: string;
  /** Hard cap on the run, passed to opencode's runJob. opencode jobs only. */
  timeoutMs?: number;
  /** Abort signal to cancel the job externally. */
  abortSignal?: AbortSignal;
  origin?: 'routine';
  /** Called once when the job ends (completed / failed / cancelled), with its FULL text — '' unless
   *  completed, except a job the user declined, which gets DECLINED_TEXT (see jobDeclined). */
  onSettled?: (job: Job, text: string) => void;
  /** The opencode session the run lands in, as soon as it exists. opencode jobs only. */
  onSession?: (sessionId: string) => void;
  /** Model tier (the router picks one when omitted) and a per-run reasoning effort. Her own jobs only. */
  depth?: Depth;
  effort?: ReasoningEffort;
  /** Deterministic post-job verification check (e.g. "pnpm test", "file_exists: ..."). */
  check?: string;
  /** The brain a routine run is pinned to (its own choice), with `model` as that brain's model when set.
   *  Still dispatched as 'opencode' so it goes through the router (profiles, grants, cards). Routine jobs only. */
  brain?: BrainId;
}

/** A job that stopped because the user rejected one of its approvals (status cancelled). */
export function jobDeclined(job: Pick<Job, 'status' | 'error'>): boolean {
  return job.status === 'cancelled' && job.error === DECLINED_TEXT;
}

/**
 * How a routine run's job ended, for the routine bridge: completed → its text; declined →
 * DECLINED_TEXT as an ordinary result (the user's choice, so a `ready` run, not a failed run
 * with an error toast); anything else → the error.
 */
export function routineJobOutcome(job: Pick<Job, 'status' | 'error'>, text: string): { ok: true; text: string } | { ok: false; error: string } {
  if (job.status === 'completed') return { ok: true, text };
  if (jobDeclined(job)) return { ok: true, text: DECLINED_TEXT };
  return { ok: false, error: job.error ?? job.status };
}

export class JobManager {
  private jobs = new Map<string, Job>();
  private jobsDir = path.join(os.homedir(), '.yuri', 'jobs');
  /** Abort controllers for SDK-run (non-process) jobs, keyed by job id. */
  private sdkAborts = new Map<string, AbortController>();
  /** Pending `onSettled` callbacks, keyed by job id. Taking one out is what makes it fire exactly once. */
  private settlers = new Map<string, (job: Job, text: string) => void>();
  /** Called when a dispatched job finishes (success/fail), with a short tail of its output. */
  public onComplete: ((job: Job, tail: string) => void) | null = null;
  /** Jobs whose spend has gone to `onSpend`: a job is booked once, whichever path ends it. */
  private spendReported = new Set<string>();
  /** Called once when any job that actually started (opencode, Claude Code, agy) settles, whatever
   *  the outcome, with what it cost. A job that never started (no opencode session yet; a CLI that
   *  failed to spawn) spent nothing and is not reported. */
  public onSpend: ((r: SpendRecord) => void) | null = null;
  /** Called when an Antigravity job ends (completed / failed / cancelled), so its per-job "Always" is dropped. */
  public onAgyJobEnd: ((jobId: string) => void) | null = null;
  /** Whether the user answered a raised approval card with a no for this agy job (read before onAgyJobEnd clears it). */
  public agyUserDenied: ((jobId: string) => boolean) | null = null;
  /** An agy job started with the approval hook installed but no connector endpoint to ask through. */
  public onAgyApprovalsUnavailable: ((jobId: string) => void) | null = null;
  private agyEnded(id: string): void {
    try { this.onAgyJobEnd?.(id); } catch (e) { console.error('[YURI:jobs] onAgyJobEnd failed:', e); }
  }
  /** Called on dispatch and on every status change — drives the job's tab in the UI. */
  public onUpdate: ((job: Job) => void) | null = null;
  /** Called with new readable progress: `append` adds lines, `replace` is the whole transcript so far. */
  public onOutput: ((id: string, text: string, mode: 'append' | 'replace') => void) | null = null;
  /** The live progress of each job, tail-capped, so a window that opens mid-job sees it. */
  private outputs = new Map<string, string>();
  private static readonly OUTPUT_CAP = 30_000;
  /** `git status` of each job's folder when it started — so its end can say which
   *  files the job changed. Kept off Job itself, which is broadcast to the UI. */
  private gitBaselines = new Map<string, Promise<string[] | null>>();
  /** The tier/model text a brain job's spend row carries (none on today's single opencode). */
  private routeLabels = new Map<string, string>();

  /** Snapshot the folder's git status as the job starts. Async and cheap; an
   *  agent takes seconds to make its first edit, so the race is not a real one. */
  private snapshotGit(id: string, cwd: string): void {
    this.gitBaselines.set(id, gitStatusEntries(cwd).catch(() => null));
  }

  /** Files the job changed, or null when its folder is not a git repository. */
  public async changedFiles(job: Job): Promise<string[] | null> {
    const before = await this.gitBaselines.get(job.id);
    if (!before || !job.cwd) return null;
    const after = await gitStatusEntries(job.cwd).catch(() => null);
    return after ? changedSince(before, after) : null;
  }

  /**
   * The last few things a job did — what "how's it going?" needs, without the
   * whole transcript. Lines that are only markers (▸ started) are skipped.
   */
  public recentSteps(id: string, n = 5): string[] {
    const out = this.outputs.get(id) ?? '';
    return out.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('▸')).slice(-n);
  }

  private changed(job: Job): void {
    try { this.onUpdate?.(job); } catch (e) { console.error('[YURI:jobs] onUpdate failed:', e); }
  }

  private emit(id: string, text: string, mode: 'append' | 'replace'): void {
    if (!text) return;
    const prev = mode === 'append' ? this.outputs.get(id) ?? '' : '';
    let next = mode === 'append' ? (prev ? `${prev}\n${text}` : text) : text;
    if (next.length > JobManager.OUTPUT_CAP) next = next.slice(-JobManager.OUTPUT_CAP);
    this.outputs.set(id, next);
    try { this.onOutput?.(id, text, mode); } catch (e) { console.error('[YURI:jobs] onOutput failed:', e); }
  }

  /** Every job this session, newest first, with its progress so far. */
  public list(): Array<Job & { output: string }> {
    return [...this.jobs.values()]
      .sort((a, b) => b.startTime - a.startTime)
      .map((j) => ({ ...j, output: this.outputs.get(j.id) ?? '' }));
  }

  constructor() {
    if (!fs.existsSync(this.jobsDir)) {
      fs.mkdirSync(this.jobsDir, { recursive: true });
    }
  }

  public dispatch(
    agent: 'opencode' | 'claude' | 'antigravity' | 'codex',
    task: string,
    cwd?: string,
    opts: DispatchOpts = {},
  ): Job {
    const id = `job_${crypto.randomUUID().split('-')[0]}`;
    const logFile = path.join(this.jobsDir, `${id}.log`);

    fs.writeFileSync(logFile, `[YURI ORCHESTRATOR] Dispatched ${agent} at ${new Date().toISOString()}\nTask: ${task}\n---\n`);
    const prompt = opts.prompt ?? composeAgentPrompt(task, opts.brief);
    if (opts.brief) fs.appendFileSync(logFile, `${opts.brief}\n---\n`);

    const defaultWorkspace = path.join(os.homedir(), '.yuri', 'workspace');
    if (!fs.existsSync(defaultWorkspace)) {
      fs.mkdirSync(defaultWorkspace, { recursive: true });
    }

    // opencode jobs run through the EMBEDDED SDK server (no `opencode` CLI needed
    // on PATH — the CLI isn't installed on many machines, and shelling out was the
    // source of `spawn opencode ENOENT`). Each job gets its own session.
    if (opts.resume) fs.appendFileSync(logFile, `Continuing ${opts.resume.fromJob} in session ${opts.resume.sessionId}\n`);
    this.snapshotGit(id, cwd || defaultWorkspace);
    if (opts.onSettled) this.settlers.set(id, opts.onSettled);
    if (agent === 'opencode' || opts.specialist) {
      return this.dispatchViaSdk(id, task, prompt, cwd || defaultWorkspace, logFile, opts);
    }

    // Command construction (CLI-based agents: claude, antigravity)
    let cmd = '';
    let args: string[] = [];
    const agentMcp = currentAgentMcp();
    /** agy streams text as deltas, so its events need a stateful formatter. */
    const agy = agent === 'antigravity' ? new AgyEventFormatter() : null;

    if (agent === 'claude') {
      cmd = 'claude';
      // stream-json (which --print requires --verbose for) emits each step as it
      // happens — text, tool calls, results — so the job's tab shows what it is
      // doing instead of nothing until it ends. Turned into readable lines below.
      args = ['--print', prompt, '--output-format', 'stream-json', '--verbose'];
      // Its own model, set in Yuri — NOT the user's Claude Code default, which
      // can be an alias that only resolves interactively (e.g. a gateway's
      // "coder"), and then every job dies with "unrecognized_model".
      if (opts.model) args.push('--model', opts.model);
      // Same Claude Code session as the job it continues — run from the same
      // directory, since Claude Code keeps sessions per project.
      if (opts.resume) args.push('--resume', opts.resume.sessionId);
      if (agentMcp) args.push(...claudeMcpArgs(agentMcp.claudeConfig));
    } else if (agent === 'antigravity') {
      // No MCP for agy: headless mode soft-denies MCP calls anyway (spike). It runs in the
      // job's own directory with its built-in tools; shell goes through the approval bridge
      // (env below) when the user installed that hook.
      cmd = 'agy';
      // Checked up front (PATH is re-resolved on every spawn): otherwise Yuri announces a
      // job that then dies with ENOENT a moment later.
      if (!findExecutable(cmd)) { this.settlers.delete(id); throw new Error("agy isn't installed (or not on PATH)."); }
      args = agyArgs(prompt, { model: opts.model, resume: opts.resume?.sessionId });
    } else if (agent === 'codex') {
      // Codex CLI job — uses codex exec with JSONL streaming
      cmd = 'codex';
      if (!findExecutable(cmd)) { this.settlers.delete(id); throw new Error("codex isn't installed (or not on PATH)."); }
      // Determine sandbox profile: readonly, routine-allow, or default (workspace-write)
      const profile: ProfileName = opts.profile ?? 'default';
      const hardMs = opts.timeoutMs ?? 600_000; // 10 min default
      // opts.model can be TierModel or string; normalize to TierModel
      const model: { model: string; effort?: ReasoningEffort } = typeof opts.model === 'string'
        ? { model: opts.model }
        : (opts.model ?? { model: 'gpt-4o', effort: 'medium' });
      const brief = opts.brief;
      const conversationId = opts.resume?.sessionId;
      const codexArgs = codexArgv({ prompt, model, profile, hardMs, conversationId, brief });

      // Create the Job object and store it FIRST (like CLI agents do)
      const job: Job = {
        id,
        agent: 'codex',
        task,
        brief,
        status: 'running',
        logFile,
        startTime: Date.now(),
        cwd: cwd || defaultWorkspace,
        model: model.model,
        sessionId: opts.resume?.sessionId,
        continuedFrom: opts.resume?.fromJob,
        delegated: opts.delegated,
      };
      this.jobs.set(id, job);
      this.changed(job);

      // Use runCodex for streaming JSONL with hold/release
      const runHandle = runCodex({
        argv: [cmd, ...codexArgs],
        cwd: cwd || defaultWorkspace,
        env: { ...process.env, PATH: expandedPath(), FORCE_COLOR: '0', ...codexEnv() },
        hardMs,
        signal: opts.abortSignal,
        onEvent: (evt) => {
          // Forward events to job output (like agy/Claude)
          if (evt.type === 'thread.started') {
            const j = this.jobs.get(id);
            if (j && j.sessionId !== evt.threadId) { j.sessionId = evt.threadId; this.changed(j); }
          }
          // Codex emits text deltas via item.completed with type 'message'
          if (evt.type === 'item.completed' && evt.item.type === 'message' && evt.item.content) {
            this.emit(id, evt.item.content, 'append');
          }
          // Log all events
          fs.appendFileSync(logFile, `${JSON.stringify(evt)}\n`);
        },
        onConversation: (convId) => {
          const j = this.jobs.get(id);
          if (j && j.sessionId !== convId) { j.sessionId = convId; this.changed(j); }
        },
      });
      // Store the run handle for cancellation
      const j = this.jobs.get(id);
      if (j) {
        (j as any).codexHandle = runHandle;
      }
      // Wait for completion
      runHandle.done.then((result) => {
        const job = this.jobs.get(id);
        if (job) {
          this.changed(job);
          const settler = this.settlers.get(id);
          if (settler) {
            this.settlers.delete(id);
            // Extract final text from result
            const finalText = result.result?.response ?? '';
            this.settle(job, finalText);
          }
          // Keep job in map like other agents (Claude, agy) so UI can show completed state
          // and cancel requests work correctly
        }
      });
      return job;
    } else {
      this.settlers.delete(id);
      throw new Error(`Unknown agent: ${agent}`);
    }

    if (agy && !agentMcp?.endpoint) {
      let hookOn = false;
      try { hookOn = agyHookInstalled(os.homedir()); } catch { /* not installed */ }
      if (hookOn) {
        try { this.onAgyApprovalsUnavailable?.(id); } catch (e) { console.error('[YURI:jobs] onAgyApprovalsUnavailable failed:', e); }
      }
    }

    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(cmd, args, {
        cwd: cwd || defaultWorkspace,
        // force raw text; a Claude Code job's id names it on its approval cards (X-Yuri-Job, consumers.ts)
        env: { ...process.env, PATH: expandedPath(), FORCE_COLOR: '0', ...(agy ? agyEnv(id, agentMcp?.endpoint) : {}), ...(agent === 'claude' ? claudeJobEnv(id) : {}) },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (e) {
      this.settlers.delete(id);
      throw e;
    }

    let stdoutTail = '';
    /** Claude Code's `result` text: the final answer a delegating caller waits for. */
    let claudeResult = '';
    const lines = new LineSplitter();
    const write = (text: string) => {
      fs.appendFileSync(logFile, `${text}\n`);
      this.emit(id, text, 'append');
    };
    const onLine = (line: string) => {
      let text: string | null = line;
      try {
        const evt = JSON.parse(line);
        if (agy) {
          for (const t of agy.push(evt)) write(t);
          const j = this.jobs.get(id);
          if (j && agy.sessionId && j.sessionId !== agy.sessionId) { j.sessionId = agy.sessionId; this.changed(j); }
          const u = fromAgyResult(evt);
          if (j && u) j.usage = u;
          return;
        }
        // Claude Code names its session in the first event; keep it so this
        // job can be continued later.
        if (evt?.type === 'system' && typeof evt.session_id === 'string') {
          const j = this.jobs.get(id);
          if (j && j.sessionId !== evt.session_id) { j.sessionId = evt.session_id; this.changed(j); }
        }
        if (evt?.type === 'result' && typeof evt.result === 'string') claudeResult = evt.result.trim();
        if (evt?.type === 'result') {
          const j = this.jobs.get(id);
          const u = fromClaudeResult(evt);
          if (j && u) j.usage = u;
        }
        text = formatClaudeEvent(evt);
      } catch {
        /* not JSON — keep the raw line (and remember it: agy may report sign-in etc. in plain text) */
        if (agy) stdoutTail = (stdoutTail + '\n' + line).slice(-2000);
      }
      if (!text) return;
      write(text);
    };
    child.stdout.on('data', (data) => {
      for (const line of lines.push(data.toString())) onLine(line);
    });

    let stderrAll = '';
    /** agy said "authentication required" — a failure even if it then exits 0. */
    let agySignIn = false;
    child.stderr.on('data', (data) => {
      const text = data.toString();
      stderrAll = (stderrAll + text).slice(-4000);
      fs.appendFileSync(logFile, text);
      this.emit(id, text.trimEnd(), 'append');
      if (agy) {
        // A tool agy auto-denied is said once and is not a failure; "not signed in" is.
        for (const tool of agyDeniedTools(text)) for (const t of agy.noteDenied(tool)) write(t);
        // Only the sign-in case here: a stray ENOENT line in stderr is not "not installed".
        const why = /authentication required/i.test(text) ? agyFailureMessage(text, null) : null;
        if (why) agySignIn = true;
        const jj = this.jobs.get(id);
        if (jj && why && !jj.error) { jj.error = why; this.changed(jj); }
      }
      // A quota failure arrives as a raw stack trace; name it, so the toast and her
      // spoken update say "out of quota" rather than "exited with code 1".
      const j = this.jobs.get(id);
      const quota = j && !j.error ? quotaError(agent, text) : null;
      if (j && quota) { j.error = quota; this.changed(j); }
    });

    // CRITICAL: without an 'error' listener, a failed spawn (e.g. the CLI missing
    // from PATH → ENOENT) becomes an unhandled 'error' event and CRASHES THE WHOLE
    // DAEMON. Catch it, fail the job, and let onComplete announce it to the user.
    // Set when the process never started (no pid): such a job spent nothing and is not booked.
    let spawnFailed = false;
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (child.pid === undefined) spawnFailed = true;
      const j = this.jobs.get(id);
      if (agy) this.agyEnded(id);
      if (!j || j.status !== 'running') return;
      j.status = 'failed';
      j.endTime = Date.now();
      j.error = `${err.code ? `${err.code}: ` : ''}${err.message}`;
      const hint = agy && err.code === 'ENOENT'
        ? "agy isn't installed (or not on PATH). Install it, then ask again."
        : err.code === 'ENOENT'
        ? `The '${cmd}' command was not found on the daemon's PATH. Install it (or check \`which ${cmd}\` in your terminal) and restart Yuri.`
        : err.message;
      try { fs.appendFileSync(logFile, `\n--- Failed to start: ${err.message} ---\n${hint}\n`); } catch { /* ok */ }
      this.emit(id, `✗ Failed to start: ${hint}`, 'append');
      this.changed(j);
      console.error(`[YURI:jobs] ${agent} job ${id} failed to start:`, err.message);
      try { this.onComplete?.(j, `Could not start the ${agent} agent: ${hint}`); } catch (e) { console.error('[YURI:jobs] onComplete failed:', e); }
      this.settle(j, '');
    });

    const job: Job = {
      id,
      agent,
      task,
      brief: opts.brief,
      pid: child.pid,
      status: 'running',
      logFile,
      startTime: Date.now(),
      cwd: cwd || defaultWorkspace,
      model: opts.model,
      sessionId: opts.resume?.sessionId,
      continuedFrom: opts.resume?.fromJob,
      delegated: opts.delegated,
    };

    this.jobs.set(id, job);
    this.changed(job);

    child.on('close', (code, signal) => {
      for (const line of lines.flush()) onLine(line);
      for (const t of agy?.flush() ?? []) write(t);
      let agyUserDenied = false;
      if (agy) {
        try { agyUserDenied = this.agyUserDenied?.(id) ?? false; } catch { /* unknown */ }
        this.agyEnded(id);
      }
      const finishedJob = this.jobs.get(id);
      // Every outcome spent tokens (a cancelled or failed run too), so book it before the status
      // check — unless the process never started.
      if (!spawnFailed) this.reportSpend(finishedJob);
      if (finishedJob && finishedJob.status === 'running') {
        // agy can exit 0 with a non-SUCCESS result, so its stream's verdict counts too.
        const failed = agy
          ? agyRunFailed({
            code, failure: agy.failure, sawResult: agy.sawResult,
            signInError: agySignIn || /authentication required/i.test(stdoutTail),
          })
          : code !== 0;
        // Ended after a denied shell command with nothing to show: say how to unblock it.
        const otherCause = !!agy && (agySignIn || !!finishedJob.error || !!agy.failure || !!agyCloseMessage({ stderr: stderrAll, stdoutTail, failure: agy.failure, code }));
        const blocked = !!agy && !otherCause && agyEndedBlocked({ denied: agy.deniedTools, sawResult: agy.sawResult, noOutput: agy.noOutput });
        finishedJob.status = failed || blocked ? 'failed' : 'completed';
        if (blocked) {
          let installed = false;
          try { installed = agyHookInstalled(os.homedir()); } catch { /* not installed */ }
          finishedJob.error = agyBlockedMessage(installed, agyUserDenied);
        } else if (agy && finishedJob.status === 'failed') {
          // The plain message wins over a raw one set earlier (e.g. a quota-less stderr echo).
          const plain = agyCloseMessage({ stderr: stderrAll, stdoutTail, failure: agy.failure, code });
          finishedJob.error = plain ?? finishedJob.error ?? agy.failure ?? undefined;
        }
        finishedJob.endTime = Date.now();
        finishedJob.exitCode = code;
        finishedJob.signal = signal;
        fs.appendFileSync(logFile, `\n--- Process exited with code ${code} ---`);
        if (code !== 0) this.emit(id, `✗ exited with code ${code}${signal ? ` (${signal})` : ''}`, 'append');
        if (finishedJob.status === 'failed' && agy && finishedJob.error) this.emit(id, `✗ ${finishedJob.error}`, 'append');
        this.changed(finishedJob);
        // Notify listeners (daemon → proactive spoken update + desktop notification) with a log tail.
        let tail = '';
        try { tail = fs.readFileSync(logFile, 'utf8').slice(-800); } catch { /* ok */ }
        try { this.onComplete?.(finishedJob, tail); } catch (e) { console.error('[YURI:jobs] onComplete failed:', e); }
        this.settle(finishedJob, finishedJob.status === 'completed' ? (agy ? agy.finalText : claudeResult) : '');
      }
    });

    child.unref(); // allow daemon to exit even if job runs

    return job;
  }

  /**
   * Her own job on the brain the router picks (opencode's server, or a Claude Code / agy run): no
   * child process or PID here, the brain owns it. `agent` becomes that brain once it is chosen.
   */
  private dispatchViaSdk(id: string, task: string, prompt: string, cwd: string, logFile: string, opts: DispatchOpts): Job {
    const { resume, brief } = opts;
    const job: Job = {
      id,
      agent: opts.specialist?.agent ?? 'opencode',
      task,
      brief,
      status: 'running',
      logFile,
      startTime: Date.now(),
      cwd,
      model: opts.specialist?.model,
      sessionId: resume?.sessionId,
      continuedFrom: resume?.fromJob,
      origin: opts.origin,
      viaBrain: true,
      ...(opts.specialist ? { specialistId: opts.specialist.id, specialistName: opts.specialist.name } : {}),
    };
    this.jobs.set(id, job);
    this.changed(job);

    const controller = new AbortController();
    this.sdkAborts.set(id, controller);

    if (resume?.sessionId) brain.reopenUsage(resume.sessionId);
    // True once runJob has a session (new or resumed): before that nothing ran, so nothing is booked.
    let started = false;
    let routed = false;
    brain
      .runJob(prompt, cwd, {
        // The task, not the prompt: the prompt starts with the project brief when there is one.
        title: task,
        signal: controller.signal,
        onProgress: (t) => this.emit(id, t, 'replace'),
        onSession: (sid) => {
          started = true;
          job.sessionId = sid; this.changed(job);
          try { opts.onSession?.(sid); } catch (e) { console.error('[YURI:jobs] onSession failed:', e); }
        },
        resumeSessionId: resume?.sessionId,
        ...(opts.opencodeAgent ? { agent: opts.opencodeAgent } : {}),
        ...(opts.profile || opts.specialist ? { profile: opts.profile ?? opts.specialist?.profile } : {}),
        ...(opts.workers?.length ? { workers: opts.workers } : {}),
        ...(opts.routineRunId ? { routineRunId: opts.routineRunId } : {}),
        ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
        ...(opts.depth ? { depth: opts.depth } : {}),
        ...(opts.effort ? { effort: opts.effort } : {}),
        ...(opts.check ? { check: opts.check } : {}),
        ...(opts.specialist ? { specialist: opts.specialist } : {}),
        ...(opts.brain ? { pinBrain: opts.brain, ...(opts.model ? { pinModel: opts.model } : {}) } : {}),
        onModel: (model) => { job.model = model; },
        // Called as the brain is chosen (before it starts), and again on a step-down to another model.
        onRoute: (r) => {
          if (r.label) this.routeLabels.set(id, r.label);
          else this.routeLabels.delete(id);
          if (job.agent !== r.agent || !routed) {
            routed = true;
            job.agent = r.agent;
            fs.appendFileSync(logFile, r.agent === 'opencode' ? "[via Yuri's opencode server]\n" : `[via ${brainLabel(r.agent)}]\n`);
            if (r.agent !== 'opencode') this.changed(job);
          }
        },
        jobId: id,
      })
      .then((text) => {
        const j = this.jobs.get(id);
        if (started) this.reportSpend(j);
        if (!j || j.status !== 'running') return; // cancelled meanwhile
        j.status = 'completed';
        j.endTime = Date.now();
        fs.appendFileSync(logFile, `${text}\n--- Completed at ${new Date().toISOString()} ---\n`);
        this.changed(j);
        if (j.origin !== 'routine') {
          try { this.onComplete?.(j, text.slice(-800)); } catch (e) { console.error('[YURI:jobs] onComplete failed:', e); }
        }
        this.settle(j, text);
      })
      .catch((err: any) => {
        const j = this.jobs.get(id);
        if (started) this.reportSpend(j);
        if (!j || j.status !== 'running') return;
        const aborted = err?.name === 'AbortError';
        // The user rejected one of its approvals (S3): their choice, so cancelled, not failed —
        // but still said, since they answered a card and may not connect it to this job.
        const declined = err?.name === 'JobDeclined';
        j.status = aborted || declined ? 'cancelled' : 'failed';
        const msg = aborted ? 'Cancelled (or timed out).' : (err?.message || String(err));
        j.endTime = Date.now();
        j.error = msg;
        fs.appendFileSync(logFile, `\n--- ${j.status}: ${msg} ---\n`);
        this.emit(id, declined ? `■ ${msg}` : `✗ ${j.status}: ${msg}`, 'append');
        this.changed(j);
        if (declined) console.log(`[YURI:jobs] ${j.agent} job ${id} declined`);
        else console.error(`[YURI:jobs] ${j.agent} job ${id} ${j.status}:`, msg);
        if (!aborted && j.origin !== 'routine') {
          const tail = declined ? msg : `The ${brainLabel(j.agent)} job failed: ${msg.slice(0, 400)}`;
          try { this.onComplete?.(j, tail); } catch (e) { console.error('[YURI:jobs] onComplete failed:', e); }
        }
        this.settle(j, declined ? msg : '');
      })
      .finally(() => {
        this.sdkAborts.delete(id);
        this.routeLabels.delete(id);
      });

    return job;
  }

  /**
   * Hands a job's spend to `onSpend`, once: her own job reads its brain's tally, a worker's CLI job
   * what its stream reported. A cancelled or failed one still cost what it ran.
   */
  private reportSpend(j: Job | undefined): void {
    if (!j || !this.onSpend || this.spendReported.has(j.id)) return;
    this.spendReported.add(j.id);
    const route = this.routeLabels.get(j.id);
    this.routeLabels.delete(j.id);
    try {
      this.onSpend({
        // Her own job on Claude Code / agy is marked so the spend panel can tell it from a worker's.
        source: j.origin === 'routine' ? 'routine' : j.delegated ? 'delegated' : j.viaBrain && j.agent !== 'opencode' ? 'brain-job' : 'job',
        agent: j.agent,
        refId: j.id,
        label: j.task.split('\n')[0] + (route ? ` · ${route}` : ''),
        model: j.model,
        specialistId: j.specialistId,
        usage: j.viaBrain || j.agent === 'opencode'
          ? (j.sessionId ? brain.takeUsage([j.sessionId]) : null)
          : j.usage ?? null,
      });
    } catch (e) { console.error('[YURI:jobs] onSpend failed:', e); }
  }

  /**
   * Dispatch a Claude Code / agy job on behalf of an opencode session and wait for it: the same
   * job voice dispatch makes (snapshot, logs, progress, announcement), plus its final text.
   * The wait is capped (the plugin's client gives up after 10 min 30 s); a job that outlives the
   * cap keeps running and the caller is told so rather than left hanging.
   */
  public dispatchAndWait(
    agent: Worker,
    task: string,
    opts: DispatchOpts & {
      parentSessionId: string; cwd?: string; waitMs?: number; signal?: AbortSignal;
      /** The job, once it exists (not called when the dispatch itself throws). */
      onDispatched?: (job: Job) => void;
    },
  ): Promise<{ ok: boolean; running?: boolean; text: string; jobId: string }> {
    const { parentSessionId, cwd, waitMs = DELEGATE_WAIT_MS, signal, onDispatched, ...dispatchOpts } = opts;
    return new Promise((resolve) => {
      let jobId = '';
      let timer: ReturnType<typeof setTimeout> | undefined;
      let done = false;
      const finish = (r: { ok: boolean; running?: boolean; text: string }) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ ...r, jobId });
      };
      // The opencode turn was cancelled: nobody is waiting for this any more, so stop the work too.
      const onAbort = () => {
        if (jobId) this.cancel(jobId);
        finish({ ok: false, text: `The ${agent} job${jobId ? ` (${jobId})` : ''} was cancelled with the turn that asked for it.` });
      };
      try {
        const job = this.dispatch(agent, task, cwd, {
          ...dispatchOpts,
          delegated: true,
          onSettled: (j, text) => {
            try { dispatchOpts.onSettled?.(j, text); } catch (e) { console.error('[YURI:jobs] onSettled failed:', e); }
            if (j.status === 'completed') finish({ ok: true, text: text || '(it finished without a written answer)' });
            else finish({ ok: false, text: jobDeclined(j) ? DECLINED_TEXT : `The ${agent} job ${j.status}${j.error ? `: ${j.error}` : ''}` });
          },
        });
        jobId = job.id;
        try { fs.appendFileSync(job.logFile, `delegated from opencode session ${parentSessionId}\n`); } catch { /* the log is a courtesy */ }
        try { onDispatched?.(job); } catch (e) { console.error('[YURI:jobs] onDispatched failed:', e); }
        if (signal?.aborted) return onAbort();
        signal?.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => finish({ ok: true, running: true, text: `The ${agent} job ${jobId} is still running after ${formatWait(waitMs)}.` }), waitMs);
      } catch (err) {
        finish({ ok: false, text: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  /** Fire the job's `onSettled` once; later calls are no-ops. */
  private settle(job: Job, text: string): void {
    const cb = this.settlers.get(job.id);
    if (!cb) return;
    this.settlers.delete(job.id);
    try { cb(job, text); } catch (e) { console.error('[YURI:jobs] onSettled failed:', e); }
  }

  public getStatus(id: string): { job?: Job; logs: string } {
    const job = this.jobs.get(id);
    if (!job) return { logs: 'Job not found in current session' };
    
    let logs = '';
    try {
      if (fs.existsSync(job.logFile)) {
        // Read last 2000 chars of log to avoid massive payloads
        const content = fs.readFileSync(job.logFile, 'utf8');
        logs = content.slice(-2000);
      }
    } catch (e: any) {
      logs = `Failed to read logs: ${e.message}`;
    }

    return { job, logs };
  }

  public cancel(id: string): boolean {
    const job = this.jobs.get(id);
    // SDK-run jobs have no PID — abort the in-flight SDK request instead.
    const sdkAbort = this.sdkAborts.get(id);
    if (job && job.status === 'running' && sdkAbort) {
      job.status = 'cancelled';
      job.endTime = Date.now();
      sdkAbort.abort();
      this.sdkAborts.delete(id);
      try { fs.appendFileSync(job.logFile, '\n--- Cancelled by Yuri ---'); } catch { /* ok */ }
      this.emit(id, '■ cancelled', 'append');
      this.changed(job);
      this.settle(job, '');
      return true;
    }
    // Codex jobs use runCodex handle with interrupt()
    const codexHandle = (job as any)?.codexHandle as CodexRunHandle | undefined;
    if (job && job.status === 'running' && job.agent === 'codex' && codexHandle) {
      try {
        codexHandle.interrupt();
        job.status = 'cancelled';
        job.endTime = Date.now();
        try { fs.appendFileSync(job.logFile, '\n--- Cancelled by Yuri ---'); } catch { /* ok */ }
        this.emit(id, '■ cancelled', 'append');
        this.changed(job);
        this.settle(job, '');
        return true;
      } catch (e) {
        console.error('[YURI:jobs] codex cancel failed:', e);
      }
    }
    if (job && job.status === 'running' && job.pid) {
      try {
        process.kill(-job.pid); // kill process group
        job.status = 'cancelled';
        job.endTime = Date.now();
        fs.appendFileSync(job.logFile, `\n--- Cancelled by Yuri ---`);
        if (job.agent === 'antigravity') this.agyEnded(id);
        this.emit(id, '■ cancelled', 'append');
        this.changed(job);
        this.settle(job, '');
        return true;
      } catch (e) {
        try {
          process.kill(job.pid);
          job.status = 'cancelled';
          job.endTime = Date.now();
          if (job.agent === 'antigravity') this.agyEnded(id);
          this.emit(id, '■ cancelled', 'append');
          this.changed(job);
          this.settle(job, '');
          return true;
        } catch (err) {}
      }
    }
    return false;
  }
}

export const jobManager = new JobManager();
