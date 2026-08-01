import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { opencodeBrain } from './brain/opencode-brain';

/**
 * PATH for spawned agent CLIs. When the daemon is launched from an IDE/GUI (not a
 * login shell) it inherits a minimal PATH that misses the usual CLI install dirs —
 * that's how `spawn opencode ENOENT` happens even though `opencode` works in your
 * terminal. Append the well-known install locations.
 */
function expandedPath(): string {
  const home = os.homedir();
  const extras = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.opencode', 'bin'),
    path.join(home, '.npm-global', 'bin'),
  ];
  const parts = (process.env.PATH || '').split(':').filter(Boolean);
  for (const e of extras) if (!parts.includes(e)) parts.push(e);
  return parts.join(':');
}

export interface Job {
  id: string;
  agent: string;
  task: string;
  pid?: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  logFile: string;
  startTime: number;
}

export class JobManager {
  private jobs = new Map<string, Job>();
  private jobsDir = path.join(os.homedir(), '.yuri', 'jobs');
  /** Abort controllers for SDK-run (non-process) jobs, keyed by job id. */
  private sdkAborts = new Map<string, AbortController>();
  /** Called when a dispatched job finishes (success/fail), with a short tail of its output. */
  public onComplete: ((job: Job, tail: string) => void) | null = null;

  constructor() {
    if (!fs.existsSync(this.jobsDir)) {
      fs.mkdirSync(this.jobsDir, { recursive: true });
    }
  }

  public dispatch(agent: 'opencode' | 'claude', task: string, cwd?: string): Job {
    const id = `job_${crypto.randomUUID().split('-')[0]}`;
    const logFile = path.join(this.jobsDir, `${id}.log`);

    fs.writeFileSync(logFile, `[YURI ORCHESTRATOR] Dispatched ${agent} at ${new Date().toISOString()}\nTask: ${task}\n---\n`);

    const defaultWorkspace = path.join(os.homedir(), '.yuri', 'workspace');
    if (!fs.existsSync(defaultWorkspace)) {
      fs.mkdirSync(defaultWorkspace, { recursive: true });
    }

    // opencode jobs run through the EMBEDDED SDK server (no `opencode` CLI needed
    // on PATH — the CLI isn't installed on many machines, and shelling out was the
    // source of `spawn opencode ENOENT`). Each job gets its own session.
    if (agent === 'opencode') {
      return this.dispatchViaSdk(id, task, cwd || defaultWorkspace, logFile);
    }

    // Command construction (CLI-based agents, e.g. claude)
    let cmd = '';
    let args: string[] = [];

    if (agent === 'claude') {
      cmd = 'claude';
      args = ['--print', task];
    } else {
      throw new Error(`Unknown agent: ${agent}`);
    }

    const child = spawn(cmd, args, {
      cwd: cwd || defaultWorkspace,
      env: { ...process.env, PATH: expandedPath(), FORCE_COLOR: '0' }, // force raw text
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    child.stdout.on('data', (data) => {
      fs.appendFileSync(logFile, data.toString());
    });

    child.stderr.on('data', (data) => {
      fs.appendFileSync(logFile, data.toString());
    });

    // CRITICAL: without an 'error' listener, a failed spawn (e.g. the CLI missing
    // from PATH → ENOENT) becomes an unhandled 'error' event and CRASHES THE WHOLE
    // DAEMON. Catch it, fail the job, and let onComplete announce it to the user.
    child.on('error', (err: NodeJS.ErrnoException) => {
      const j = this.jobs.get(id);
      if (!j || j.status !== 'running') return;
      j.status = 'failed';
      const hint = err.code === 'ENOENT'
        ? `The '${cmd}' command was not found on the daemon's PATH. Install it (or check \`which ${cmd}\` in your terminal) and restart Yuri.`
        : err.message;
      try { fs.appendFileSync(logFile, `\n--- Failed to start: ${err.message} ---\n${hint}\n`); } catch { /* ok */ }
      console.error(`[YURI:jobs] ${agent} job ${id} failed to start:`, err.message);
      try { this.onComplete?.(j, `Could not start the ${agent} agent: ${hint}`); } catch (e) { console.error('[YURI:jobs] onComplete failed:', e); }
    });

    const job: Job = {
      id,
      agent,
      task,
      pid: child.pid,
      status: 'running',
      logFile,
      startTime: Date.now()
    };

    this.jobs.set(id, job);

    child.on('close', (code) => {
      const finishedJob = this.jobs.get(id);
      if (finishedJob && finishedJob.status === 'running') {
        finishedJob.status = code === 0 ? 'completed' : 'failed';
        fs.appendFileSync(logFile, `\n--- Process exited with code ${code} ---`);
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
  private dispatchViaSdk(id: string, task: string, cwd: string, logFile: string): Job {
    const job: Job = {
      id,
      agent: 'opencode',
      task,
      status: 'running',
      logFile,
      startTime: Date.now(),
    };
    this.jobs.set(id, job);
    fs.appendFileSync(logFile, '[via embedded opencode SDK server — no CLI]\n');

    const controller = new AbortController();
    this.sdkAborts.set(id, controller);

    opencodeBrain
      .runJob(task, cwd, { signal: controller.signal })
      .then((text) => {
        const j = this.jobs.get(id);
        if (!j || j.status !== 'running') return; // cancelled meanwhile
        j.status = 'completed';
        fs.appendFileSync(logFile, `${text}\n--- Completed at ${new Date().toISOString()} ---\n`);
        try { this.onComplete?.(j, text.slice(-800)); } catch (e) { console.error('[YURI:jobs] onComplete failed:', e); }
      })
      .catch((err: any) => {
        const j = this.jobs.get(id);
        if (!j || j.status !== 'running') return;
        const aborted = err?.name === 'AbortError';
        j.status = aborted ? 'cancelled' : 'failed';
        const msg = aborted ? 'Cancelled (or timed out).' : (err?.message || String(err));
        fs.appendFileSync(logFile, `\n--- ${j.status}: ${msg} ---\n`);
        console.error(`[YURI:jobs] opencode SDK job ${id} ${j.status}:`, msg);
        if (!aborted) {
          try { this.onComplete?.(j, `The opencode job failed: ${msg.slice(0, 400)}`); } catch (e) { console.error('[YURI:jobs] onComplete failed:', e); }
        }
      })
      .finally(() => {
        this.sdkAborts.delete(id);
      });

    return job;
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
      sdkAbort.abort();
      this.sdkAborts.delete(id);
      try { fs.appendFileSync(job.logFile, '\n--- Cancelled by Yuri ---'); } catch { /* ok */ }
      return true;
    }
    if (job && job.status === 'running' && job.pid) {
      try {
        process.kill(-job.pid); // kill process group
        job.status = 'cancelled';
        fs.appendFileSync(job.logFile, `\n--- Cancelled by Yuri ---`);
        return true;
      } catch (e) {
        try {
          process.kill(job.pid);
          job.status = 'cancelled';
          return true;
        } catch (err) {}
      }
    }
    return false;
  }
}

export const jobManager = new JobManager();
