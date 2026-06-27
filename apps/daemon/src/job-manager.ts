import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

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
    
    // Command construction
    let cmd = '';
    let args: string[] = [];
    
    if (agent === 'opencode') {
      cmd = 'opencode'; 
      args = ['run', task]; 
    } else if (agent === 'claude') {
      cmd = 'claude';
      args = ['--print', task];
    } else {
      throw new Error(`Unknown agent: ${agent}`);
    }

    fs.writeFileSync(logFile, `[YURI ORCHESTRATOR] Dispatched ${agent} at ${new Date().toISOString()}\nTask: ${task}\n---\n`);

    const defaultWorkspace = path.join(os.homedir(), '.yuri', 'workspace');
    if (!fs.existsSync(defaultWorkspace)) {
      fs.mkdirSync(defaultWorkspace, { recursive: true });
    }

    const child = spawn(cmd, args, {
      cwd: cwd || defaultWorkspace,
      env: { ...process.env, FORCE_COLOR: '0' }, // force raw text
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    child.stdout.on('data', (data) => {
      fs.appendFileSync(logFile, data.toString());
    });

    child.stderr.on('data', (data) => {
      fs.appendFileSync(logFile, data.toString());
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
