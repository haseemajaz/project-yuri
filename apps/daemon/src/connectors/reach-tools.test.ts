import { describe, it, expect, vi } from 'vitest'
import { REACH_TOOLS, ReachLimiter, isReachTool, callReachTool, type ReachDeps } from './reach-tools'

const mk = (o: Partial<ReachDeps> = {}) => {
  const deps: ReachDeps = {
    ask: vi.fn(async () => 'blue'),
    remember: vi.fn(async () => ({ ok: true as const, memory: {} })),
    notify: vi.fn(),
    record: vi.fn(),
    ...o,
  }
  return deps
}

describe('reach tools', () => {
  it('declares the three tools', () => {
    expect(REACH_TOOLS.map((t) => t.name)).toEqual(['yuri_notify', 'yuri_ask_user', 'yuri_remember'])
    expect(isReachTool('yuri_ask_user')).toBe(true)
    expect(isReachTool('use_connected_tool')).toBe(false)
  })

  it('yuri_notify notifies, records and returns ok', async () => {
    const d = mk()
    const r = await callReachTool('yuri_notify', { message: 'build done' }, 'Claude Code (yours)', d)
    expect(JSON.parse(r.text)).toEqual({ ok: true })
    expect(r.isError).toBe(false)
    expect(d.notify).toHaveBeenCalledWith('Claude Code', 'build done')
    expect(d.record).toHaveBeenCalledWith('Claude Code', 'build done')
  })
  it('yuri_notify needs a message', async () => {
    const d = mk()
    const r = await callReachTool('yuri_notify', { message: '  ' }, 'OpenCode (yours)', d)
    expect(r.isError).toBe(true)
    expect(d.notify).not.toHaveBeenCalled()
  })

  it('yuri_ask_user returns the answer', async () => {
    const d = mk()
    const r = await callReachTool('yuri_ask_user', { question: 'color?' }, 'OpenCode (yours)', d)
    expect(JSON.parse(r.text)).toEqual({ answer: 'blue' })
    expect(d.ask).toHaveBeenCalledWith('OpenCode', 'color?', undefined)
  })
  it('yuri_ask_user reports no answer', async () => {
    const d = mk({ ask: vi.fn(async () => null) })
    const r = await callReachTool('yuri_ask_user', { question: 'color?' }, 'OpenCode (yours)', d)
    expect(JSON.parse(r.text)).toEqual({ answer: null, reason: 'no answer' })
    expect(r.isError).toBe(false)
  })
  it('yuri_ask_user needs a question', async () => {
    const d = mk()
    expect((await callReachTool('yuri_ask_user', {}, 'OpenCode (yours)', d)).isError).toBe(true)
    expect(d.ask).not.toHaveBeenCalled()
  })

  it('yuri_remember saves through the shared path', async () => {
    const d = mk()
    const r = await callReachTool('yuri_remember', { content: 'uses pnpm', type: 'fact' }, 'Claude Code (yours)', d)
    expect(r.isError).toBe(false)
    expect(JSON.parse(r.text)).toEqual({ ok: true })
    expect(d.remember).toHaveBeenCalledWith('uses pnpm (via Claude Code)', 'Claude Code: uses pnpm', 'fact')
  })
  it('yuri_remember returns the guard refusal text', async () => {
    const d = mk({ remember: vi.fn(async () => ({ ok: false as const, error: 'use create_routine' })) })
    const r = await callReachTool('yuri_remember', { content: 'every day at 9 check mail', type: 'task' }, 'Claude Code (yours)', d)
    expect(r.text).toBe('use create_routine')
    expect(r.isError).toBe(true)
  })
  it('yuri_remember rejects a bad type', async () => {
    const d = mk()
    const r = await callReachTool('yuri_remember', { content: 'x', type: 'job' }, 'Claude Code (yours)', d)
    expect(r.isError).toBe(true)
    expect(d.remember).not.toHaveBeenCalled()
  })
})

describe('rate caps (one looping agent must not flood the user)', () => {
  const MIN = 60_000
  it('yuri_notify: 10 per 10 minutes per agent, then a polite refusal; other agents are separate', async () => {
    let t = 0
    const d = mk({ limits: new ReachLimiter(() => t) })
    for (let i = 0; i < 10; i++) expect((await callReachTool('yuri_notify', { message: `m${i}` }, 'Claude Code (yours)', d)).isError).toBe(false)
    const over = await callReachTool('yuri_notify', { message: 'm11' }, 'Claude Code (yours)', d)
    expect(over.isError).toBe(true)
    expect(over.text).toMatch(/too many notifications/i)
    expect(d.notify).toHaveBeenCalledTimes(10)
    expect((await callReachTool('yuri_notify', { message: 'x' }, 'OpenCode (yours)', d)).isError).toBe(false)
    t += 10 * MIN + 1
    expect((await callReachTool('yuri_notify', { message: 'later' }, 'Claude Code (yours)', d)).isError).toBe(false)
  })
  it('yuri_ask_user: one open question per agent at a time', async () => {
    let release!: (a: string | null) => void
    const d = mk({ ask: vi.fn(() => new Promise<string | null>((r) => { release = r })), limits: new ReachLimiter(() => 0) })
    const first = callReachTool('yuri_ask_user', { question: 'a?' }, 'Claude Code (yours)', d)
    const second = await callReachTool('yuri_ask_user', { question: 'b?' }, 'Claude Code (yours)', d)
    expect(second.isError).toBe(true)
    expect(second.text).toMatch(/already waiting/i)
    expect(d.ask).toHaveBeenCalledTimes(1)
    release('yes')
    expect(JSON.parse((await first).text)).toEqual({ answer: 'yes' })
    // answered: the next one may go
    const third = callReachTool('yuri_ask_user', { question: 'c?' }, 'Claude Code (yours)', d)
    release(null)
    expect((await third).isError).toBe(false)
  })
  it('yuri_ask_user: 5 per 10 minutes per agent', async () => {
    let t = 0
    const d = mk({ limits: new ReachLimiter(() => t) })
    for (let i = 0; i < 5; i++) expect((await callReachTool('yuri_ask_user', { question: `q${i}?` }, 'Claude Code (yours)', d)).isError).toBe(false)
    const over = await callReachTool('yuri_ask_user', { question: 'q6?' }, 'Claude Code (yours)', d)
    expect(over.isError).toBe(true)
    expect(over.text).toMatch(/several questions/i)
    expect(d.ask).toHaveBeenCalledTimes(5)
    t += 10 * MIN + 1
    expect((await callReachTool('yuri_ask_user', { question: 'q7?' }, 'Claude Code (yours)', d)).isError).toBe(false)
  })
  it('a throwing ask still frees the open slot', async () => {
    const d = mk({ ask: vi.fn(async () => { throw new Error('x') }), limits: new ReachLimiter(() => 0) })
    await expect(callReachTool('yuri_ask_user', { question: 'a?' }, 'Claude Code (yours)', d)).rejects.toThrow()
    d.ask = vi.fn(async () => 'ok')
    expect((await callReachTool('yuri_ask_user', { question: 'b?' }, 'Claude Code (yours)', d)).isError).toBe(false)
  })
})
