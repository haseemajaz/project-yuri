import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runClaude, type ClaudeRunOptions } from './run'

const lines = (name: string): string[] =>
  readFileSync(join(__dirname, '__fixtures__', name), 'utf8').split('\n').filter(Boolean)

/** The init / assistant / result lines of a fixture, in order (skipping hook and housekeeping lines). */
const core = (name: string): string[] =>
  lines(name).filter((l) => /"type":"(assistant|result)"|"subtype":"init"/.test(l) && !l.includes('rate_limit'))

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  pid = 4242
  kill = vi.fn()
  emitLines(ls: string[]) {
    this.stdout.write(ls.map((l) => l + '\n').join(''))
  }
  exit(code: number | null = 0) {
    this.stdout.end()
    this.emit('close', code)
  }
}

let child: FakeChild
let killed: Array<[number, string]>
let spawned: Array<{ cmd: string; args: string[]; opts: any }>
const make = (extra: Partial<ClaudeRunOptions> = {}) =>
  runClaude({
    argv: ['claude', '-p', 'hi'],
    cwd: '/tmp/x',
    env: { A: '1' },
    hardMs: 600_000,
    spawn: ((cmd: string, args: string[], opts: any) => {
      spawned.push({ cmd, args, opts })
      return child
    }) as any,
    ...extra,
  })
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  child = new FakeChild()
  killed = []
  spawned = []
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig: string) => {
    killed.push([pid, sig])
    return true
  }) as any)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('runClaude', () => {
  it('spawns detached with argv split, cwd and env', async () => {
    make()
    expect(spawned[0]).toMatchObject({ cmd: 'claude', args: ['-p', 'hi'] })
    expect(spawned[0].opts).toMatchObject({ cwd: '/tmp/x', env: { A: '1' }, detached: true })
  })

  it('replays stream-think.jsonl: events in order, done at result, SIGTERM the group 5 s later if alive', async () => {
    const seen: string[] = []
    const run = make({ onEvent: (e) => seen.push(e.type) })
    child.emitLines(lines('stream-think.jsonl'))
    const r = await run.done
    expect(r.kind).toBe('done')
    expect(r.result?.ok).toBe(true)
    expect(r.result?.usage).not.toBeNull()
    expect(seen).toEqual(['init', 'assistant', 'result'])
    expect(killed).toEqual([])
    await tick(4999)
    expect(killed).toEqual([])
    await tick(1)
    expect(killed).toEqual([[-4242, 'SIGTERM']])
  })

  it('no kill after result when the process exits by itself', async () => {
    const run = make()
    child.emitLines(core('stream-think.jsonl'))
    await run.done
    child.exit(0)
    await tick(10_000)
    expect(killed).toEqual([])
  })

  it('a not-logged-in stream returns the failing result and exit code', async () => {
    const run = make()
    child.stderr.write('some stderr')
    child.emitLines(lines('stream-error.jsonl'))
    child.exit(1)
    const r = await run.done
    expect(r.kind).toBe('done')
    expect(r.result?.ok).toBe(false)
    expect(r.exitCode).toBeNull() // resolved at `result`, before the process exited
    expect(r.stderr).toBe('some stderr')
  })

  it('hardMs → SIGINT to -pid, SIGTERM 5000 ms later if alive, kind timeout', async () => {
    const run = make({ hardMs: 1000 })
    await tick(999)
    expect(killed).toEqual([])
    await tick(1)
    expect((await run.done).kind).toBe('timeout')
    expect(killed).toEqual([[-4242, 'SIGINT']])
    await tick(4999)
    expect(killed).toHaveLength(1)
    await tick(1)
    expect(killed).toEqual([
      [-4242, 'SIGINT'],
      [-4242, 'SIGTERM'],
    ])
  })

  it('no SIGTERM when the group exited after SIGINT', async () => {
    const run = make({ hardMs: 1000 })
    await tick(1000)
    child.exit(130)
    expect((await run.done).kind).toBe('timeout')
    await tick(10_000)
    expect(killed).toEqual([[-4242, 'SIGINT']])
  })

  it('idle cap counts only after the first assistant event', async () => {
    const run = make({ idleMs: 1000 })
    child.emitLines([lines('stream-tool.jsonl').find((l) => l.includes('"subtype":"init"'))!])
    await tick(30_000) // the v2-style long silence before the first chunk
    expect(killed).toEqual([])
    const toolUse = lines('stream-tool.jsonl').find((l) => l.includes('"tool_use"') && l.includes('"type":"assistant"'))!
    child.emitLines([toolUse])
    await tick(999)
    expect(killed).toEqual([])
    await tick(1)
    expect((await run.done).kind).toBe('stalled')
    expect(killed[0]).toEqual([-4242, 'SIGINT'])
  })

  it('idle is reset by each event', async () => {
    const run = make({ idleMs: 1000 })
    const evs = lines('stream-deny.jsonl')
    child.emitLines([evs[1]])
    await tick(900)
    child.emitLines([evs[2]])
    await tick(900)
    expect(killed).toEqual([])
    await tick(100)
    expect((await run.done).kind).toBe('stalled')
  })

  it('idle is suspended while waiting for result after a final text; then done with null result after 180 s (R32)', async () => {
    const run = make({ idleMs: 1000 })
    child.emitLines(core('stream-think.jsonl').slice(0, 2)) // init + final assistant text, no result
    await tick(179_000)
    expect(killed).toEqual([])
    let settled = false
    void run.done.then(() => (settled = true))
    await tick(0)
    expect(settled).toBe(false)
    await tick(1000)
    const r = await run.done
    expect(r).toMatchObject({ kind: 'done', result: null })
    expect(killed[0]).toEqual([-4242, 'SIGINT'])
  })

  it('a late result inside the wait window wins', async () => {
    const run = make({ idleMs: 1000 })
    child.emitLines(core('stream-think.jsonl').slice(0, 2))
    await tick(40_000)
    child.emitLines(core('stream-think.jsonl').slice(2))
    const r = await run.done
    expect(r.kind).toBe('done')
    expect(r.result?.ok).toBe(true)
    expect(killed).toEqual([])
  })

  it("a sub-agent's final text does not count as the top-level final text (synthetic)", async () => {
    const run = make({ idleMs: 1000 })
    const evs = lines('stream-subagent.jsonl')
    child.emitLines(evs.slice(0, 5)) // up to the sub-agent's own text
    await tick(1000)
    expect((await run.done).kind).toBe('stalled')
  })

  it("a sub-agent's tool_result after the final text still waits for result", async () => {
    const run = make({ idleMs: 1000 })
    child.emitLines(core('stream-think.jsonl').slice(0, 2))
    child.emitLines([
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', is_error: false, content: '' }] },
        parent_tool_use_id: 'toolu_agent1',
      }),
    ])
    await tick(90_000)
    expect(killed).toEqual([]) // idle still suspended, 180 s wait still armed
    await tick(90_000)
    expect(await run.done).toMatchObject({ kind: 'done', result: null })
  })

  it('a two-tool_result line delivers both events', async () => {
    const seen: string[] = []
    make({ onEvent: (e) => e.type === 'tool_result' && seen.push(e.id) })
    child.emitLines([
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'a', content: '' },
            { type: 'tool_result', tool_use_id: 'b', content: '' },
          ],
        },
      }),
    ])
    expect(seen).toEqual(['a', 'b'])
  })

  it('abort → kind aborted', async () => {
    const ac = new AbortController()
    const run = make({ signal: ac.signal })
    ac.abort()
    expect((await run.done).kind).toBe('aborted')
    expect(killed).toEqual([[-4242, 'SIGINT']])
    await tick(5000)
    expect(killed[1]).toEqual([-4242, 'SIGTERM'])
  })

  it('an already-aborted signal aborts at once', async () => {
    const ac = new AbortController()
    ac.abort()
    expect((await make({ signal: ac.signal }).done).kind).toBe('aborted')
  })

  it('interrupt() sends SIGINT and the error_during_execution result is delivered (synthetic)', async () => {
    const run = make()
    child.emitLines(lines('stream-sigint.jsonl').slice(0, 2))
    run.interrupt()
    expect(killed).toEqual([[-4242, 'SIGINT']])
    child.emitLines(lines('stream-sigint.jsonl').slice(2))
    child.exit(0)
    const r = await run.done
    expect(r.kind).toBe('done')
    expect(r.result?.subtype).toBe('error_during_execution')
  })

  it('interrupt() with no result before exit → aborted', async () => {
    const run = make()
    run.interrupt()
    child.exit(130)
    expect((await run.done).kind).toBe('aborted')
  })

  it('ENOENT → kind spawn_error, no throw', async () => {
    const run = make()
    child.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }))
    const r = await run.done
    expect(r).toMatchObject({ kind: 'spawn_error', result: null, exitCode: null })
  })

  it('a spawn that throws synchronously → spawn_error', async () => {
    const run = make({
      spawn: (() => {
        throw new Error('boom')
      }) as any,
    })
    expect((await run.done).kind).toBe('spawn_error')
  })

  it('non-JSON stdout is ignored and a line split across chunks is joined', async () => {
    const seen: string[] = []
    const run = make({ onEvent: (e) => seen.push(e.type) })
    const [init, asst, res] = core('stream-think.jsonl')
    child.stdout.write('not json at all\n')
    child.stdout.write(init.slice(0, 50))
    child.stdout.write(init.slice(50) + '\n' + asst + '\n')
    child.stdout.write(res) // no trailing newline: flushed on close
    child.exit(0)
    const r = await run.done
    expect(seen).toEqual(['init', 'assistant', 'result'])
    expect(r.result?.ok).toBe(true)
  })

  it('exit with no result and no interrupt → done with null result and the exit code', async () => {
    const run = make()
    child.exit(2)
    expect(await run.done).toMatchObject({ kind: 'done', result: null, exitCode: 2 })
  })

  // ── R33: waiting on the user ──

  it('hold() suspends the idle cap (a card held 120 s does not stall); release() re-arms it', async () => {
    const run = make({ idleMs: 35_000 })
    child.emitLines(core('stream-tool.jsonl').slice(0, 2)) // init + an assistant turn with a tool_use
    run.hold()
    await tick(120_000)
    let settled = false
    void run.done.then(() => (settled = true))
    await tick(0)
    expect(settled).toBe(false)
    expect(killed).toEqual([])
    run.release()
    await tick(34_999)
    expect(settled).toBe(false)
    await tick(1)
    expect((await run.done).kind).toBe('stalled')
  })

  it('holds are counted: the cap re-arms only when every hold is released', async () => {
    const run = make({ idleMs: 1000 })
    child.emitLines(core('stream-tool.jsonl').slice(0, 2))
    run.hold()
    run.hold()
    run.release()
    await tick(5000)
    let settled = false
    void run.done.then(() => (settled = true))
    await tick(0)
    expect(settled).toBe(false)
    run.release()
    run.release() // an extra release never goes below zero
    await tick(1000)
    expect((await run.done).kind).toBe('stalled')
  })

  // ── R32: the answer before a late result ──

  it('onAnswerReady fires 5 s after a final text with no result; done keeps waiting for the result', async () => {
    const answers: string[] = []
    const run = make({ idleMs: 1000, onAnswerReady: (t) => answers.push(t) })
    const [init, text, result] = core('stream-think.jsonl')
    child.emitLines([init!, text!])
    await tick(4999)
    expect(answers).toEqual([])
    await tick(1)
    expect(answers).toHaveLength(1)
    expect(answers[0]!.length).toBeGreaterThan(0)
    await tick(115_000) // 120 s after the text
    child.emitLines([result!])
    const r = await run.done
    expect(r.result?.ok).toBe(true)
    expect(r.result?.usage).not.toBeNull()
    expect(answers).toHaveLength(1)
  })

  it('no onAnswerReady when the result comes within 5 s', async () => {
    const answers: string[] = []
    const run = make({ onAnswerReady: (t) => answers.push(t) })
    const ls = core('stream-think.jsonl')
    child.emitLines(ls.slice(0, 2))
    await tick(3000)
    child.emitLines(ls.slice(2))
    await run.done
    await tick(10_000)
    expect(answers).toEqual([])
  })

  it('the hard cap does not cut the wait for result after a final text', async () => {
    const run = make({ hardMs: 10_000 })
    child.emitLines(core('stream-think.jsonl').slice(0, 2))
    await tick(60_000)
    let settled = false
    void run.done.then(() => (settled = true))
    await tick(0)
    expect(settled).toBe(false)
    await tick(120_000)
    expect(await run.done).toMatchObject({ kind: 'done', result: null })
  })

  it('signal() reaches the group; exited resolves on close', async () => {
    const run = make()
    let exited = false
    void run.exited.then(() => (exited = true))
    run.signal('SIGTERM')
    expect(killed).toEqual([[-4242, 'SIGTERM']])
    await tick(0)
    expect(exited).toBe(false)
    child.exit(143)
    await tick(0)
    expect(exited).toBe(true)
    run.signal('SIGKILL') // after exit: nothing
    expect(killed).toHaveLength(1)
  })

  it('a hard cap that passed during the result wait ends the run as timeout once top-level work resumes', async () => {
    const run = make({ hardMs: 10_000 })
    const ls = core('stream-think.jsonl')
    child.emitLines(ls.slice(0, 2)) // final text: waiting on result
    await tick(20_000) // the hard cap passes during the wait
    let settled = false
    void run.done.then(() => (settled = true))
    await tick(0)
    expect(settled).toBe(false)
    // A Stop hook blocked and Claude carries on: a top-level tool_result.
    child.emitLines([
      JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', is_error: false, content: '' }] } }),
    ])
    const r = await run.done
    expect(r.kind).toBe('timeout')
    expect(killed[0]).toEqual([-4242, 'SIGINT'])
  })
})

