import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { opencodeBrain } from './brain/opencode-brain';
import { expandedPath, findExecutable } from './system-path';
import { AgyEventFormatter, agyArgs, agyBlockedMessage, agyEndedBlocked, agyEnv, agyCloseMessage, agyDeniedTools, agyFailureMessage, agyRunFailed, formatClaudeEvent, LineSplitter, quotaError } from './job-progress';
import { composeAgentPrompt } from './projects/agent-brief';
import { claudeMcpArgs, currentAgentMcp } from './connectors/consumers';
import { isInstalled as agyHookInstalled } from './agy/approval-hook';
import { changedSince, gitStatusEntries } from './tools/git-tools';

export interface Job {
  id: string;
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
}

export interface DispatchOpts {
  model?: string;
  resume?: { sessionId: string; fromJob: string };
  brief?: string;
  /** What the agent receives instead of composeAgentPrompt(task, brief); `task` stays the display label. */
  prompt?: string;
  /** opencode agent to run as (e.g. 'plan', its read-only one). opencode jobs only. */
  opencodeAgent?: string;
  /** Hard cap on the run, passed to opencode's runJob. opencode jobs only. */
  timeoutMs?: number;
  origin?: 'routine';
  /** Called once when the job ends (completed / failed / cancelled), with its FULL text — '' unless completed. */
  onSettled?: (job: Job, text: string) => void;
  /** The opencode session the run lands in, as soon as it exists. opencode jobs only. */
  onSession?: (sessionId: string) => void;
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
    agent: 'opencode' | 'claude' | 'antigravity',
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
    if (agent === 'opencode') {
      if (opts.onSettled) this.settlers.set(id, opts.onSettled);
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
      if (!findExecutable(cmd)) throw new Error("agy isn't installed (or not on PATH).");
      args = agyArgs(prompt, { model: opts.model, resume: opts.resume?.sessionId });
    } else {
      throw new Error(`Unknown agent: ${agent}`);
    }

    if (agy && !agentMcp?.endpoint) {
      let hookOn = false;
      try { hookOn = agyHookInstalled(os.homedir()); } catch { /* not installed */ }
      if (hookOn) {
        try { this.onAgyApprovalsUnavailable?.(id); } catch (e) { console.error('[YURI:jobs] onAgyApprovalsUnavailable failed:', e); }
      }
    }

    const child = spawn(cmd, args, {
      cwd: cwd || defaultWorkspace,
      env: { ...process.env, PATH: expandedPath(), FORCE_COLOR: '0', ...(agy ? agyEnv(id, agentMcp?.endpoint) : {}) }, // force raw text
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    let stdoutTail = '';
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
          return;
        }
        // Claude Code names its session in the first event; keep it so this
        // job can be continued later.
        if (evt?.type === 'system' && typeof evt.session_id === 'string') {
          const j = this.jobs.get(id);
          if (j && j.sessionId !== evt.session_id) { j.sessionId = evt.session_id; this.changed(j); }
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
    child.on('error', (err: NodeJS.ErrnoException) => {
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
      }
    });

    child.unref(); // allow daemon to exit even if job runs

    return job;
  }

  /** Run an opencode job through the embedded SDK server (no child process, no PID). */
  private dispatchViaSdk(id: string, task: string, prompt: string, cwd: string, logFile: string, opts: DispatchOpts): Job {
    const { resume, brief } = opts;
    const job: Job = {
      id,
      agent: 'opencode',
      task,
      brief,
      status: 'running',
      logFile,
      startTime: Date.now(),
      cwd,
      sessionId: resume?.sessionId,
      continuedFrom: resume?.fromJob,
      origin: opts.origin,
    };
    this.jobs.set(id, job);
    this.changed(job);
    fs.appendFileSync(logFile, '[via embedded opencode SDK server — no CLI]\n');

    const controller = new AbortController();
    this.sdkAborts.set(id, controller);

    opencodeBrain
      .runJob(prompt, cwd, {
        signal: controller.signal,
        onProgress: (t) => this.emit(id, t, 'replace'),
        onSession: (sid) => {
          job.sessionId = sid; this.changed(job);
          try { opts.onSession?.(sid); } catch (e) { console.error('[YURI:jobs] onSession failed:', e); }
        },
        resumeSessionId: resume?.sessionId,
        ...(opts.opencodeAgent ? { agent: opts.opencodeAgent } : {}),
        ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      })
      .then((text) => {
        const j = this.jobs.get(id);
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
        if (!j || j.status !== 'running') return;
        const aborted = err?.name === 'AbortError';
        j.status = aborted ? 'cancelled' : 'failed';
        const msg = aborted ? 'Cancelled (or timed out).' : (err?.message || String(err));
        j.endTime = Date.now();
        j.error = msg;
        fs.appendFileSync(logFile, `\n--- ${j.status}: ${msg} ---\n`);
        this.emit(id, `✗ ${j.status}: ${msg}`, 'append');
        this.changed(j);
        console.error(`[YURI:jobs] opencode SDK job ${id} ${j.status}:`, msg);
        if (!aborted && j.origin !== 'routine') {
          try { this.onComplete?.(j, `The opencode job failed: ${msg.slice(0, 400)}`); } catch (e) { console.error('[YURI:jobs] onComplete failed:', e); }
        }
        this.settle(j, '');
      })
      .finally(() => {
        this.sdkAborts.delete(id);
      });

    return job;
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
    if (job && job.status === 'running' && job.pid) {
      try {
        process.kill(-job.pid); // kill process group
        job.status = 'cancelled';
        job.endTime = Date.now();
        fs.appendFileSync(job.logFile, `\n--- Cancelled by Yuri ---`);
        if (job.agent === 'antigravity') this.agyEnded(id);
        this.emit(id, '■ cancelled', 'append');
        this.changed(job);
        return true;
      } catch (e) {
        try {
          process.kill(job.pid);
          job.status = 'cancelled';
          job.endTime = Date.now();
          if (job.agent === 'antigravity') this.agyEnded(id);
          this.emit(id, '■ cancelled', 'append');
          this.changed(job);
          return true;
        } catch (err) {}
      }
    }
    return false;
  }
}

export const jobManager = new JobManager();
