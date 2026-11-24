// apps/daemon/src/brain/codex/run.ts
//
// Runs `codex exec` and streams JSONL events. Mirrors agy/run.ts.

import { spawn } from 'node:child_process';
import type { CodexEvent, CodexRunResult } from './stream';
import { parseCodexLine } from './stream';

export interface CodexRunHandle {
  done: Promise<CodexRunResult>;
  /** Sends a signal to the process group. */
  signal: (sig: NodeJS.Signals) => void;
  /** Aborts the run (SIGINT). */
  interrupt: () => void;
  /** Holds the run (pauses idle timeout) while a card/question waits. */
  hold: () => void;
  /** Releases the hold. */
  release: () => void;
}

export interface RunCodexOptions {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  hardMs: number;
  signal?: AbortSignal;
  onEvent: (e: CodexEvent) => void;
  onConversation: (id: string) => void;
}

/**
 * Spawns `codex exec` and streams its JSONL output.
 * Returns a handle with the final result promise and control methods.
 */
export function runCodex(o: RunCodexOptions): CodexRunHandle {
  const { argv, cwd, env, hardMs, signal, onEvent, onConversation } = o;

  const bin = argv[0];
  const args = argv.slice(1);

  let stderr = '';
  let conversationId: string | null = null;
  let result: CodexRunResult | null = null;

  const controller = new AbortController();
  const { signal: abortSignal } = controller;

  const hardTimer = setTimeout(() => {
    controller.abort();
  }, hardMs);

  const cleanup = () => {
    clearTimeout(hardTimer);
    signal?.removeEventListener('abort', onAbort);
  };

  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  const child = spawn(bin, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });

  child.on('error', (err) => {
    // Spawn error (e.g. ENOENT)
    result = {
      kind: 'spawn_error',
      result: null,
      exitCode: null,
      stderr: err.message,
    };
    cleanup();
  });

  let stdoutBuffer = '';

  child.stdout?.on('data', (chunk) => {
    stdoutBuffer += chunk.toString();
    const lines = stdoutBuffer.split('\n');
    stdoutBuffer = lines.pop() ?? '';
    for (const line of lines) {
      const event = parseCodexLine(line);
      if (!event) continue;
      onEvent(event);
      if (event.type === 'thread.started') {
        conversationId = event.threadId;
        onConversation(event.threadId);
      }
    }
  });

  child.stderr?.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  const donePromise = new Promise<CodexRunResult>((resolve) => {
    child.on('close', (code) => {
      cleanup();
      // Process any remaining buffer
      if (stdoutBuffer) {
        const event = parseCodexLine(stdoutBuffer);
        if (event) {
          onEvent(event);
          if (event.type === 'thread.started') {
            conversationId = event.threadId;
            onConversation(event.threadId);
          }
        }
      }

      // If we didn't get a result event, construct one from exit code
      if (!result) {
        result = {
          kind: code === 0 ? 'done' : 'spawn_error',
          result: {
            type: 'result',
            status: code === 0 ? 'SUCCESS' : 'FAILED',
            error: code !== 0 ? `Exited with code ${code}` : undefined,
            conversationId: conversationId ?? undefined,
          },
          exitCode: code ?? null,
          stderr,
          conversationId: conversationId ?? undefined,
        };
      }
      resolve(result);
    });
  });

  let held = false;
  const hold = () => { held = true; };
  const release = () => { held = false; };

  return {
    done: donePromise,
    signal: (sig) => {
      try {
        process.kill(-child.pid!, sig);
      } catch {
        // Process may already be gone
      }
    },
    interrupt: () => {
      controller.abort();
    },
    hold,
    release,
  };
}