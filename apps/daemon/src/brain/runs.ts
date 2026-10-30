// apps/daemon/src/brain/runs.ts
//
// The registry of CLI-brain runs (Claude Code, agy): one entry per think, job, routine run, study
// or roll-up, keyed by a random per-run bearer. The bearer is the run's ONLY identity on the
// loopback endpoint (consumer `Yuri (<agent>)`): no header or argument names a run. Tokens live in
// memory only, stored by their SHA-256 and compared with timingSafeEqual (as routine grants are),
// never written to disk or logged, and revoked by end(). The file keeps the runs themselves (0600,
// last 500) so a session's folder and title survive a restart, and so a restart can mark the runs
// it cut short `interrupted`.

import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { BrainId } from './brain-choice';
import type { Worker } from './workers';

export type BrainRunKind = 'think' | 'job' | 'routine' | 'bootstrap' | 'summary';

export interface BrainRun {
  /** Short and safe in a URL or env value (the agy lane's `YURI_AGY_JOB=brain_<id>`). */
  id: string;
  agent: BrainId;
  /** The agent's own session id, once it reports one (bindSession). */
  sessionId: string | null;
  kind: BrainRunKind;
  cwd: string;
  title: string;
  jobId?: string;
  routineRunId?: string;
  specialistId?: string;
  /** False when this specialist run could not be given the verified Claude sandbox. */
  shellJudgeable?: boolean;
  /** The workers the user named for this task: the only ones `yuri_delegate` may use. */
  workers: Worker[];
  /** The run's bearer. '' for a run read back from disk: tokens never survive a restart. */
  token: string;
  state: 'running' | 'done' | 'interrupted';
  startedAt: number;
}

const KEEP = 500;

const digest = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

/** A persisted run: everything but the token. */
type Saved = Omit<BrainRun, 'token'>;

function readSaved(file: string): BrainRun[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { runs?: unknown };
    if (!Array.isArray(parsed.runs)) return [];
    return parsed.runs
      .filter((r): r is Saved => typeof r === 'object' && r !== null && typeof (r as Saved).id === 'string')
      .map((r) => ({ ...r, workers: Array.isArray(r.workers) ? r.workers : [], token: '' }));
  } catch {
    return []; // missing or corrupt: start empty
  }
}

export class BrainRuns {
  /** Oldest first; this process's runs and the ones read back from disk. */
  private runs: BrainRun[];
  /** Live runs only, keyed by the hex SHA-256 of their token. */
  private readonly live = new Map<string, { hash: Buffer; run: BrainRun }>();

  constructor(private readonly file: string, private readonly now: () => number = Date.now) {
    this.runs = readSaved(file);
  }

  start(r: Omit<BrainRun, 'id' | 'token' | 'state' | 'startedAt'>): BrainRun {
    // Her opencode server has its own bearer (the endpoint's brainToken); it is never a run here.
    if (r.agent === 'opencode') throw new Error('opencode runs are not CLI-brain runs');
    let id = randomBytes(8).toString('hex');
    while (this.runs.some((x) => x.id === id)) id = randomBytes(8).toString('hex');
    const token = randomBytes(32).toString('hex');
    const run: BrainRun = { ...r, workers: [...r.workers], id, token, state: 'running', startedAt: this.now() };
    const hash = digest(token);
    this.live.set(hash.toString('hex'), { hash, run });
    this.runs.push(run);
    this.save();
    return run;
  }

  /** The live run behind a bearer, or undefined when unknown or ended. */
  byToken(token: string): BrainRun | undefined {
    if (typeof token !== 'string' || !token) return undefined;
    const hash = digest(token);
    const entry = this.live.get(hash.toString('hex'));
    if (!entry || !timingSafeEqual(entry.hash, hash)) return undefined;
    return entry.run;
  }

  byId(id: string): BrainRun | undefined {
    return this.runs.find((r) => r.id === id);
  }

  /** The newest run of an agent session (live or past). */
  bySession(id: string): BrainRun | undefined {
    if (!id) return undefined;
    for (let i = this.runs.length - 1; i >= 0; i--) if (this.runs[i]!.sessionId === id) return this.runs[i];
    return undefined;
  }

  /**
   * For agents that report their session id after the run has started. Live runs only. Refused
   * (false) when another live run already holds that session: a session names one run, or its
   * grant and cards could be read as the other's.
   */
  bindSession(token: string, sessionId: string): boolean {
    const run = this.byToken(token);
    if (!run || !sessionId) return false;
    for (const { run: other } of this.live.values()) {
      if (other !== run && other.sessionId === sessionId) {
        console.warn(`[YURI:brain] run ${run.id} reported a session already bound to run ${other.id}; not bound`);
        return false;
      }
    }
    run.sessionId = sessionId;
    this.save();
    return true;
  }

  /** Ends a run and revokes its bearer: the endpoint answers 401 to it from now on. */
  end(token: string, state: 'done' | 'interrupted'): void {
    const run = this.byToken(token);
    if (!run) return;
    this.live.delete(digest(token).toString('hex'));
    run.state = state;
    this.save();
  }

  /** On daemon start: runs an earlier process left `running` are marked `interrupted` (their tokens died with it). */
  sweepInterrupted(): BrainRun[] {
    const liveRuns = new Set([...this.live.values()].map((e) => e.run));
    const swept = this.runs.filter((r) => r.state === 'running' && !liveRuns.has(r));
    for (const r of swept) r.state = 'interrupted';
    if (swept.length) this.save();
    return swept;
  }

  private save(): void {
    if (this.runs.length > KEEP) {
      // Oldest finished runs go first; a live run is never dropped (its session lookups still matter).
      const liveRuns = new Set([...this.live.values()].map((e) => e.run));
      let excess = this.runs.length - KEEP;
      this.runs = this.runs.filter((r) => {
        if (excess > 0 && !liveRuns.has(r)) { excess--; return false; }
        return true;
      });
    }
    const runs: Saved[] = this.runs.map(({ token: _token, ...rest }) => rest);
    try {
      const dir = path.dirname(this.file);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ runs }), { mode: 0o600 });
      fs.chmodSync(tmp, 0o600); // the mode is masked by umask and ignored on overwrite
      fs.renameSync(tmp, this.file);
    } catch (err) {
      // The registry is a record, not a gate: a run still works without it. Never logs a token.
      console.warn('[YURI:brain] could not save the run registry:', (err as Error).message);
    }
  }
}
