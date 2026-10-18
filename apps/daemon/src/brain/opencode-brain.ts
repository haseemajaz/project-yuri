import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createOpencodeClient, createOpencodeServer, type Config, type OpencodeClient } from '@opencode-ai/sdk';
import { randomBytes } from 'crypto';
import * as net from 'net';
import { expandedPath, findExecutable } from '../system-path';
import { listProviderModels, runnableModels, type ThinkerProviderModels } from './thinker-model';
import { formatOpencodeMessages, jobSettled, sessionDigest } from '../job-progress';
import { activityLog, describeError } from '../activity-log';
import { currentAgentMcp, opencodeMcpConfig } from '../connectors/consumers';
import { toPermissionReplied, toPermissionRequest, type PermissionReply, type PermissionRequest } from './permissions';
import { attemptVerdict, eventSessionId } from './session-activity';

/**
 * Where to send someone who has not installed opencode.
 *
 * opencode is a third-party CLI the user installs and owns — Yuri connects to
 * THEIR install through the SDK so their own providers, models, agents and MCP
 * config all apply. She never bundles or auto-installs it.
 */
export const OPENCODE_INSTALL_URL = 'https://opencode.ai/docs/';

/**
 * Whether the thinker can run, and why not when it cannot.
 *
 * `not-installed` is deliberately its own state rather than a flavour of
 * `failed`: it is fixed by the user in one step, so the UI can offer that step
 * instead of showing them a stack trace.
 */
export type ThinkerStatus =
  | { state: 'ready'; binary: string | null }
  | { state: 'idle'; binary: string | null }
  | { state: 'not-installed'; binary: null; installUrl: string }
  | { state: 'failed'; binary: string | null; detail?: string };

/** Concatenate the text parts of an opencode message (ignoring reasoning/step/tool parts). */
function extractText(parts: any[] | undefined): string {
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p) => p?.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text as string)
    .join('')
    .trim();
}

/** Strip ANSI escape sequences so the spoken/relayed text is clean. */
function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\[[0-9;]*[A-Za-z]/g, '').replace(/\][^]*/g, '');
}

/**
 * Default working directory for reasoning runs. Deliberately a small, neutral
 * folder — running opencode inside a large repo makes it index the whole
 * project and stall, so we never use the daemon's own cwd for thinking.
 */
function defaultThinkDir(): string {
  const dir = path.join(os.homedir(), '.yuri', 'workspace');
  try { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
  return dir;
}

export interface ConsultOptions {
  /** Max time to wait for an answer before giving up (ms). */
  timeoutMs?: number;
  /** Working directory for the reasoning run. */
  cwd?: string;
}

export interface BrainModel {
  providerID: string;
  modelID: string;
}

/**
 * The "thinker" brain. Yuri's fast voice model delegates any non-trivial
 * reasoning/research/analysis here; the result is spoken back.
 *
 * Backed by the opencode SDK: one persistent embedded server (started once) +
 * a reusable session, so there is no per-call process cold-start and opencode
 * keeps context across turns. The server reads the user's global opencode
 * config (~/.config/opencode), so all their providers/models/agents/MCP apply.
 * `think` uses opencode's default model unless an override is configured.
 *
 * If the SDK/server path fails at any point, we fall back to spawning the
 * `opencode run` CLI so `think` never hard-fails.
 */
/** A port nothing is listening on right now (the OS picks it). */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

export class OpencodeBrain {
  private serverPromise: Promise<{ client: OpencodeClient; close: () => void }> | null = null;
  private client: OpencodeClient | null = null;
  /** Where the embedded server listens — its web UI is served at this root. */
  private serverUrl: string | null = null;
  /** Approvals opencode is waiting on, by request id (see permissions.ts). */
  private pending = new Map<string, PermissionRequest>();
  /** When each session last produced ANY event — what tells a slow turn from a hung one. */
  private lastActivity = new Map<string, number>();
  /** A session stopped to ask for approval — shown as a toast in Yuri. */
  public onPermission: ((req: PermissionRequest) => void) | null = null;
  /** It was answered — here, in the opencode window, or by the session ending. */
  public onPermissionResolved: ((id: string, reply: string) => void) | null = null;
  private closeServer: (() => void) | null = null;
  private sessionId: string | null = null;
  private model: BrainModel | undefined;
  /** Ordered model candidates: primary first, then fallbacks. Empty → opencode default. */
  private models: BrainModel[] = [];
  /** `models` minus any opencode cannot run — checked once per configure(). */
  private usable: BrainModel[] | null = null;
  private sdkBroken = false;
  /** The user has not installed opencode — an install, not a failure. */
  private missingCli = false;
  private failureDetail?: string;
  private onStatusChange?: (status: ThinkerStatus) => void;

  /**
   * Set the model candidates. The first is the primary; the rest are fallbacks
   * tried in order when a model errors (bad route, rate limit, gateway 500) before
   * finally dropping to opencode's own default. Empty → opencode default only.
   */
  /** Settings → opencode port. Read when the server next starts. */
  private fixedPort: number | undefined;

  setServerPort(port: number | undefined): void {
    this.fixedPort = port;
  }

  configure(model?: BrainModel, fallbacks: BrainModel[] = []): void {
    this.models = [model, ...fallbacks].filter(
      (m): m is BrainModel => !!(m && m.providerID && m.modelID),
    );
    this.model = this.models[0];
    this.usable = null;
  }

  /**
   * The configured candidates opencode can actually run. Checked against its
   * provider list once per configure(), so a pin to a provider it doesn't have
   * (which it rejects with a bare "Unexpected server error") is skipped instead
   * of costing a failed attempt on every think. Surfaced once, as a toast — the
   * pin lives in ~/.yuri/config.json and only the user can fix it.
   */
  private async usableModels(client: OpencodeClient): Promise<BrainModel[]> {
    if (this.usable) return this.usable;
    if (this.models.length === 0) return (this.usable = []);
    let res: any = null;
    try {
      res = await client.config.providers();
    } catch (err) {
      // Unknown is not "unusable": keep the pin and let the fallback chain cope.
      console.warn('[YURI:brain] could not read opencode providers; using pin as-is:', err);
      return this.models;
    }
    const { keep, dropped } = runnableModels(this.models, res);
    if (dropped.length) {
      const names = dropped.map((m) => `${m.providerID}/${m.modelID}`).join(', ');
      console.warn(`[YURI:brain] skipping thinker model(s) opencode cannot run: ${names}`);
      activityLog.record({
        kind: 'error', status: 'failed', title: 'Thinker model not available',
        detail: `opencode has no provider/model for ${names}, so ${keep.length ? 'the rest of the pin' : "opencode's default model"} is used instead. Fix or remove ai.thinker in ~/.yuri/config.json.`,
      });
    }
    return (this.usable = keep);
  }

  /**
   * Where the user's opencode CLI is, or null if they have not installed it.
   *
   * opencode is a THIRD-PARTY tool the user installs themselves — Yuri drives it
   * through the SDK, she does not ship it. Resolving the binary up front is what
   * separates "you need to install this" from "it is installed and broke", which
   * are completely different things to put in front of someone.
   */
  private locateCli(): string | null {
    return findExecutable('opencode');
  }

  /** Every provider/model the user's opencode can run, for the Settings dropdown.
   *  Null when opencode can't be reached (not installed, or its server won't start). */
  async listModels(): Promise<ThinkerProviderModels[] | null> {
    const client = await this.ensureServer();
    if (!client) return null;
    try {
      return listProviderModels(await client.config.providers());
    } catch (err) {
      console.warn('[YURI:brain] could not list opencode models:', err);
      return null;
    }
  }

  /** Why the thinker is unavailable, if it is. Surfaced in the UI. */
  get status(): ThinkerStatus {
    if (this.client) return { state: 'ready', binary: this.locateCli() };
    if (this.missingCli) return { state: 'not-installed', binary: null, installUrl: OPENCODE_INSTALL_URL };
    if (this.sdkBroken) return { state: 'failed', binary: this.locateCli(), detail: this.failureDetail };
    return { state: 'idle', binary: this.locateCli() };
  }

  /** Start the embedded server once. Returns null if it can't start (→ CLI fallback). */
  private async ensureServer(): Promise<OpencodeClient | null> {
    if (this.sdkBroken || this.missingCli) return null;
    if (this.client) return this.client;

    // Checked before every start attempt rather than cached: the user can install
    // opencode while Yuri is running, and should not have to restart her.
    if (!this.locateCli()) {
      this.missingCli = true;
      this.failureDetail =
        `opencode is not installed. Yuri drives your own opencode CLI for deep thinking and background agents — install it from ${OPENCODE_INSTALL_URL}, then ask her again.`;
      console.warn(`[YURI:brain] ${this.failureDetail}`);
      this.onStatusChange?.(this.status);
      return null;
    }

    if (!this.serverPromise) {
      this.serverPromise = (async () => {
        // The SDK spawns opencode itself, inheriting our environment — so PATH has
        // to be right on US, not on a child we hand an env to.
        process.env.PATH = expandedPath();

        // opencode >= 1.18 REFUSES to serve without a password: it warns "server
        // is unsecured" and exits 1 with `ServeError`, which is what made the
        // thinker look broken. A fresh random one per run is better than a fixed
        // value anyway — the server is loopback-only and nothing but this daemon
        // ever talks to it, so the password never has to be remembered.
        const password = randomBytes(24).toString('hex');
        process.env.OPENCODE_SERVER_PASSWORD = password;

        // The SDK's default port is fixed (4096) — the same as the user's own
        // `opencode serve`, and a clash makes the server exit with ServeError. So
        // unless Settings pins one, take whatever port the OS says is free.
        const port = this.fixedPort ?? (await freePort());
        // Connector hub: handed to opencode in memory — the user's own opencode config
        // is never written. Null (hub failed to start) spawns exactly as before.
        const mcp = currentAgentMcp();
        const server = await createOpencodeServer(
          mcp ? { port, config: opencodeMcpConfig(mcp.endpoint) as Config } : { port },
        );
        this.serverUrl = server.url;

        // createOpencode() builds its client with a baseUrl and nothing else, so
        // it cannot authenticate against a server that now demands it — every
        // call came back a bare 401. The server asks for HTTP Basic with the
        // username `opencode`.
        const client = createOpencodeClient({
          baseUrl: server.url,
          headers: {
            Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`,
          },
        });

        console.log(`[YURI:brain] opencode brain server ready at ${server.url}`);
        return { client, close: server.close };
      })();
    }
    try {
      const { client, close } = await this.serverPromise;
      this.client = client;
      this.closeServer = close;
      this.failureDetail = undefined;
      void this.watchEvents(client);
      this.onStatusChange?.(this.status);
      return client;
    } catch (err) {
      this.failureDetail = (err as Error).message;
      console.error('[YURI:brain] Failed to start opencode SDK server, falling back to CLI:', err);
      this.sdkBroken = true;
      this.serverPromise = null;
      this.onStatusChange?.(this.status);
      return null;
    }
  }

  /** Retry a start that previously failed — e.g. after the user installs opencode. */
  reset(): void {
    this.missingCli = false;
    this.sdkBroken = false;
    this.serverPromise = null;
    this.failureDetail = undefined;
  }

  /** Wire the daemon's "tell the UI" handler. */
  setOnStatusChange(fn: (status: ThinkerStatus) => void): void {
    this.onStatusChange = fn;
  }

  /** Create a fresh, isolated opencode session (one per consult / per job). */
  private async createSession(client: OpencodeClient, cwd: string): Promise<string | null> {
    const res: any = await client.session.create({ query: { directory: cwd } });
    const id = res?.data?.id;
    if (!id) {
      console.error('[YURI:brain] session.create returned no id:', res?.error ?? res);
      return null;
    }
    return id;
  }

  /** Warm-up only: a throwaway session so the first real consult isn't cold. */
  private async ensureSession(client: OpencodeClient, cwd: string): Promise<string | null> {
    if (this.sessionId) return this.sessionId;
    const id = await this.createSession(client, cwd);
    if (!id) return null;
    console.log(`[YURI:brain] opencode warm-up session: ${id} (cwd=${cwd})`);
    this.sessionId = id;
    return id;
  }

  /**
   * How to reach the embedded server's web UI (served at its root), starting the
   * server if it isn't up. The password is per-run (see ensureServer); null when
   * opencode can't start, e.g. not installed.
   */
  async webAccess(): Promise<{ url: string; username: string; password: string } | null> {
    const client = await this.ensureServer();
    const password = process.env.OPENCODE_SERVER_PASSWORD;
    if (!client || !this.serverUrl || !password) return null;
    return { url: this.serverUrl, username: 'opencode', password };
  }

  /**
   * Follow the server's event stream for EVERY directory (jobs run in many) and
   * track the approvals it is waiting on. Reconnects while this client is live;
   * a stream that drops would otherwise leave every later approval unanswered.
   */
  private async watchEvents(client: OpencodeClient): Promise<void> {
    while (this.client === client) {
      try {
        const res: any = await client.global.event();
        for await (const ev of res.stream) {
          if (this.client !== client) return;
          const directory = typeof ev?.directory === 'string' ? ev.directory : '';
          const payload = ev?.payload ?? ev;
          const sid = eventSessionId(payload);
          if (sid) {
            const now = Date.now();
            this.lastActivity.set(sid, now);
            // Every think and job adds a session; forget the long-finished ones.
            if (this.lastActivity.size > 200) {
              for (const [k, t] of this.lastActivity) if (now - t > 60 * 60_000) this.lastActivity.delete(k);
            }
          }
          const req = toPermissionRequest(payload, directory);
          if (req) {
            this.pending.set(req.id, req);
            try { this.onPermission?.(req); } catch (e) { console.error('[YURI:brain] onPermission failed:', e); }
            continue;
          }
          const done = toPermissionReplied(payload);
          if (done && this.pending.delete(done.id)) {
            try { this.onPermissionResolved?.(done.id, done.reply); } catch (e) { console.error('[YURI:brain] onPermissionResolved failed:', e); }
          }
        }
      } catch (err) {
        if (this.client !== client) return;
        console.warn('[YURI:brain] opencode event stream dropped — reconnecting:', (err as Error)?.message ?? err);
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  /** What a finished session amounts to (sessionDigest), for Yuri's memory. */
  async digestSession(sessionId: string, directory: string): Promise<{ outcome: string; files: string[]; compacted: boolean } | null> {
    const client = this.client;
    if (!client) return null;
    const [ms, df]: any[] = await Promise.all([
      client.session.messages({ path: { id: sessionId }, query: { directory } }).catch(() => null),
      client.session.diff({ path: { id: sessionId }, query: { directory } }).catch(() => null),
    ]);
    if (!Array.isArray(ms?.data)) return null;
    return sessionDigest(ms.data, Array.isArray(df?.data) ? df.data : []);
  }

  /** Approvals still waiting for an answer, oldest first. */
  listPermissions(): PermissionRequest[] {
    return [...this.pending.values()].sort((a, b) => a.askedAt - b.askedAt);
  }

  /** Answer an approval. opencode then emits permission.replied, which clears it. */
  async replyPermission(id: string, reply: PermissionReply): Promise<{ ok: boolean; error?: string }> {
    const req = this.pending.get(id);
    if (!req) return { ok: false, error: 'That request was already answered or has expired.' };
    const client = this.client;
    if (!client) return { ok: false, error: "Yuri's opencode server is not running." };
    try {
      const res: any = await client.postSessionIdPermissionsPermissionId({
        path: { id: req.sessionId, permissionID: id },
        query: { directory: req.directory },
        body: { response: reply },
      });
      if (res?.error) return { ok: false, error: typeof res.error === 'string' ? res.error : JSON.stringify(res.error) };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error)?.message ?? String(err) };
    }
  }

  /** Drop the current session so the next consult starts a fresh context. */
  resetSession(): void {
    this.sessionId = null;
  }

  /**
   * The model ids opencode actually has configured for `providerID`. Used to constrain the
   * model-switch UI so the thinker is only offered models it can use (it 500s on others).
   * Returns [] if the server isn't up or the provider isn't configured.
   */
  /** Warm the server + session ahead of the first real request. Best-effort. */
  async warm(): Promise<void> {
    try {
      const client = await this.ensureServer();
      if (client) await this.ensureSession(client, defaultThinkDir());
    } catch (err) {
      console.error('[YURI:brain] warm-up failed (will retry on demand):', err);
    }
  }

  async consult(task: string, context = '', options: ConsultOptions = {}): Promise<string> {
    const cwd = options.cwd || defaultThinkDir();
    const timeoutMs = options.timeoutMs ?? 90_000;
    const prompt = context.trim()
      ? `${context.trim()}\n\n---\n\nUser request: ${task}\n\nAnswer directly and concisely. If this needs multi-step work, do the reasoning and give the final answer/result.`
      : task;

    // Diagnostics: which model we're about to use and how big the request is.
    // "(opencode default)" means NO pin reached opencode — it decides the model itself
    // (config ai.thinker missing/invalid, or a previous error dropped the override).
    // ~tokens is chars/4; gatherContext + the persistent session history is what makes
    // this grow — if it keeps climbing across thinks, the session needs a reset.
    const modelDesc = this.models.length
      ? this.models.map((m) => `${m.providerID}/${m.modelID}`).join(' → ')
      : '(opencode default)';
    const t0 = Date.now();
    console.log(
      `[YURI:brain] think start — model=${modelDesc}, prompt=${prompt.length} chars (~${Math.round(prompt.length / 4)} tokens), timeout=${timeoutMs / 1000}s, session=${this.sessionId ?? '(new)'}`,
    );

    const client = await this.ensureServer();
    if (!client) {
      // Server couldn't start at all → CLI is the only option.
      return this.consultViaCli(prompt, cwd, timeoutMs);
    }

    // Every attempt, in order — the same lines the console gets, but kept so the
    // Activity view can show WHY a think was slow or failed without a terminal.
    const trace: string[] = [];
    const facts = () => ({
      models: modelDesc,
      prompt: `${prompt.length} chars (~${Math.round(prompt.length / 4)} tokens)`,
      timeout: `${timeoutMs / 1000}s`,
      duration: `${((Date.now() - t0) / 1000).toFixed(1)}s`,
      cwd,
      task: task.slice(0, 200),
    });
    try {
      const answer = await this.consultViaSdk(client, prompt, cwd, timeoutMs, trace);
      console.log(`[YURI:brain] think done in ${((Date.now() - t0) / 1000).toFixed(1)}s — model=${modelDesc}, answer=${answer.length} chars`);
      // It worked, but only after falling back — worth knowing, because every
      // think is paying for those failed attempts.
      if (trace.some((l) => /failed|hung/.test(l))) {
        activityLog.record({
          kind: 'think', status: 'info', title: 'think · answered after fallback',
          detail: trace.filter((l) => /failed|hung/.test(l)).length + ' model attempt(s) failed before one answered',
          debug: { trace, facts: facts() },
        });
      }
      return answer;
    } catch (err: any) {
      // A broken session is the most common cause — reset so the next call is clean.
      this.resetSession();
      // Timeout and provider-unavailable end the think; anything else gets one
      // more try through the CLI below, so it is not (yet) a failure.
      const final = err?.name === 'AbortError' || err?.message === 'timeout' || err?.message === 'provider-unavailable';
      trace.push(final ? `gave up: ${err?.message ?? err}` : `SDK failed (${err?.message ?? err}) — retrying once via the opencode CLI`);
      activityLog.record({
        kind: 'think', status: final ? 'failed' : 'info', title: final ? 'think · failed' : 'think · retrying via CLI',
        detail: `${err?.message === 'timeout' ? 'Timed out' : err?.message === 'provider-unavailable' ? 'Every model returned a provider error' : String(err?.message ?? err).slice(0, 120)} — ${task.slice(0, 80)}`,
        debug: { error: describeError(err), trace, facts: facts() },
      });
      if (err?.name === 'AbortError' || err?.message === 'timeout') {
        // Don't double-wait by also running the (equally slow) CLI; answer gracefully.
        // A timeout with NO preceding "opencode error"/"provider error" lines means the
        // request was ACCEPTED and the upstream simply never answered — i.e. the
        // model/gateway route is hanging, not rejecting. Check the route health
        // (curl localhost:20128/v1/models) or switch the thinker model.
        console.error(
          `[YURI:brain] SDK consult timed out after ${((Date.now() - t0) / 1000).toFixed(0)}s — model=${modelDesc}, prompt≈${Math.round(prompt.length / 4)} tokens. ` +
          'No error came back before the timeout: the model/gateway route is hanging (dead upstream or congested free tier), not rejecting the request.',
        );
        return 'That one is taking me longer than expected to think through. Want me to try a smaller version, or should I keep going?';
      }
      if (err?.message === 'provider-unavailable') {
        // The opencode model itself errored repeatedly (e.g. a free model rate-limiting
        // with "No provider available"). The CLI uses the same provider, so don't retry there.
        console.error('[YURI:brain] opencode provider unavailable after retries');
        return "My reasoning model is temporarily unavailable — it kept returning a provider error. Give it a moment and ask again, or switch my thinking model.";
      }
      console.error('[YURI:brain] SDK consult failed, falling back to CLI once:', err?.message || err);
      return this.consultViaCli(prompt, cwd, timeoutMs);
    }
  }

  private async consultViaSdk(
    client: OpencodeClient,
    prompt: string,
    cwd: string,
    timeoutMs: number,
    trace: string[] = [],
  ): Promise<string> {
    // Each consult gets its OWN session. Yuri fires several thinks in parallel, and a
    // shared session made them steal each other's answers: readLatestAssistantText
    // returns "the latest assistant message", which belongs to whichever consult
    // finished last — so two thinks resolved to identical text and she said the same
    // thing twice. Isolation also stops session history from growing unboundedly
    // (recalled context is already supplied per-prompt by gatherContext).
    let sessionId = await this.createSession(client, cwd);
    if (!sessionId) throw new Error('no session');

    // Candidate models: the configured primary, then fallbacks, then `null` =
    // opencode's own default. On any model-level failure we ADVANCE to the next
    // candidate (fresh session — a failed model can taint session state) instead
    // of hammering the broken one.
    const usable = await this.usableModels(client);
    const skipped = this.models.filter((m) => !usable.includes(m));
    if (skipped.length) trace.push(`skipped (opencode has no such provider/model): ${skipped.map((m) => `${m.providerID}/${m.modelID}`).join(', ')}`);
    const candidates: (BrainModel | null)[] = [...usable, null];
    let candidateIdx = 0;
    const maxAttempts = candidates.length + 1;
    let sawProviderError = false;
    // Overall deadline for the whole consult. Each attempt gets its own slice
    // (below) so ONE hanging route can't silently eat the entire budget — a hang
    // aborts that attempt and falls through to the next candidate model.
    const deadline = Date.now() + timeoutMs;
    // A route is hung only after this long with NO event in its session. Not a cap on
    // total time: a turn that fetches from connectors several times is busy, not dead
    // (session-activity.ts).
    const IDLE_CAP_MS = 35_000;
    // A turn that keeps working (connector calls, several steps) may run past the think's
    // budget up to this cap; it runs in the background, so a longer wait costs no voice
    // turn. The budget itself still gates STARTING another attempt (a fallback).
    const ACTIVE_CAP_MS = 240_000;
    const hardDeadline = Date.now() + Math.max(timeoutMs, ACTIVE_CAP_MS);

    const advanceCandidate = async (reason: string): Promise<boolean> => {
      if (candidateIdx >= candidates.length - 1) return false;
      const from = candidates[candidateIdx];
      candidateIdx++;
      const to = candidates[candidateIdx];
      trace.push(`${from ? `${from.providerID}/${from.modelID}` : 'opencode default'} failed: ${reason}`);
      console.warn(
        `[YURI:brain] ${from ? `${from.providerID}/${from.modelID}` : 'default'} failed (${reason.slice(0, 160)}) — falling back to ${to ? `${to.providerID}/${to.modelID}` : 'opencode default'}`,
      );
      // Fresh ISOLATED session — a failed model can taint session state, and we must
      // not fall back onto the shared warm-up session (answer cross-talk).
      const fresh = await this.createSession(client, cwd);
      if (!fresh) return false;
      sessionId = fresh;
      return true;
    };

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const remainingMs = deadline - Date.now();
      if (remainingMs < 5_000) throw new Error('timeout');

      const current = candidates[candidateIdx];
      const attemptStart = Date.now();
      const attemptSession = sessionId;
      const controller = new AbortController();
      let stalled = false;
      const timer = setInterval(() => {
        const verdict = attemptVerdict({
          now: Date.now(), attemptStart, lastActivity: this.lastActivity.get(attemptSession), idleMs: IDLE_CAP_MS, hardDeadline,
        });
        if (verdict === 'ok') return;
        stalled = verdict === 'stalled';
        controller.abort();
      }, 1_000);
      // Aborting our HTTP request does not stop opencode's turn; without this the
      // abandoned route keeps working (and calling tools) next to its fallback.
      const stopTurn = () => {
        void client.session.abort({ path: { id: attemptSession }, query: { directory: cwd } }).catch(() => {});
      };
      let res: any;
      try {
        res = await client.session.prompt({
          path: { id: sessionId },
          query: { directory: cwd },
          body: {
            ...(current ? { model: current } : {}),
            parts: [{ type: 'text', text: prompt }],
          },
          signal: controller.signal,
        });
      } catch (err: any) {
        clearInterval(timer);
        if (err?.name === 'AbortError') {
          stopTurn();
          const route = current ? `${current.providerID}/${current.modelID}` : 'opencode default';
          const secs = ((Date.now() - attemptStart) / 1000).toFixed(0);
          if (!stalled) {
            // Still working when the whole think ran out of time — not a dead route,
            // so falling back would only start the same work over.
            trace.push(`attempt ${attempt}: ${route} still working after ${secs}s — think timed out`);
            console.warn(`[YURI:brain] attempt ${attempt}/${maxAttempts} still working after ${secs}s (model=${route}) — think timed out`);
            throw new Error('timeout');
          }
          // This route HUNG: its session went silent for IDLE_CAP_MS — a congested
          // or dead free-tier route. Try the next candidate with the remaining budget.
          trace.push(`attempt ${attempt}: ${route} hung — no activity for ${IDLE_CAP_MS / 1000}s (after ${secs}s)`);
          console.warn(
            `[YURI:brain] attempt ${attempt}/${maxAttempts} hung — no activity for ${IDLE_CAP_MS / 1000}s after ${secs}s (model=${route}) — abandoning this route`,
          );
          if (await advanceCandidate(`hung — no activity for ${IDLE_CAP_MS / 1000}s`)) continue;
          throw new Error('timeout');
        }
        throw err;
      }
      clearInterval(timer);
      trace.push(`attempt ${attempt}: ${current ? `${current.providerID}/${current.modelID}` : 'opencode default'} returned in ${((Date.now() - attemptStart) / 1000).toFixed(1)}s`);
      // If you never see this line after "think start", the prompt call itself is
      // hanging (upstream never responds) — that's what precedes a timeout.
      console.log(
        `[YURI:brain] attempt ${attempt}/${maxAttempts} returned in ${((Date.now() - attemptStart) / 1000).toFixed(1)}s (model=${current ? `${current.providerID}/${current.modelID}` : 'opencode default'})`,
      );

      if (res?.error) {
        // Hard opencode error (e.g. model not in its provider config → 500).
        const e = typeof res.error === 'string' ? res.error : JSON.stringify(res.error);
        if (await advanceCandidate(e)) continue;
        throw new Error(e);
      }

      // A per-message provider error (rate limit / 413 too large / dead route):
      // try the next candidate model rather than re-hitting the same wall.
      const infoError = res?.data?.info?.error;
      if (infoError) {
        sawProviderError = true;
        const msg = infoError?.data?.message || infoError?.name || 'provider error';
        console.warn(`[YURI:brain] think attempt ${attempt}/${maxAttempts} provider error: ${msg}`);
        if (await advanceCandidate(msg)) continue;
        await new Promise((r) => setTimeout(r, 700));
        continue;
      }

      // The prompt response's parts are unreliable (sometimes empty even when the
      // turn finished). Prefer them when present, else read the persisted message.
      let text = extractText(res?.data?.parts);
      if (!text) text = await this.readLatestAssistantText(client, sessionId, cwd);
      if (text) return text;

      // Finished with neither error nor text — brief pause then retry.
      await new Promise((r) => setTimeout(r, 500));
    }

    throw new Error(sawProviderError ? 'provider-unavailable' : 'empty answer from opencode');
  }

  /**
   * Run a LONG background job in its OWN opencode session (never the shared think
   * session — jobs are big and would pollute its history). Used by the job manager
   * so `dispatch_subagent(opencode)` needs NO opencode CLI on PATH — everything
   * goes through the embedded SDK server. Returns the job's final text.
   */
  async runJob(
    task: string,
    cwd: string,
    opts: {
      timeoutMs?: number;
      signal?: AbortSignal;
      onProgress?: (transcript: string) => void;
      /** The opencode session the job runs in — for "Open in opencode". */
      onSession?: (sessionId: string) => void;
      /** Continue this existing session (a past job) instead of starting fresh. */
      resumeSessionId?: string;
      /** opencode agent to run as (e.g. 'plan', its read-only one); default is the user's default agent. */
      agent?: string;
    } = {},
  ): Promise<string> {
    const timeoutMs = opts.timeoutMs ?? 15 * 60_000; // heavy builds get 15 min
    const client = await this.ensureServer();
    if (!client) throw new Error('embedded opencode server is not available');

    let sessionId: string | null;
    if (opts.resumeSessionId) {
      // Continuing a past job: same session, so the agent keeps all its context.
      const existing: any = await client.session.get({ path: { id: opts.resumeSessionId }, query: { directory: cwd } }).catch(() => null);
      if (!existing?.data?.id) throw new Error(`the session ${opts.resumeSessionId} no longer exists in opencode — start a new job instead`);
      sessionId = opts.resumeSessionId;
      console.log(`[YURI:brain] job continuing session: ${sessionId} (cwd=${cwd})`);
    } else {
      sessionId = await this.createSession(client, cwd);
      if (!sessionId) throw new Error('could not create an opencode job session');
      console.log(`[YURI:brain] job session created: ${sessionId} (cwd=${cwd})`);
    }
    opts.onSession?.(sessionId);
    // A continued session already holds finished replies. Everything below looks
    // only at messages AFTER this point — otherwise the old final reply reads as
    // "completed" and the new job is declared done before it starts.
    const before: any = opts.resumeSessionId
      ? await client.session.messages({ path: { id: sessionId }, query: { directory: cwd } }).catch(() => null)
      : null;
    const baseline = Array.isArray(before?.data) ? before.data.length : 0;

    // promptAsync, NOT prompt: `session.prompt` holds one HTTP request open until
    // the whole job is done, and Node's fetch (undici) gives up on a response
    // that hasn't started after 300s — every job past 5 minutes died with a bare
    // "fetch failed". Start it, then watch the session settle instead.
    const model = (await this.usableModels(client))[0];
    const started: any = await client.session.promptAsync({
      path: { id: sessionId },
      query: { directory: cwd },
      body: { ...(model ? { model } : {}), ...(opts.agent ? { agent: opts.agent } : {}), parts: [{ type: 'text', text: task }] },
    });
    if (started?.error) {
      throw new Error(typeof started.error === 'string' ? started.error : JSON.stringify(started.error));
    }

    const sid = sessionId;
    const abortSession = async () => {
      try { await client.session.abort({ path: { id: sid }, query: { directory: cwd } }); } catch { /* already gone */ }
    };
    const t0 = Date.now();
    let sawBusy = false;
    let lastTranscript = '';
    let messages: any[] = [];
    for (;;) {
      if (opts.signal?.aborted) {
        await abortSession();
        const e = new Error('cancelled'); e.name = 'AbortError'; throw e;
      }
      if (Date.now() - t0 > timeoutMs) {
        await abortSession();
        throw new Error(`timed out after ${Math.round(timeoutMs / 60_000)} min`);
      }
      await new Promise((r) => setTimeout(r, 2000));
      // Local HTTP to our own opencode server — no model calls.
      const [st, ms]: any[] = await Promise.all([
        client.session.status({ query: { directory: cwd } }).catch(() => null),
        client.session.messages({ path: { id: sessionId }, query: { directory: cwd } }).catch(() => null),
      ]);
      if (Array.isArray(ms?.data)) messages = ms.data.slice(baseline);
      const status = st?.data?.[sessionId]?.type as 'idle' | 'busy' | 'retry' | undefined;
      if (status === 'busy' || status === 'retry') sawBusy = true;
      const transcript = formatOpencodeMessages(messages);
      if (opts.onProgress && transcript && transcript !== lastTranscript) {
        lastTranscript = transcript;
        opts.onProgress(transcript);
      }
      const lastAssistant = [...messages].reverse().find((m) => m?.info?.role === 'assistant');
      if (jobSettled({ status, sawBusy, lastAssistantCompleted: !!lastAssistant?.info?.time?.completed, elapsedMs: Date.now() - t0 })) {
        const err = lastAssistant?.info?.error;
        if (err) throw new Error(err?.data?.message || err?.name || 'provider error');
        const text = extractText(lastAssistant?.parts) || (await this.readLatestAssistantText(client, sessionId, cwd));
        return text || '(job finished with no text output)';
      }
    }
  }

  /** Read the latest assistant message's text from the session, retrying briefly
   *  since parts can lag the prompt's return by a moment. */
  private async readLatestAssistantText(
    client: OpencodeClient,
    sessionId: string,
    cwd: string,
  ): Promise<string> {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res: any = await client.session.messages({ path: { id: sessionId }, query: { directory: cwd } });
        const messages: any[] = res?.data ?? [];
        const lastAssistant = [...messages].reverse().find((m) => m?.info?.role === 'assistant');
        const text = extractText(lastAssistant?.parts);
        if (text) return text;
      } catch {
        /* retry */
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return '';
  }

  /** Legacy path: one-shot `opencode run` child process. Used only as a fallback. */
  private consultViaCli(prompt: string, cwd: string, timeoutMs: number): Promise<string> {
    // No binary means no fallback either. Say so in words Yuri can read out,
    // rather than letting her spawn ENOENT and report a generic failure — the
    // user can fix this in one step, but only if they are told what it is.
    if (!this.locateCli()) {
      return Promise.resolve(
        `I can't think deeply about that yet — the opencode CLI isn't installed on this machine. ` +
        `It's a separate tool I drive for reasoning and background agents; install it from ${OPENCODE_INSTALL_URL} ` +
        `and I'll pick it up without a restart.`,
      );
    }
    return new Promise<string>((resolve) => {
      let settled = false;
      const child = spawn('opencode', ['run', prompt], {
        cwd,
        env: { ...process.env, PATH: expandedPath(), FORCE_COLOR: '0', NO_COLOR: '1' },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.stderr.on('data', (d) => { stderr += d.toString(); });

      const finish = (text: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(text);
      };

      const timer = setTimeout(() => {
        try { if (child.pid) process.kill(-child.pid); } catch { /* already gone */ }
        const partial = stripAnsi(stdout).trim();
        finish(
          partial
            ? `${partial}\n\n(Note: my reasoning took too long and was cut off.)`
            : 'I started thinking but it took too long to finish. Want me to try a smaller version of that?',
        );
      }, timeoutMs);

      child.on('error', (err) => {
        finish(`I couldn't reach my reasoning brain (opencode): ${err.message}`);
      });

      child.on('close', (code) => {
        const out = stripAnsi(stdout).trim();
        if (out) {
          finish(out);
        } else if (code !== 0) {
          finish(`My reasoning brain exited with an error.${stderr ? ` (${stripAnsi(stderr).trim().slice(-300)})` : ''}`);
        } else {
          finish("I thought about it but didn't get a clear answer back.");
        }
      });
    });
  }

  async shutdown(): Promise<void> {
    try { this.closeServer?.(); } catch { /* ignore */ }
    this.closeServer = null;
    this.client = null;
    // A stopped server can't take an answer — clear its toasts rather than
    // leave buttons that do nothing.
    for (const id of this.pending.keys()) {
      try { this.onPermissionResolved?.(id, 'expired'); } catch { /* ok */ }
    }
    this.pending.clear();
    this.serverPromise = null;
    this.sessionId = null;
  }
}

export const opencodeBrain = new OpencodeBrain();
