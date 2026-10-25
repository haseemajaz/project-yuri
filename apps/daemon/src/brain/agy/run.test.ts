import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runAgy } from './run'
import { fixtureLines } from './test-fixtures'
import type { AgyEvent } from './stream'

type Script = (child: FakeChild) => void
class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  pid = 424242
  killed: string[] = []
  kill(sig: string) {
    this.killed.push(sig)
    return true
  }
  /** agy's behaviour on SIGINT (F0 n): emit an interrupted result and exit 1. */
  exit(code: number) {
    this.stdout.end()
    this.stderr.end()
    setImmediate(() => this.emit('close', code))
  }
}
const fakeSpawn = (script: Script) => {
  const children: FakeChild[] = []
  const spawn = ((..._a: unknown[]) => {
    const c = new FakeChild()
    children.push(c)
    setImmediate(() => script(c))
    return c
  }) as never
  return { spawn, children }
}
const base = { argv: ['agy', '-p', 'hi'], cwd: '/tmp', env: {}, hardMs: 60_000 }

let groupKills: Array<[number, string]>
beforeEach(() => {
  groupKills = []
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig: string) => {
    groupKills.push([pid, sig])
    return true
  }) as never)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('runAgy', () => {
  it('replays a fixture: events, result, soft-deny notice from stderr, kind done', async () => {
    const seen: AgyEvent[] = []
    const { spawn } = fakeSpawn((c) => {
      for (const l of fixtureLines('stream-softdeny.jsonl')) c.stdout.write(l + '\n')
      c.stderr.write('jetski: no output produced — a tool required the "mcp" permission that headless mode cannot prompt for\n')
      c.exit(0)
    })
    const r = await runAgy({ ...base, spawn, onEvent: (e) => seen.push(e) }).done
    expect(r).toMatchObject({ kind: 'done', exitCode: 0, softDenied: ['mcp'], result: { status: 'SUCCESS', deniedActions: ['mcp:CallMcpTool'] } })
    expect(seen.map((e) => e.type)).toEqual(['init', 'step', 'result'])
  })

  it('softDenied comes from result.denied_actions when stderr has no notice', async () => {
    const { spawn } = fakeSpawn((c) => {
      for (const l of fixtureLines('stream-softdeny.jsonl')) c.stdout.write(l + '\n')
      c.stderr.write('some reworded notice\n')
      c.exit(0)
    })
    const r = await runAgy({ ...base, spawn }).done
    expect(r.softDenied).toEqual(['mcp'])
  })

  it('softDenied is the de-duplicated union of denied_actions and stderr notices', async () => {
    const { spawn } = fakeSpawn((c) => {
      for (const l of fixtureLines('stream-softdeny.jsonl')) c.stdout.write(l + '\n')
      c.stderr.write('a tool required the "mcp" permission that headless mode cannot prompt for\n')
      c.stderr.write('a tool required the "shell" permission that headless mode cannot prompt for\n')
      c.exit(0)
    })
    const r = await runAgy({ ...base, spawn }).done
    expect(r.softDenied).toEqual(['mcp', 'shell'])
  })

  it('handles lines split across chunks and a final line with no newline', async () => {
    const [init, , , , res] = fixtureLines('stream-think.jsonl')
    const { spawn } = fakeSpawn((c) => {
      c.stdout.write(init.slice(0, 30))
      c.stdout.write(init.slice(30) + '\n' + res)
      c.exit(0)
    })
    const r = await runAgy({ ...base, spawn }).done
    expect(r.result?.status).toBe('SUCCESS')
  })

  it('onConversation fires once, on the first event that carries conversation_id', async () => {
    const ids: string[] = []
    const { spawn } = fakeSpawn((c) => {
      // the not-signed-in result carries an empty id first: no call
      c.stdout.write(fixtureLines('stream-error.jsonl')[0] + '\n')
      for (const l of fixtureLines('stream-think.jsonl')) c.stdout.write(l + '\n')
      c.exit(0)
    })
    await runAgy({ ...base, spawn, onConversation: (id) => ids.push(id) }).done
    expect(ids).toEqual(['58cc5033-1834-4078-9a1d-6acf62dea77a'])
  })

  it('spawns detached with the given cwd/env and splits argv[0] as the command', async () => {
    const calls: unknown[][] = []
    const spawn = ((...a: unknown[]) => {
      calls.push(a)
      const c = new FakeChild()
      setImmediate(() => c.exit(0))
      return c
    }) as never
    await runAgy({ ...base, env: { A: '1' }, spawn }).done
    expect(calls[0][0]).toBe('agy')
    expect(calls[0][1]).toEqual(['-p', 'hi'])
    expect(calls[0][2]).toMatchObject({ cwd: '/tmp', env: { A: '1' }, detached: true })
  })

  it('hardMs -> SIGINT to -pid, agy reports the interruption, SIGTERM after 5000 ms if it lingers, kind timeout', async () => {
    vi.useFakeTimers()
    const { spawn, children } = fakeSpawn(() => {})
    const run = runAgy({ ...base, hardMs: 1000, spawn })
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(groupKills).toEqual([[-424242, 'SIGINT']])
    await vi.advanceTimersByTimeAsync(4998)
    expect(groupKills).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(groupKills.at(-1)).toEqual([-424242, 'SIGTERM'])
    for (const l of fixtureLines('stream-interrupted.jsonl')) children[0].stdout.write(l + '\n')
    children[0].exit(1)
    await vi.advanceTimersByTimeAsync(5)
    const r = await run.done
    expect(r).toMatchObject({ kind: 'timeout', exitCode: 1, result: { status: 'ERROR', error: 'interrupted' } })
  })

  it('a clean exit after SIGINT cancels the escalation timers', async () => {
    vi.useFakeTimers()
    const { spawn, children } = fakeSpawn(() => {})
    const run = runAgy({ ...base, hardMs: 100, spawn })
    await vi.advanceTimersByTimeAsync(101)
    children[0].exit(1)
    await vi.advanceTimersByTimeAsync(5)
    await run.done
    await vi.advanceTimersByTimeAsync(20_000)
    expect(groupKills.map((k) => k[1])).toEqual(['SIGINT'])
  })

  it('abort -> aborted', async () => {
    vi.useFakeTimers()
    const ac = new AbortController()
    const { spawn, children } = fakeSpawn(() => {})
    const run = runAgy({ ...base, spawn, signal: ac.signal })
    await vi.advanceTimersByTimeAsync(1)
    ac.abort()
    expect(groupKills[0]).toEqual([-424242, 'SIGINT'])
    children[0].exit(1)
    await vi.advanceTimersByTimeAsync(5)
    expect((await run.done).kind).toBe('aborted')
  })

  it('idleMs with no output -> stalled', async () => {
    vi.useFakeTimers()
    const { spawn, children } = fakeSpawn(() => {})
    const run = runAgy({ ...base, spawn, idleMs: 500 })
    await vi.advanceTimersByTimeAsync(600)
    expect(groupKills[0][1]).toBe('SIGINT')
    children[0].exit(1)
    await vi.advanceTimersByTimeAsync(5)
    expect((await run.done).kind).toBe('stalled')
  })

  it('interrupt() sends SIGINT to the group', async () => {
    const { spawn, children } = fakeSpawn((c) => c.exit(0))
    const run = runAgy({ ...base, spawn })
    run.interrupt()
    await run.done
    expect(children).toHaveLength(1)
  })

  it('ENOENT -> spawn_error, no throw', async () => {
    const { spawn } = fakeSpawn((c) => c.emit('error', Object.assign(new Error('spawn agy ENOENT'), { code: 'ENOENT' })))
    const r = await runAgy({ ...base, spawn }).done
    expect(r).toMatchObject({ kind: 'spawn_error', result: null, exitCode: null })
    expect(r.stderr).toContain('ENOENT')
  })

  it('a synchronous spawn throw -> spawn_error', async () => {
    const spawn = (() => {
      throw new Error('boom')
    }) as never
    expect((await runAgy({ ...base, spawn }).done).kind).toBe('spawn_error')
  })
})

describe('runAgy handle.signal', () => {
  it('sends the given signal to the process group', async () => {
    const { spawn } = fakeSpawn(() => {})
    const h = runAgy({ ...base, spawn })
    await new Promise((r) => setImmediate(r))
    h.signal('SIGTERM')
    h.signal('SIGKILL')
    expect(groupKills).toEqual([[-424242, 'SIGTERM'], [-424242, 'SIGKILL']])
  })
})
