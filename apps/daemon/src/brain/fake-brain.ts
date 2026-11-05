// apps/daemon/src/brain/fake-brain.ts
//
// The e2e suite's brain (spec docs/superpowers/specs/2026-10-31-e2e-suite-design.md). In test mode
// (e2e-mode.ts) it is registered under the id `opencode` in place of the real one, so every think, job,
// routine and specialist run reaches it with no change to callers. It calls no model: it replays a script
// from the JSON file named by YURI_E2E_SCRIPTS, re-read on every run so a test can change it between runs.
//
// A script is picked by the first entry whose `match` appears in the task (case-insensitive); with none,
// the run answers "OK (no script)". Steps run in order:
//   { stage, detail?, log? }            live progress (StageEvent)
//   { delay: ms }                       wait (abortable)
//   { usage: { costUsd?, tokensIn?, tokensOut? } }   booked to the run's session
//   { permission: { kind, target, action? } }        raise a card and wait for its reply; reject ends the run
//   { hang: true }                      wait until cancelled or the run's time limit
//   { fail: "message" }                 the run fails with this message
//   { answer: "text" }                  the run's result

import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DECLINED_TEXT } from '../job-progress';
import type { Usage } from '../spend/usage';
import type { Brain, BrainCapabilities, BrainModelOption, BrainStatus, RunJobOptions, StageEvent, ThinkRequest } from './brain';
import type { PermissionReply, PermissionRequest } from './permissions';
import type { TierModel } from './brain-choice';

export interface FakeStep {
  stage?: StageEvent['stage']; detail?: string; log?: string;
  delay?: number;
  usage?: { costUsd?: number; tokensIn?: number; tokensOut?: number };
  permission?: { kind: string; target: string; action?: string };
  hang?: true;
  fail?: string;
  answer?: string;
}
export interface FakeScript { match: string; steps: FakeStep[] }

export function pickScript(scripts: FakeScript[], task: string): FakeScript | null {
  const t = task.toLowerCase();
  return scripts.find((s) => s.match && t.includes(s.match.toLowerCase())) ?? null;
}

// Read lazily (not at module load) so the shipped bundle, which never constructs a FakeBrain, keeps nothing of it.
function readScripts(file = process.env.YURI_E2E_SCRIPTS): FakeScript[] {
  if (!file) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const CAPABILITIES: BrainCapabilities = {
  toolFreeRuns: true, approvals: 'cards', yuriTools: false, chooseSessionId: true, reportsCost: true,
  persistsAlways: false, enforcedReadonly: true, auditedEdits: true,
};

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(abortError()); }, { once: true });
  });
}

function abortError(): Error {
  const e = new Error('cancelled');
  e.name = 'AbortError';
  return e;
}

export class FakeBrain implements Brain {
  readonly id = 'opencode' as const;
  readonly capabilities = CAPABILITIES;
  readonly status: BrainStatus = { agent: 'opencode', state: 'ready', binary: null, version: 'e2e-fake' };
  onSpend: Brain['onSpend'] = null;
  onPermission: Brain['onPermission'] = null;
  onPermissionResolved: Brain['onPermissionResolved'] = null;
  onForm: Brain['onForm'] = null;
  onFormResolved: Brain['onFormResolved'] = null;

  private readonly sessions = new Set<string>();
  private readonly usage = new Map<string, Usage>();
  private readonly pending = new Map<string, { req: PermissionRequest; resolve: (r: PermissionReply) => void }>();

  constructor(private readonly scripts: () => FakeScript[] = () => readScripts()) {}

  setOnStatusChange(): void {}
  async warm(): Promise<void> {}
  async shutdown(): Promise<void> {
    for (const { resolve } of this.pending.values()) resolve('reject');
    this.pending.clear();
  }

  async attemptThink(req: ThinkRequest): Promise<{ text: string; sessions: string[] }> {
    const sid = this.newSession();
    const text = await this.play(req.task, sid, req.cwd ?? '', req.timeoutMs, req.onStage, req.signal);
    return { text, sessions: [sid] };
  }

  async summarise(text: string, maxChars: number): Promise<string> {
    return (pickScript(this.scripts(), text)?.steps.find((s) => s.answer)?.answer ?? 'Summary (fake).').slice(0, maxChars);
  }

  async judge(prompt: string): Promise<{ text: string; usage?: Usage }> {
    // A script whose match appears in the judge prompt answers it; else a cautious deny, like a real judge that
    // is unsure would hand the call back.
    const answer = pickScript(this.scripts(), prompt)?.steps.find((s) => s.answer)?.answer;
    return { text: answer ?? '{"decision":"deny","reason":"no e2e script for this request"}' };
  }

  async runJob(task: string, cwd: string, opts: RunJobOptions & { model: TierModel }): Promise<string> {
    const sid = opts.resumeSessionId ?? this.newSession();
    opts.onSession?.(sid);
    return this.play(task, sid, cwd, opts.timeoutMs ?? 15 * 60_000, opts.onStage, opts.signal);
  }

  takeUsage(ids: string[]): Usage | null {
    const rows = ids.map((id) => this.usage.get(id)).filter((u): u is Usage => !!u);
    for (const id of ids) this.usage.delete(id);
    if (!rows.length) return null;
    return rows.reduce((a, b) => ({
      costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0), tokensIn: a.tokensIn + b.tokensIn,
      tokensOut: a.tokensOut + b.tokensOut, tokensCache: a.tokensCache + b.tokensCache,
    }));
  }
  reopenUsage(): void {}

  listPermissions(): PermissionRequest[] { return [...this.pending.values()].map((p) => p.req); }
  async replyPermission(id: string, reply: PermissionReply): Promise<{ ok: boolean; error?: string }> {
    const p = this.pending.get(id);
    if (!p) return { ok: false, error: 'unknown permission' };
    this.pending.delete(id);
    p.resolve(reply);
    this.onPermissionResolved?.(id, reply);
    return { ok: true };
  }
  ownsPermission(id: string): boolean { return id.startsWith('fperm_'); }
  ownsForm(): boolean { return false; }
  ownsSession(id: string): boolean { return this.sessions.has(id); }
  listForms() { return []; }
  async replyForm(): Promise<boolean> { return false; }
  async sessionInfo(): Promise<{ directory?: string; title?: string } | null> { return null; }
  async sessionKind(): Promise<string | undefined> { return undefined; }
  async sessionWorkers() { return []; }
  async digestSession() { return null; }
  async openInTerminalCommand() { return null; }
  async listModels(): Promise<BrainModelOption[]> {
    return [{ model: 'e2e/scripted', label: 'Scripted (e2e)', efforts: ['low', 'high'] }];
  }

  private newSession(): string {
    const sid = `fses_${randomUUID()}`;
    this.sessions.add(sid);
    return sid;
  }

  private async play(
    task: string, sid: string, cwd: string, timeoutMs: number,
    onStage?: (s: StageEvent) => void, signal?: AbortSignal,
  ): Promise<string> {
    const script = pickScript(this.scripts(), task);
    if (!script) return 'OK (no script)';
    const t0 = Date.now();
    onStage?.({ stage: 'starting' });
    for (const step of script.steps) {
      if (signal?.aborted) throw abortError();
      if (step.stage) onStage?.({ stage: step.stage, detail: step.detail, logLine: step.log });
      if (step.delay) await wait(step.delay, signal);
      if (step.usage) {
        const prev = this.usage.get(sid) ?? { costUsd: 0, tokensIn: 0, tokensOut: 0, tokensCache: 0 };
        this.usage.set(sid, {
          costUsd: (prev.costUsd ?? 0) + (step.usage.costUsd ?? 0), tokensIn: prev.tokensIn + (step.usage.tokensIn ?? 0),
          tokensOut: prev.tokensOut + (step.usage.tokensOut ?? 0), tokensCache: prev.tokensCache,
        });
      }
      if (step.permission) {
        onStage?.({ stage: 'waiting_approval', detail: step.permission.target });
        const reply = await this.ask(sid, cwd, step.permission, signal);
        if (reply === 'reject') return DECLINED_TEXT;
      }
      if (step.hang) {
        const left = Math.max(0, timeoutMs - (Date.now() - t0));
        await wait(left, signal);
        throw new Error(`timed out after ${Math.round(timeoutMs / 60_000)} min`);
      }
      if (step.fail) throw new Error(step.fail);
      if (step.answer !== undefined) {
        onStage?.({ stage: 'done' });
        return step.answer;
      }
    }
    return 'OK (script ended without an answer)';
  }

  private ask(sid: string, cwd: string, p: { kind: string; target: string; action?: string }, signal?: AbortSignal): Promise<PermissionReply> {
    const req: PermissionRequest = {
      id: `fperm_${randomUUID()}`, sessionId: sid, directory: cwd, kind: p.kind, patterns: [p.target], always: [p.target],
      target: p.target, action: p.action ?? `wants to ${p.kind} ${p.target}`, askedAt: Date.now(),
    };
    return new Promise((resolve) => {
      this.pending.set(req.id, { req, resolve });
      signal?.addEventListener('abort', () => { if (this.pending.delete(req.id)) resolve('reject'); }, { once: true });
      this.onPermission?.(req);
    });
  }
}
