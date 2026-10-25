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
  spawn?: typeof nodeSpawn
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
/** How long to wait for `result` after a final assistant message before accepting the text without it. */
export const RESULT_WAIT_MS = 60_000
const STDERR_CAP = 16_000

export function runClaude(o: ClaudeRunOptions): { done: Promise<ClaudeRunResult>; interrupt(): void } {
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
    o.signal?.removeEventListener('abort', onAbort)
    // Only the post-kill timers stay alive; the rest are moot.
    resolveDone({ kind, result, exitCode, stderr })
  }
  const armIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    // Counts only after the first assistant event, and not while waiting on `result` after a final text.
    if (!o.idleMs || !sawAssistant || awaitingResult || settled) return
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
      }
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
    return { done, interrupt() {} }
  }
  const lines = new LineSplitter()
  child.stdout?.setEncoding?.('utf8')
  child.stdout?.on('data', (c: string | Buffer) => {
    for (const l of lines.push(String(c))) for (const e of parseClaudeLines(l)) handle(e)
  })
  child.stderr?.on('data', (c: string | Buffer) => {
    if (stderr.length < STDERR_CAP) stderr += String(c).slice(0, STDERR_CAP - stderr.length)
  })
  child.on('error', () => finish('spawn_error'))
  child.on('close', (code: number | null) => {
    exited = true
    exitCode = code
    for (const l of lines.flush()) for (const e of parseClaudeLines(l)) handle(e)
    for (const t of timers) clearTimeout(t)
    timers.clear()
    // Exit without a result: an interrupt/abort/timeout already settled; otherwise the stream just ended.
    finish(interrupted ? 'aborted' : 'done')
  })

  hardTimer = setTimeout(() => {
    if (settled) return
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
  }
}
