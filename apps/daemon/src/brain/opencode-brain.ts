import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createOpencode, type OpencodeClient } from '@opencode-ai/sdk';
import { extractProviderModels } from './thinker-model';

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
export class OpencodeBrain {
  private serverPromise: Promise<{ client: OpencodeClient; close: () => void }> | null = null;
  private client: OpencodeClient | null = null;
  private closeServer: (() => void) | null = null;
  private sessionId: string | null = null;
  private model: BrainModel | undefined;
  private sdkBroken = false;

  /** Set an optional model override (provider/model). Undefined → opencode default. */
  configure(model?: BrainModel): void {
    this.model = model && model.providerID && model.modelID ? model : undefined;
  }

  /** Start the embedded server once. Returns null if it can't start (→ CLI fallback). */
  private async ensureServer(): Promise<OpencodeClient | null> {
    if (this.sdkBroken) return null;
    if (this.client) return this.client;
    if (!this.serverPromise) {
      this.serverPromise = (async () => {
        const { client, server } = await createOpencode({});
        console.log(`[YURI:brain] opencode brain server ready at ${server.url}`);
        return { client, close: server.close };
      })();
    }
    try {
      const { client, close } = await this.serverPromise;
      this.client = client;
      this.closeServer = close;
      return client;
    } catch (err) {
      console.error('[YURI:brain] Failed to start opencode SDK server, falling back to CLI:', err);
      this.sdkBroken = true;
      this.serverPromise = null;
      return null;
    }
  }

  private async ensureSession(client: OpencodeClient, cwd: string): Promise<string | null> {
    if (this.sessionId) return this.sessionId;
    const res: any = await client.session.create({ query: { directory: cwd } });
    const id = res?.data?.id;
    if (!id) {
      console.error('[YURI:brain] session.create returned no id:', res?.error ?? res);
      return null;
    }
    this.sessionId = id;
    return id;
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
  async listProviderModels(providerID: string): Promise<string[]> {
    try {
      const client = await this.ensureServer();
      if (!client) return [];
      const res: any = await client.config.providers();
      return extractProviderModels(res, providerID);
    } catch (err) {
      console.error('[YURI:brain] listProviderModels failed:', err);
      return [];
    }
  }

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

    const client = await this.ensureServer();
    if (!client) {
      // Server couldn't start at all → CLI is the only option.
      return this.consultViaCli(prompt, cwd, timeoutMs);
    }

    try {
      return await this.consultViaSdk(client, prompt, cwd, timeoutMs);
    } catch (err: any) {
      // A broken session is the most common cause — reset so the next call is clean.
      this.resetSession();
      if (err?.name === 'AbortError' || err?.message === 'timeout') {
        // Don't double-wait by also running the (equally slow) CLI; answer gracefully.
        console.error('[YURI:brain] SDK consult timed out');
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
  ): Promise<string> {
    let sessionId = await this.ensureSession(client, cwd);
    if (!sessionId) throw new Error('no session');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // Free/routed models are flaky (intermittent "No provider available" 401s),
      // so retry a few times within the overall timeout before giving up.
      const maxAttempts = 3;
      let sawProviderError = false;
      // Start with the configured model; if opencode hard-errors on it (e.g. a 500 because the
      // model isn't in opencode's provider config), drop the override and retry on opencode's
      // default so `think` degrades gracefully instead of failing.
      let useModelOverride = !!this.model;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const res: any = await client.session.prompt({
          path: { id: sessionId },
          query: { directory: cwd },
          body: {
            ...(useModelOverride && this.model ? { model: this.model } : {}),
            parts: [{ type: 'text', text: prompt }],
          },
          signal: controller.signal,
        });

        if (res?.error) {
          const e = typeof res.error === 'string' ? res.error : JSON.stringify(res.error);
          if (useModelOverride) {
            console.warn(`[YURI:brain] opencode error on ${this.model?.providerID}/${this.model?.modelID}; retrying on opencode default: ${e}`);
            useModelOverride = false;
            // The bad model can taint the session — start a fresh one so the default-model
            // retry isn't stuck on the failed session's state.
            this.resetSession();
            const fresh = await this.ensureSession(client, cwd);
            if (!fresh) throw new Error('no session');
            sessionId = fresh;
            continue;
          }
          throw new Error(e);
        }

        // A per-message provider error (model rate-limited / unavailable) → retry.
        const infoError = res?.data?.info?.error;
        if (infoError) {
          sawProviderError = true;
          const msg = infoError?.data?.message || infoError?.name || 'provider error';
          console.warn(`[YURI:brain] think attempt ${attempt}/${maxAttempts} provider error: ${msg}`);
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
    } finally {
      clearTimeout(timer);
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
    return new Promise<string>((resolve) => {
      let settled = false;
      const child = spawn('opencode', ['run', prompt], {
        cwd,
        env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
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
    this.serverPromise = null;
    this.sessionId = null;
  }
}

export const opencodeBrain = new OpencodeBrain();
