// Runs one `agy -p` process and streams its events. Spawn hygiene per the playbook: detached,
// kill the process group, always .on('error'). Exit code alone never means success; the caller
// reads `result.status`.
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { LineSplitter } from '../../job-progress'
import { parseAgyLine, softDenials, type AgyEvent, type AgyResultEvent } from './stream'

export interface AgyRunOptions {
  /** `argv[0]` is the executable (the pinned/located agy), the rest its arguments. */
  argv: string[]
  cwd: string
  env: Record<string, string>
  hardMs: number
  /** Kill a run that emits nothing for this long. Off when omitted. */
  idleMs?: number
  signal?: AbortSignal
  onEvent?(e: AgyEvent): void
  onConversation?(id: string): void
  spawn?: typeof nodeSpawn
}

export interface AgyRunResult {
  kind: 'done' | 'timeout' | 'stalled' | 'aborted' | 'spawn_error'
  result: AgyResultEvent | null
  exitCode: number | null
  stderr: string
  softDenied: string[]
}

/**
 * Soft-denied tools: the union of `result.denied_actions` and stderr notices, de-duplicated.
 * Convention: the bare permission/action name (`mcp`, `shell`), the form stderr uses; a structured
 * `mcp:CallMcpTool` is reduced to its action part. Either source alone suffices, so a reworded
 * stderr notice in a later agy cannot hide a denial.
 */
function softDenied(result: AgyResultEvent | null, stderr: string): string[] {
  const fromResult = (result?.deniedActions ?? []).map((d) => d.split(':')[0]).filter(Boolean)
  return [...new Set([...fromResult, ...softDenials(stderr)])]
}

export const SIGTERM_AFTER_MS = 5000
const SIGKILL_AFTER_MS = 5000
const STDERR_CAP = 64 * 1024

export interface AgyRunHandle {
  done: Promise<AgyRunResult>
  /** SIGINT to the group: agy ends the turn and still emits a result. */
  interrupt(): void
  /** Any signal to the group (daemon shutdown escalates with it: its own timers die with the daemon). */
  signal(sig: NodeJS.Signals): void
}

export function runAgy(o: AgyRunOptions): AgyRunHandle {
  const spawnFn = o.spawn ?? nodeSpawn
  let child: ChildProcess | null = null
  let reason: 'timeout' | 'stalled' | 'aborted' | null = null
  let stopped = false
  const timers: ReturnType<typeof setTimeout>[] = []

  const signalGroup = (sig: NodeJS.Signals): void => {
    if (!child) return
    try {
      if (child.pid) process.kill(-child.pid, sig)
      else child.kill(sig)
    } catch {
      try {
        child.kill(sig)
      } catch {
        /* already gone */
      }
    }
  }

  /** SIGINT (agy finishes with a result), SIGTERM if it lingers, SIGKILL as a last resort. */
  const stop = (why: 'timeout' | 'stalled' | 'aborted'): void => {
    if (stopped) return
    stopped = true
    reason = why
    signalGroup('SIGINT')
    timers.push(setTimeout(() => signalGroup('SIGTERM'), SIGTERM_AFTER_MS))
    timers.push(setTimeout(() => signalGroup('SIGKILL'), SIGTERM_AFTER_MS + SIGKILL_AFTER_MS))
  }

  const done = new Promise<AgyRunResult>((resolve) => {
    let stderr = ''
    let result: AgyResultEvent | null = null
    let conversationSeen = false
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const [cmd, ...args] = o.argv

    const finish = (kind: AgyRunResult['kind'], exitCode: number | null): void => {
      if (settled) return
      settled = true
      timers.forEach(clearTimeout)
      if (idleTimer) clearTimeout(idleTimer)
      o.signal?.removeEventListener('abort', onAbort)
      resolve({ kind, result, exitCode, stderr, softDenied: softDenied(result, stderr) })
    }
    const onAbort = (): void => stop('aborted')
    const bumpIdle = (): void => {
      if (!o.idleMs) return
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => stop('stalled'), o.idleMs)
    }

    try {
      child = spawnFn(cmd, args, { cwd: o.cwd, env: o.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      finish('spawn_error', null)
      return
    }
    child.on('error', (err) => {
      if (!stderr) stderr = String((err as NodeJS.ErrnoException).code ?? err.message)
      finish('spawn_error', null)
    })

    const handle = (line: string): void => {
      const e = parseAgyLine(line)
      if (!e) return
      if (e.type === 'result') result = e
      if (!conversationSeen) {
        const id = e.conversationId
        if (id) {
          conversationSeen = true
          o.onConversation?.(id)
        }
      }
      o.onEvent?.(e)
    }

    const split = new LineSplitter()
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      bumpIdle()
      for (const l of split.push(chunk)) handle(l)
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      bumpIdle()
      if (stderr.length < STDERR_CAP) stderr += chunk
    })
    child.on('close', (code) => {
      for (const l of split.flush()) handle(l)
      finish(reason ?? 'done', code)
    })

    if (o.signal?.aborted) onAbort()
    else o.signal?.addEventListener('abort', onAbort, { once: true })
    timers.push(setTimeout(() => stop('timeout'), o.hardMs))
    bumpIdle()
  })

  return { done, interrupt: () => signalGroup('SIGINT'), signal: (sig) => signalGroup(sig) }
}
