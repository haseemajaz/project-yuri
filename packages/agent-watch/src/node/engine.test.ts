import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { DEFAULT_NOTCH_SETTINGS, type NotchSettings } from '../settings.js'
import { bridgePath, hookSocketPath } from './paths.js'
import { bridgeScript } from './bridge.js'
import { AgentNotchBusy, startHookServer } from './hook-server.js'
import { createClaudeAdapter } from './adapters/claude.js'
import type { AgentAdapter, AgentEvent } from './adapters/types.js'
import { WatchEngine, type ResolvedHow, type WatchedRequest, type WatchOptions } from './engine.js'

let dir: string
let sock: string
let engines: WatchEngine[] = []

beforeEach(() => {
  // Not os.tmpdir(): macOS's sun_path is 104 bytes.
  dir = fs.mkdtempSync('/tmp/aw-')
  sock = path.join(dir, 'h.sock')
})
afterEach(async () => {
  for (const e of engines) await e.stop().catch(() => {})
  engines = []
  fs.rmSync(dir, { recursive: true, force: true })
})

// Engine holdSeconds is taken as given (no re-clamp), so tests pass 1 s directly.
const settings = (over: Partial<NotchSettings> = {}): NotchSettings => ({
  ...DEFAULT_NOTCH_SETTINGS,
  watch: { claude: true, opencode: true, antigravity: true, hermes: true },
  holdSeconds: 1,
  ...over,
})

async function startEngine(s: NotchSettings = settings(), opts: Partial<WatchOptions> = {}) {
  const e = new WatchEngine({ home: dir, socketPath: sock, ...opts })
  engines.push(e)
  const requests: WatchedRequest[] = []
  const resolved: [string, ResolvedHow][] = []
  e.on('request', (r) => requests.push(r))
  e.on('resolved', (id, how) => resolved.push([id, how]))
  await e.start(s)
  return { e, requests, resolved }
}

interface Res { status: number; body: string }
function post(agent: string, body: unknown, wait = '310'): { done: Promise<Res>; req: http.ClientRequest } {
  let req!: http.ClientRequest
  const done = new Promise<Res>((resolve, reject) => {
    req = http.request(
      { socketPath: sock, agent: false, method: 'POST', path: '/hook', headers: { 'X-Agent': agent, 'X-Wait': wait } },
      (res) => {
        let b = ''
        res.on('data', (c) => (b += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }))
      },
    )
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
  return { done, req }
}

async function until(cond: () => boolean, ms = 2000) {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 5))
  }
}

const claudePerm = (extra: Record<string, unknown> = {}) => ({
  session_id: 's1',
  cwd: '/tmp/proj',
  hook_event_name: 'PermissionRequest',
  tool_name: 'Bash',
  tool_input: { command: 'ls' },
  permission_suggestions: [],
  ...extra,
})
const ALLOW = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }
const ocAsk = { type: 'permission.asked', directory: '/tmp/oc', properties: { id: 'per_1', sessionID: 'ses_1', permission: 'bash', patterns: ['ls'], always: ['ls*'] } }
const ocReplied = { type: 'permission.replied', directory: '/tmp/oc', properties: { sessionID: 'ses_1', requestID: 'per_1', reply: 'once' } }

describe('WatchEngine · Claude', () => {
  it('no answer within holdSeconds → empty in ~1 s, resolved expired, no leaked ids', async () => {
    const { e, requests, resolved } = await startEngine()
    const t0 = Date.now()
    const { done } = post('claude', claudePerm())
    const res = await done
    const elapsed = Date.now() - t0
    expect(res).toEqual({ status: 200, body: '' })
    expect(elapsed).toBeGreaterThanOrEqual(900)
    expect(elapsed).toBeLessThan(2500)
    expect(requests).toHaveLength(1)
    expect(resolved).toEqual([[requests[0].id, 'expired']])
    expect(e.pending()).toEqual([])
    expect(e.sessions()[0].state).not.toBe('asks')
  })

  it('a request shows its row as asks at once; answer once → allow JSON, resolved once', async () => {
    const { e, requests, resolved } = await startEngine(settings({ holdSeconds: 30 }))
    let rowState: string | undefined
    e.on('request', () => (rowState = e.sessions().find((s) => s.id === 'claude:s1')?.state))
    const { done } = post('claude', claudePerm())
    await until(() => requests.length === 1)
    const r = requests[0]
    expect(rowState).toBe('asks')
    expect(r).toMatchObject({ agent: 'claude', sessionId: 's1', cwd: '/tmp/proj', kind: 'approval', title: 'Bash', detail: 'ls', canAnswer: true, canAlways: false })
    expect(r.id).toMatch(/^aw-[0-9a-f-]{36}$/)
    expect(e.pending().map((p) => p.id)).toEqual([r.id])
    expect(e.answer(r.id, { reply: 'once' })).toBe(true)
    expect(JSON.parse((await done).body)).toEqual(ALLOW)
    expect(resolved).toEqual([[r.id, 'once']])
    expect(e.answer(r.id, { reply: 'once' })).toBe(false)
    expect(e.pending()).toEqual([])
    expect(e.sessions()[0].state).not.toBe('asks')
  })

  it('always on a request with canAlways:false is treated as once', async () => {
    const { e, requests, resolved } = await startEngine(settings({ holdSeconds: 30 }))
    const { done } = post('claude', claudePerm())
    await until(() => requests.length === 1)
    expect(e.answer(requests[0].id, { reply: 'always' })).toBe(true)
    expect(JSON.parse((await done).body)).toEqual(ALLOW)
    expect(resolved).toEqual([[requests[0].id, 'once']])
  })

  it('always with suggestions → updatedPermissions, resolved always', async () => {
    const sugg = [{ type: 'addRules', rules: [{ toolName: 'Bash' }] }]
    const { e, requests, resolved } = await startEngine(settings({ holdSeconds: 30 }))
    const { done } = post('claude', claudePerm({ permission_suggestions: sugg }))
    await until(() => requests.length === 1)
    expect(requests[0].canAlways).toBe(true)
    expect(e.answer(requests[0].id, { reply: 'always' })).toBe(true)
    expect(JSON.parse((await done).body).hookSpecificOutput.decision).toEqual({ behavior: 'allow', updatedPermissions: sugg })
    expect(resolved).toEqual([[requests[0].id, 'always']])
  })

  it('a question answered → updatedInput with answers, resolved answered', async () => {
    const { e, requests, resolved } = await startEngine(settings({ holdSeconds: 30 }))
    const input = { questions: [{ question: 'Which?', header: 'Pick', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }
    const { done } = post('claude', { session_id: 's1', cwd: '/tmp/proj', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: input })
    await until(() => requests.length === 1)
    const r = requests[0]
    expect(r).toMatchObject({ kind: 'question', title: 'Which?', canAnswer: true, canAlways: false })
    expect(r.questions).toEqual([{ question: 'Which?', header: 'Pick', options: ['A', 'B'], multiSelect: false }])
    expect(e.answer(r.id, { reply: 'once' })).toBe(false) // wrong shape for a question; still pending
    expect(e.answer(r.id, { answers: { 'Which?': 'B' } })).toBe(true)
    expect(JSON.parse((await done).body).hookSpecificOutput.updatedInput).toEqual({ ...input, answers: { 'Which?': 'B' } })
    expect(resolved).toEqual([[r.id, 'answered']])
  })

  it('release → empty and expired; a later answer is false', async () => {
    const { e, requests, resolved } = await startEngine(settings({ holdSeconds: 30 }))
    const { done } = post('claude', claudePerm())
    await until(() => requests.length === 1)
    expect(e.answer(requests[0].id, { release: true })).toBe(true)
    expect((await done).body).toBe('')
    expect(resolved).toEqual([[requests[0].id, 'expired']])
    expect(e.answer(requests[0].id, { reply: 'once' })).toBe(false)
  })

  it('client abort mid-hold → expired', async () => {
    const { e, requests, resolved } = await startEngine(settings({ holdSeconds: 30 }))
    const { done, req } = post('claude', claudePerm())
    done.catch(() => {})
    await until(() => requests.length === 1)
    req.destroy()
    await until(() => resolved.length === 1)
    expect(resolved).toEqual([[requests[0].id, 'expired']])
    expect(e.pending()).toEqual([])
    expect(e.answer(requests[0].id, { reply: 'once' })).toBe(false)
  })

  it('the session ending while a request is held → held call ends empty, expired', async () => {
    const { e, requests, resolved } = await startEngine(settings({ holdSeconds: 30 }))
    const { done } = post('claude', claudePerm())
    await until(() => requests.length === 1)
    await post('claude', { session_id: 's1', cwd: '/tmp/proj', hook_event_name: 'SessionEnd' }, '5').done
    expect((await done).body).toBe('')
    expect(resolved).toEqual([[requests[0].id, 'expired']])
    expect(e.pending()).toEqual([])
    expect(e.sessions()[0].state).toBe('done')
  })

  it('watch flag off → empty response, no request, no session', async () => {
    const { e, requests } = await startEngine(settings({ watch: { claude: false, opencode: true, antigravity: true } }))
    const t0 = Date.now()
    expect(await post('claude', claudePerm()).done).toEqual({ status: 200, body: '' })
    expect(Date.now() - t0).toBeLessThan(500)
    expect(requests).toEqual([])
    expect(e.sessions()).toEqual([])
  })

  it('update() turning a watch off releases its held requests', async () => {
    const { e, requests, resolved } = await startEngine(settings({ holdSeconds: 30 }))
    const { done } = post('claude', claudePerm())
    await until(() => requests.length === 1)
    e.update(settings({ holdSeconds: 30, watch: { claude: false, opencode: true, antigravity: true } }))
    expect((await done).body).toBe('')
    expect(resolved).toEqual([[requests[0].id, 'expired']])
  })

  it('update() holdSeconds applies to the next request', async () => {
    const { e, requests } = await startEngine(settings({ holdSeconds: 30 }))
    e.update(settings({ holdSeconds: 1 }))
    const t0 = Date.now()
    expect((await post('claude', claudePerm()).done).body).toBe('')
    expect(Date.now() - t0).toBeLessThan(2500)
    expect(requests).toHaveLength(1)
  })

  it('a session event updates the registry and emits sessions; garbage gives empty', async () => {
    const { e } = await startEngine()
    const onSessions = vi.fn()
    e.on('sessions', onSessions)
    expect((await post('claude', { session_id: 's9', cwd: '/tmp/x', hook_event_name: 'UserPromptSubmit' }, '5').done).body).toBe('')
    expect(e.sessions()).toMatchObject([{ id: 'claude:s9', state: 'working' }])
    expect(onSessions).toHaveBeenCalled()
    expect((await post('claude', 'not an object', '5').done).body).toBe('')
  })

  it('refreshes readSessionInfo after replying, at most once per 5 s per session', async () => {
    let t = 1_000_000
    const real = createClaudeAdapter({ home: dir })
    const read = vi.fn(() => ({ model: 'claude-opus-x', updatedAt: 42 }))
    const claude: AgentAdapter = { ...real, readSessionInfo: read }
    const { e } = await startEngine(settings(), { adapters: { claude }, now: () => t })
    const ev = { session_id: 's1', cwd: '/tmp/proj', hook_event_name: 'UserPromptSubmit' }
    await post('claude', ev, '5').done
    await until(() => read.mock.calls.length === 1)
    expect(read).toHaveBeenCalledWith('s1', '/tmp/proj', dir)
    await until(() => e.sessions()[0].model === 'claude-opus-x')
    await post('claude', ev, '5').done
    t += 4_000
    await post('claude', ev, '5').done
    await new Promise((r) => setTimeout(r, 30))
    expect(read).toHaveBeenCalledTimes(1)
    t += 1_500
    await post('claude', ev, '5').done
    await until(() => read.mock.calls.length === 2)
  })

  it('a throwing readSessionInfo or parse never breaks the hook', async () => {
    const real = createClaudeAdapter({ home: dir })
    const claude: AgentAdapter = {
      ...real,
      readSessionInfo: () => { throw new Error('boom') },
    }
    const { e } = await startEngine(settings(), { adapters: { claude } })
    expect((await post('claude', { session_id: 's1', hook_event_name: 'Stop' }, '5').done).body).toBe('')
    const bad: AgentAdapter = { ...real, parse: () => { throw new Error('parse') } }
    e.update(settings())
    await e.stop()
    const { requests } = await startEngine(settings(), { adapters: { claude: bad } })
    expect((await post('claude', claudePerm()).done).body).toBe('')
    expect(requests).toEqual([])
  })
})

describe('WatchEngine · bridge refresh', () => {
  it('start() rewrites an out-of-date bridge on disk but does not create one', async () => {
    const file = bridgePath(dir)
    await startEngine()
    expect(fs.existsSync(file)).toBe(false)
    await engines.pop()!.stop()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '#!/bin/sh\n# old\n', { mode: 0o755 })
    await startEngine()
    expect(fs.readFileSync(file, 'utf8')).toBe(bridgeScript(hookSocketPath(dir)))
  })
})

describe('WatchEngine · fix round 1', () => {
  it('I1: answering synchronously from the request listener still ends the held call', async () => {
    const { e } = await startEngine(settings({ holdSeconds: 30 }))
    e.on('request', (r) => { e.answer(r.id, { reply: 'once' }) })
    const t0 = Date.now()
    const res = await post('claude', claudePerm(), '5').done
    expect(JSON.parse(res.body)).toEqual(ALLOW)
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(e.pending()).toEqual([])
  })

  it('M1: an external answer that never settles → expired after the cap, answering cleared', async () => {
    const { e, requests, resolved } = await startEngine(settings(), { externalAnswerMs: 50 })
    e.external('opencode', { kind: 'approval', sessionId: 'ses_x', at: 1, title: 't', canAnswer: true, canAlways: false, nativeId: 'n', raw: {} }, () => new Promise(() => {}))
    expect(e.answer(requests[0].id, { reply: 'once' })).toBe(true)
    await until(() => resolved.length === 1)
    expect(resolved).toEqual([[requests[0].id, 'expired']])
    expect(e.pending()).toEqual([])
  })

  // OpenCode's `permission.replied` for OUR answer can arrive before the reply call returns:
  // the in-flight answer settles the request, so the replied event must not expire it.
  it('M2: replied event while our external answer is in flight, answer succeeds → once', async () => {
    const { e, requests, resolved } = await startEngine()
    let done!: (v: boolean) => void
    e.external('opencode', { kind: 'approval', sessionId: 'ses_x', at: 1, title: 't', canAnswer: true, canAlways: false, nativeId: 'n', raw: {} }, () => new Promise<boolean>((r) => (done = r)))
    e.answer(requests[0].id, { reply: 'once' })
    e.external('opencode', { kind: 'resolved', nativeId: 'n' }, async () => true)
    done(true)
    await new Promise((r) => setTimeout(r, 20))
    expect(resolved).toEqual([[requests[0].id, 'once']])
  })

  it('M2: replied event while our external answer is in flight, answer fails → expired', async () => {
    const { e, requests, resolved } = await startEngine()
    let done!: (v: boolean) => void
    e.external('opencode', { kind: 'approval', sessionId: 'ses_x', at: 1, title: 't', canAnswer: true, canAlways: false, nativeId: 'n', raw: {} }, () => new Promise<boolean>((r) => (done = r)))
    e.answer(requests[0].id, { reply: 'once' })
    e.external('opencode', { kind: 'resolved', nativeId: 'n' }, async () => true)
    done(false)
    await new Promise((r) => setTimeout(r, 20))
    expect(resolved).toEqual([[requests[0].id, 'expired']])
  })

  it('M3: throttle bookkeeping does not grow without bound', async () => {
    let t = 1_000_000
    const { e } = await startEngine(settings(), { now: () => t })
    for (let i = 0; i < 100; i++) {
      await post('claude', { session_id: `s${i}`, cwd: '/tmp/x', hook_event_name: 'UserPromptSubmit' }, '5').done
    }
    t += 6000
    await post('claude', { session_id: 'last', cwd: '/tmp/x', hook_event_name: 'UserPromptSubmit' }, '5').done
    expect((e as unknown as { infoAt: Map<string, number> }).infoAt.size).toBeLessThan(5)
  })

  it('M4: a call arriving while stopping returns empty and creates nothing', async () => {
    const { e, requests } = await startEngine(settings({ holdSeconds: 30 }))
    const stopping = e.stop()
    e.external('opencode', { kind: 'approval', sessionId: 'z', at: 1, title: 't', canAnswer: true, canAlways: false, raw: {} }, async () => true)
    await stopping
    expect(requests).toEqual([])
    expect(e.pending()).toEqual([])
  })
})

describe('WatchEngine · OpenCode (Review Focus 3)', () => {
  it('held approval answered in the TUI → first POST empty, expired, late answer false', async () => {
    const { e, requests, resolved } = await startEngine()
    const held = post('opencode', ocAsk, '600')
    await until(() => requests.length === 1)
    const r = requests[0]
    expect(r).toMatchObject({ agent: 'opencode', sessionId: 'ses_1', cwd: '/tmp/oc', kind: 'approval', title: 'bash', detail: 'ls', canAlways: true })
    // holdSeconds (1 s) does not apply to OpenCode
    await new Promise((res) => setTimeout(res, 1200))
    expect(e.pending()).toHaveLength(1)
    expect((await post('opencode', ocReplied, '1').done).body).toBe('')
    expect((await held.done).body).toBe('')
    expect(resolved).toEqual([[r.id, 'expired']])
    expect(e.answer(r.id, { reply: 'once' })).toBe(false)
    expect(e.sessions()[0].state).not.toBe('asks')
  })

  it('held approval answered from the notch → {reply}, resolved', async () => {
    const { e, requests, resolved } = await startEngine()
    const held = post('opencode', ocAsk, '600')
    await until(() => requests.length === 1)
    expect(e.answer(requests[0].id, { reply: 'always' })).toBe(true)
    expect(JSON.parse((await held.done).body)).toEqual({ reply: 'always' })
    expect(resolved).toEqual([[requests[0].id, 'always']])
    // the plugin's own permission.replied that follows is a no-op
    await post('opencode', ocReplied, '1').done
    expect(resolved).toHaveLength(1)
  })
})

describe('WatchEngine · Antigravity', () => {
  it('agy events only update the registry and return empty at once', async () => {
    const { e, requests } = await startEngine()
    const res = await post('antigravity', { conversationId: 'c1', workspacePaths: ['/tmp/agy'], modelName: 'gemini-x', invocationNum: 1 }, '3').done
    expect(res.body).toBe('')
    expect(requests).toEqual([])
    expect(e.sessions()).toMatchObject([{ id: 'antigravity:c1', state: 'working', model: 'gemini-x' }])
  })
})

describe('WatchEngine · Antigravity approvals', () => {
  const agyAsk = { conversationId: 'c1', workspacePaths: ['/tmp/agy'], toolCall: { name: 'run_command', args: { CommandLine: 'ls -la' } } }
  it('run_command is held; once → auto_approve, reject → deny', async () => {
    const { e, requests, resolved } = await startEngine(settings({ holdSeconds: 30 }))
    const a = post('antigravity', agyAsk, '145')
    await until(() => requests.length === 1)
    expect(requests[0]).toMatchObject({ agent: 'antigravity', sessionId: 'c1', cwd: '/tmp/agy', kind: 'approval', title: 'run_command', detail: 'ls -la', canAnswer: true, canAlways: false })
    expect(e.answer(requests[0].id, { reply: 'always' })).toBe(true)
    expect(JSON.parse((await a.done).body)).toEqual({ decision: 'auto_approve' })
    const b = post('antigravity', agyAsk, '145')
    await until(() => requests.length === 2)
    expect(e.answer(requests[1].id, { reply: 'reject' })).toBe(true)
    expect(JSON.parse((await b.done).body)).toEqual({ decision: 'deny', reason: 'Denied from the notch.' })
    expect(resolved.map((r) => r[1])).toEqual(['once', 'reject'])
  })
  it('timeout → empty and expired; release → empty and expired', async () => {
    const { e, requests, resolved } = await startEngine()
    const t0 = Date.now()
    expect((await post('antigravity', agyAsk, '145').done).body).toBe('')
    expect(Date.now() - t0).toBeGreaterThanOrEqual(900)
    expect(resolved).toEqual([[requests[0].id, 'expired']])
    e.update(settings({ holdSeconds: 30 }))
    const c = post('antigravity', agyAsk, '145')
    await until(() => requests.length === 2)
    e.answer(requests[1].id, { release: true })
    expect((await c.done).body).toBe('')
    expect(resolved[1]).toEqual([requests[1].id, 'expired'])
  })
  it('client abort → expired', async () => {
    const { requests, resolved } = await startEngine(settings({ holdSeconds: 30 }))
    const c = post('antigravity', agyAsk, '145')
    c.done.catch(() => {})
    await until(() => requests.length === 1)
    c.req.destroy()
    await until(() => resolved.length === 1)
    expect(resolved[0][1]).toBe('expired')
  })
})

describe('WatchEngine · external (A3)', () => {
  const ext = (over: Partial<Extract<AgentEvent, { kind: 'approval' }>> = {}): AgentEvent => ({
    kind: 'approval', sessionId: 'ses_x', cwd: '/tmp/shared', at: 1, title: 'edit', detail: 'a.ts', canAnswer: true, canAlways: false, nativeId: 'per_x', raw: {}, ...over,
  })

  it('approval → request; answer once → injected answer({reply:once}), resolved once', async () => {
    const { e, requests, resolved } = await startEngine()
    const answer = vi.fn(async () => true)
    e.external('opencode', ext(), answer)
    expect(requests).toHaveLength(1)
    const r = requests[0]
    expect(r).toMatchObject({ agent: 'opencode', sessionId: 'ses_x', kind: 'approval', title: 'edit' })
    expect(e.sessions().find((s) => s.id === 'opencode:ses_x')?.state).toBe('asks')
    expect(e.answer(r.id, { reply: 'once' })).toBe(true)
    expect(answer).toHaveBeenCalledWith({ reply: 'once' })
    expect(e.answer(r.id, { reply: 'once' })).toBe(false)
    await until(() => resolved.length === 1)
    expect(resolved).toEqual([[r.id, 'once']])
    expect(e.pending()).toEqual([])
    expect(e.sessions()[0].state).not.toBe('asks')
  })

  it('always on canAlways:false reaches the injected answer as once', async () => {
    const { e, requests, resolved } = await startEngine()
    const answer = vi.fn(async () => true)
    e.external('opencode', ext(), answer)
    e.answer(requests[0].id, { reply: 'always' })
    expect(answer).toHaveBeenCalledWith({ reply: 'once' })
    await until(() => resolved.length === 1)
    expect(resolved[0][1]).toBe('once')
  })

  it('injected answer false or throwing → expired', async () => {
    const { e, requests, resolved } = await startEngine()
    e.external('opencode', ext({ nativeId: 'a' }), async () => false)
    e.external('opencode', ext({ nativeId: 'b' }), async () => { throw new Error('PermissionNotFoundError') })
    expect(e.answer(requests[0].id, { reply: 'reject' })).toBe(true)
    expect(e.answer(requests[1].id, { reply: 'once' })).toBe(true)
    await until(() => resolved.length === 2)
    expect(resolved).toEqual([[requests[0].id, 'expired'], [requests[1].id, 'expired']])
    expect(e.pending()).toEqual([])
  })

  it('a later resolved {nativeId} → expired; then answer is false and never calls out', async () => {
    const { e, requests, resolved } = await startEngine()
    const answer = vi.fn(async () => true)
    e.external('opencode', ext(), answer)
    e.external('opencode', { kind: 'resolved', nativeId: 'per_x' }, answer)
    expect(resolved).toEqual([[requests[0].id, 'expired']])
    expect(e.answer(requests[0].id, { reply: 'once' })).toBe(false)
    expect(answer).not.toHaveBeenCalled()
  })

  it('release → expired without calling out; session events update the registry', async () => {
    const { e, requests, resolved } = await startEngine()
    const answer = vi.fn(async () => true)
    e.external('opencode', { kind: 'session', sessionId: 'ses_y', cwd: '/tmp/y', state: 'working', at: 1 }, answer)
    expect(e.sessions()).toMatchObject([{ id: 'opencode:ses_y', state: 'working' }])
    e.external('opencode', ext(), answer)
    expect(e.answer(requests[0].id, { release: true })).toBe(true)
    expect(resolved).toEqual([[requests[0].id, 'expired']])
    expect(answer).not.toHaveBeenCalled()
  })

  it('ignored while watch.opencode is off', async () => {
    const { e, requests } = await startEngine(settings({ watch: { claude: true, opencode: false, antigravity: true } }))
    e.external('opencode', ext(), async () => true)
    expect(requests).toEqual([])
    expect(e.sessions()).toEqual([])
  })
})

describe('WatchEngine · lifecycle', () => {
  it('start rejects AgentNotchBusy when the socket is live', async () => {
    const other = await startHookServer(sock, async () => null)
    try {
      const e = new WatchEngine({ home: dir, socketPath: sock })
      await expect(e.start(settings())).rejects.toBeInstanceOf(AgentNotchBusy)
    } finally {
      await other.close()
    }
  })

  it('stop() ends held calls empty and resolves them expired', async () => {
    const { e, requests, resolved } = await startEngine(settings({ holdSeconds: 30 }))
    const { done } = post('claude', claudePerm())
    await until(() => requests.length === 1)
    await e.stop()
    expect((await done).body).toBe('')
    expect(resolved).toEqual([[requests[0].id, 'expired']])
    expect(fs.existsSync(sock)).toBe(false)
  })

  it('plan/install/remove/status delegate to the adapter with the engine home', async () => {
    const calls: string[] = []
    const fake = (agent: 'claude' | 'antigravity' | 'opencode' | 'hermes'): AgentAdapter => ({
      agent,
      detect: async () => ({ installed: agent !== 'opencode', ...(agent === 'claude' ? { version: '2.1' } : {}) }),
      plan: (h) => (calls.push(`plan ${agent} ${h}`), { file: 'f', add: [], alreadyInstalled: false, summary: [] }),
      install: (h) => void calls.push(`install ${agent} ${h}`),
      remove: (h) => void calls.push(`remove ${agent} ${h}`),
      status: () => (agent === 'claude' ? 'installed' : 'not_installed'),
      parse: () => [],
      encode: () => null,
      readSessionInfo: () => null,
    })
    const e = new WatchEngine({ home: dir, socketPath: sock, adapters: { claude: fake('claude'), antigravity: fake('antigravity'), opencode: fake('opencode'), hermes: fake('hermes') } })
    e.plan('claude')
    e.install('antigravity')
    e.remove('opencode')
    expect(calls).toEqual([`plan claude ${dir}`, `install antigravity ${dir}`, `remove opencode ${dir}`])
    expect(await e.status()).toEqual({
      claude: { installed: 'installed', detected: true, version: '2.1' },
      antigravity: { installed: 'not_installed', detected: true },
      opencode: { installed: 'not_installed', detected: false },
      hermes: { installed: 'not_installed', detected: true },
    })
  })

  it('on() returns an unsubscribe; a throwing listener does not break the engine', async () => {
    const { e, requests } = await startEngine(settings({ holdSeconds: 30 }))
    const off = e.on('request', () => { throw new Error('listener') })
    const { done } = post('claude', claudePerm())
    await until(() => requests.length === 1)
    off()
    expect(e.answer(requests[0].id, { reply: 'once' })).toBe(true)
    expect(JSON.parse((await done).body)).toEqual(ALLOW)
  })
})

describe('WatchEngine · Hermes', () => {
  const hermesBody = (name: string) => ({ hook_event_name: name, session_id: 'h1', cwd: '/tmp/hp', tool_name: null, tool_input: null, extra: {} })
  it('a hermes hook makes a watched session that goes working → idle → done (finalize); nothing is ever held or printed', async () => {
    const { e, requests } = await startEngine(settings(), { run: async () => ({ stdout: '', code: 1 }) })
    expect((await post('hermes', hermesBody('pre_llm_call'), '3').done).body).toBe('')
    await until(() => e.sessions().length === 1)
    expect(e.sessions()[0]).toMatchObject({ id: 'hermes:h1', agent: 'hermes', state: 'working', cwd: '/tmp/hp' })
    await post('hermes', hermesBody('post_llm_call'), '3').done
    await until(() => e.sessions()[0]?.state === 'idle')
    await post('hermes', hermesBody('on_session_end'), '3').done // fires after every turn: still just idle
    await new Promise((r) => setTimeout(r, 30))
    expect(e.sessions()[0]?.state).toBe('idle')
    await post('hermes', hermesBody('on_session_finalize'), '3').done
    await until(() => e.sessions()[0]?.state === 'done')
    expect(requests).toEqual([])
    expect(e.pending()).toEqual([])
  })
  it('is ignored while watch.hermes is off', async () => {
    const { e } = await startEngine(settings({ watch: { claude: true, opencode: true, antigravity: true, hermes: false } }))
    await post('hermes', hermesBody('pre_llm_call'), '3').done
    await new Promise((r) => setTimeout(r, 30))
    expect(e.sessions()).toEqual([])
  })
})

describe('WatchEngine · plugin shape', () => {
  it('sessions from external() carry viaServer, hook sessions do not', async () => {
    const { e } = await startEngine()
    e.external('opencode', { kind: 'session', sessionId: 'ses_srv', cwd: '/x/y', state: 'working', at: 1, term: 'w0t0p0:DAEMON' }, async () => true)
    const s = e.sessions().find((x) => x.sessionId === 'ses_srv')!
    expect(s).toMatchObject({ viaServer: true, cwd: '/x/y' })
    expect(s.term).toBeUndefined()
  })
})
