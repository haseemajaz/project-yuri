// Spawn one `claude -p` run and follow its stream. The run ends at the `result` event, never at process exit
// (R8: the process can linger, e.g. async sub-agents, and `result` can lag the answer by up to a minute).
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { LineSplitter } from '../../job-progress'
import { parseClaudeLines, type ClaudeEvent, type ClaudeResultEvent } from './stream'

export interface ClaudeRunOptions {
  /** Full command line: argv[0] is the binary. */
  argv: string[]
  cwd: string
  env: Record<string, string>
  hardMs: number
  idleMs?: number
  signal?: AbortSignal
  onEvent?(e: ClaudeEvent): void
  /** R32: a final top-level text has had no `result` for ANSWER_READY_MS; called once with that text. `done` keeps waiting. */
  onAnswerReady?(text: string): void
  spawn?: typeof nodeSpawn
}

export interface ClaudeRunHandle {
  done: Promise<ClaudeRunResult>
  /** SIGINT the group (then SIGTERM); the run settles `aborted` unless a `result` arrives first. */
  interrupt(): void
  /** R33: the run is waiting on the user (a card, a question): the idle cap is suspended. Counted. */
  hold(): void
  /** Ends one hold; the idle cap re-arms when none is left. */
  release(): void
  /** Sends a signal to the process group (no-op once it exited). For shutdown. */
  signal(sig: NodeJS.Signals): void
  /** Resolves when the process has exited (or never started). */
  exited: Promise<void>
}

export interface ClaudeRunResult {
  kind: 'done' | 'timeout' | 'stalled' | 'aborted' | 'spawn_error'
  result: ClaudeResultEvent | null
  exitCode: number | null
  stderr: string
}

/** After `result`, a process still alive this long is stopped. */
export const POST_RESULT_KILL_MS = 5000
/** SIGINT → SIGTERM grace. */
export const TERM_AFTER_MS = 5000
/** How long to wait for `result` after a final assistant message before accepting the text without it (R32). */
export const RESULT_WAIT_MS = 180_000
/** After a final text with no `result` this long, the answer is ready (onAnswerReady); the result is still awaited. */
export const ANSWER_READY_MS = 5000
const STDERR_CAP = 16_000

export function runClaude(o: ClaudeRunOptions): ClaudeRunHandle {
  const spawnFn = o.spawn ?? nodeSpawn
  let child: ChildProcess | null = null
  let stderr = ''
  let result: ClaudeResultEvent | null = null
  let exitCode: number | null = null
  let settled = false
  let exited = false
  let interrupted = false
  let sawAssistant = false
  let awaitingResult = false
  let holds = 0
  /** The hard cap passed while waiting on `result`; any resumed top-level work then ends the run. */
  let hardExpired = false
  let finalText = ''
  let answerTimer: NodeJS.Timeout | null = null
  let answerSent = false
  let markExited!: () => void
  const exitedP = new Promise<void>((r) => (markExited = r))
  let resolveDone!: (r: ClaudeRunResult) => void
  const done = new Promise<ClaudeRunResult>((r) => (resolveDone = r))
  const timers = new Set<NodeJS.Timeout>()
  let idleTimer: NodeJS.Timeout | null = null
  let waitTimer: NodeJS.Timeout | null = null
  let hardTimer: NodeJS.Timeout | null = null

  const after = (ms: number, fn: () => void): NodeJS.Timeout => {
    const t = setTimeout(() => {
      timers.delete(t)
      fn()
    }, ms)
    timers.add(t)
    return t
  }
  const signalGroup = (sig: NodeJS.Signals): void => {
    const pid = child?.pid
    if (!pid || exited) return
    try {
      process.kill(-pid, sig)
    } catch {
      try {
        child?.kill(sig)
      } catch {
        /* already gone */
      }
    }
  }
  /** SIGINT now, SIGTERM later if the group is still alive. */
  const stop = (): void => {
    signalGroup('SIGINT')
    after(TERM_AFTER_MS, () => signalGroup('SIGTERM'))
  }
  const finish = (kind: ClaudeRunResult['kind']): void => {
    if (settled) return
    settled = true
    if (idleTimer) clearTimeout(idleTimer)
    if (waitTimer) clearTimeout(waitTimer)
    if (hardTimer) clearTimeout(hardTimer)
    if (answerTimer) clearTimeout(answerTimer)
    o.signal?.removeEventListener('abort', onAbort)
    // Only the post-kill timers stay alive; the rest are moot.
    resolveDone({ kind, result, exitCode, stderr })
  }
  const armIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    // Counts only after the first assistant event, and not while waiting on `result` after a final text.
    if (!o.idleMs || !sawAssistant || awaitingResult || holds > 0 || settled) return
    idleTimer = setTimeout(() => {
      if (settled) return
      stop()
      finish('stalled')
    }, o.idleMs)
  }

  const handle = (e: ClaudeEvent): void => {
    if (settled) return
    o.onEvent?.(e)
    if (e.type === 'result') {
      result = e
      finish('done')
      after(POST_RESULT_KILL_MS, () => signalGroup('SIGTERM'))
      return
    }
    if (e.type === 'assistant' && !e.parentToolUseId) {
      sawAssistant = true
      // A top-level message without tool_use is the final text: only `result` is left, which can be slow.
      awaitingResult = e.toolUses.length === 0 && e.text !== ''
      if (awaitingResult) {
        finalText = e.text
        if (answerTimer) clearTimeout(answerTimer)
        answerTimer = o.onAnswerReady && !answerSent
          ? setTimeout(() => {
              answerTimer = null
              if (settled || !awaitingResult || answerSent) return
              answerSent = true
              try { o.onAnswerReady?.(finalText) } catch { /* the caller's problem */ }
            }, ANSWER_READY_MS)
          : null
      } else if (answerTimer) {
        clearTimeout(answerTimer)
        answerTimer = null
      }
      if (awaitingResult && !waitTimer) {
        waitTimer = setTimeout(() => {
          if (settled) return
          stop()
          finish('done') // result stays null: callers take the text with no usage
        }, RESULT_WAIT_MS)
      } else if (!awaitingResult && waitTimer) {
        clearTimeout(waitTimer)
        waitTimer = null
      }
    } else if (e.type === 'init' || (e.type === 'tool_result' && !e.parentToolUseId)) {
      // a top-level tool ran after all (a sub-agent's activity says nothing about the top-level turn): not waiting for the end any more
      if (awaitingResult) {
        awaitingResult = false
        if (waitTimer) clearTimeout(waitTimer)
        waitTimer = null
        if (answerTimer) clearTimeout(answerTimer)
        answerTimer = null
      }
    }
    if (hardExpired && !awaitingResult) {
      stop()
      finish('timeout')
      return
    }
    armIdle()
  }

  const onAbort = (): void => {
    if (settled) return
    stop()
    finish('aborted')
  }
  const [cmd, ...args] = o.argv
  try {
    child = spawnFn(cmd, args, { cwd: o.cwd, env: o.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch {
    finish('spawn_error')
    markExited()
    return { done, interrupt() {}, hold() {}, release() {}, signal() {}, exited: exitedP }
  }
  const lines = new LineSplitter()
  child.stdout?.setEncoding?.('utf8')
  child.stdout?.on('data', (c: string | Buffer) => {
    for (const l of lines.push(String(c))) for (const e of parseClaudeLines(l)) handle(e)
  })
  child.stderr?.on('data', (c: string | Buffer) => {
    if (stderr.length < STDERR_CAP) stderr += String(c).slice(0, STDERR_CAP - stderr.length)
  })
  child.on('error', () => {
    finish('spawn_error')
    if (!child?.pid) markExited() // never started: no close will follow
  })
  child.on('close', (code: number | null) => {
    exited = true
    markExited()
    exitCode = code
    for (const l of lines.flush()) for (const e of parseClaudeLines(l)) handle(e)
    for (const t of timers) clearTimeout(t)
    timers.clear()
    // Exit without a result: an interrupt/abort/timeout already settled; otherwise the stream just ended.
    finish(interrupted ? 'aborted' : 'done')
  })

  hardTimer = setTimeout(() => {
    // Waiting on `result` after the final text is governed by RESULT_WAIT_MS, not the hard cap (R32);
    // should the run resume top-level work after all, the passed cap ends it then.
    if (settled) return
    if (awaitingResult) {
      hardExpired = true
      return
    }
    stop()
    finish('timeout')
  }, o.hardMs)
  if (o.signal) {
    if (o.signal.aborted) onAbort()
    else o.signal.addEventListener('abort', onAbort, { once: true })
  }

  return {
    done,
    interrupt() {
      interrupted = true
      if (!settled) stop()
    },
    hold() {
      holds++
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = null
    },
    release() {
      if (holds === 0) return
      holds--
      if (holds === 0) armIdle()
    },
    signal: signalGroup,
    exited: exitedP,
  }
}
