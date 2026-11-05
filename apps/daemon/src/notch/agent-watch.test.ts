import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { DEFAULT_NOTCH_SETTINGS, type NotchSettings } from '@yuri/agent-watch'
import { startHookServer, type WatchedRequest } from '@yuri/agent-watch/node'
import { DaemonAgentWatch, isWatchedId, watchedToPermissionRequest, watchedToQuestionMessage, watchMessageAgent, type DaemonAgentWatchDeps, type UserOpencode } from './agent-watch'
import { OpencodeWatch } from './opencode-watch'
import { openReadonlyDb } from './readonly-db'

let dir: string
let sock: string
let settingsPath: string
let watches: DaemonAgentWatch[] = []

beforeEach(() => {
  dir = fs.mkdtempSync('/tmp/aw-') // short: sun_path is 104 bytes on macOS
  sock = path.join(dir, 'h.sock')
  settingsPath = path.join(dir, 'notch.json')
})
afterEach(async () => {
  for (const w of watches) await w.stop().catch(() => {})
  watches = []
  fs.rmSync(dir, { recursive: true, force: true })
})

const writeSettings = (over: Partial<NotchSettings> & { watch?: Partial<NotchSettings['watch']> } = {}) =>
  fs.writeFileSync(settingsPath, JSON.stringify({
    ...DEFAULT_NOTCH_SETTINGS, enabled: true, holdSeconds: 10, ...over,
    watch: { claude: true, opencode: true, antigravity: false, hermes: false, ...(over.watch ?? {}) },
  }))

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** A stand-in for OpencodeWatch (the user's v2 service); `emit*` play its callbacks. */
function makeWatch(over: Partial<UserOpencode> = {}) {
  const watch = {
    onPermission: null,
    onForm: null,
    onSession: null,
    onState: null,
    onGone: null,
    start: vi.fn(),
    stop: vi.fn(),
    state: vi.fn(() => 'up'),
    version: vi.fn(() => '2.1.2'),
    replyPermission: vi.fn(async () => true),
    replyForm: vi.fn(async () => true),
    ...over,
  } as unknown as UserOpencode & { [k in 'replyPermission' | 'replyForm' | 'start' | 'stop' | 'state' | 'version']: ReturnType<typeof vi.fn> }
  return watch
}

function setup(opts: { watch?: UserOpencode; openDb?: (p: string) => unknown; extra?: Partial<DaemonAgentWatchDeps> } = {}) {
  const sent: Array<Record<string, any>> = []
  const records: Array<Record<string, any>> = []
  const updates: Array<[string, Record<string, any>]> = []
  const deps: DaemonAgentWatchDeps = {
    broadcast: (m) => { sent.push(m) },
    record: ((e: any) => { records.push(e); return e }) as never,
    update: ((id: string, p: any) => { updates.push([id, p]) }) as never,
    openDb: opts.openDb ?? (() => null),
    // Never run the real claude / agy / opencode for detection.
    run: async () => ({ stdout: '', code: 1 }),
    settingsPath, home: dir, socketPath: sock,
    ...(opts.watch ? { opencode: opts.watch } : {}),
    ...(opts.extra ?? {}),
  }
  const w = new DaemonAgentWatch(deps)
  watches.push(w)
  return { w, sent, records, updates, of: (t: string) => sent.filter((m) => m.type === t) }
}

function post(agent: string, body: unknown, wait = '30'): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath: sock, agent: false, method: 'POST', path: '/hook', headers: { 'X-Agent': agent, 'X-Wait': wait } },
      (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b })) },
    )
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}
const claudePerm = { session_id: 's1', cwd: '/tmp/proj', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' }, permission_suggestions: [] }

describe('watchMessageAgent', () => {
  it('accepts every watched agent, hermes included, for install, remove and plan', () => {
    for (const type of ['agent_watch_install', 'agent_watch_remove', 'agent_watch_plan']) {
      for (const agent of ['claude', 'opencode', 'antigravity', 'hermes']) expect(watchMessageAgent({ type, agent })).toBe(agent)
      for (const agent of ['yuri', 'gemini', '', undefined, 3]) expect(watchMessageAgent({ type, agent })).toBeNull()
    }
    expect(watchMessageAgent({ type: 'agent_watch_status_get', agent: 'hermes' })).toBeNull()
    expect(watchMessageAgent(null)).toBeNull()
  })
})

describe('mapping', () => {
  it('isWatchedId', () => {
    expect(isWatchedId('aw-1')).toBe(true)
    expect(isWatchedId('yuri-1')).toBe(false)
    expect(isWatchedId('per_1')).toBe(false)
  })

  it('watchedToPermissionRequest maps fields exactly', () => {
    const r: WatchedRequest = { id: 'aw-1', agent: 'claude', sessionId: 's', cwd: '/w', kind: 'approval', title: 'Bash', detail: 'ls -la', canAnswer: true, canAlways: true, askedAt: 5 }
    expect(watchedToPermissionRequest(r)).toEqual({
      id: 'aw-1', sessionId: 's', directory: '/w', kind: 'agent', patterns: ['ls -la'], always: ['ls -la'],
      target: 'ls -la', action: 'wants to use Bash', askedAt: 5, who: 'Claude Code', watched: true,
    })
    const bare = watchedToPermissionRequest({ ...r, agent: 'opencode', cwd: undefined, detail: undefined, canAlways: false })
    expect(bare).toMatchObject({ directory: '', patterns: ['Bash'], always: [], who: 'OpenCode' })
    expect('target' in bare).toBe(false)
  })

  it('labels Hermes as "Hermes"', () => {
    const r: WatchedRequest = { id: 'aw-9', agent: 'hermes', sessionId: 's', kind: 'approval', title: 'terminal', canAnswer: true, canAlways: false, askedAt: 1 }
    expect(watchedToPermissionRequest(r).who).toBe('Hermes')
    expect(watchedToQuestionMessage(r).who).toBe('Hermes')
  })
})

describe('DaemonAgentWatch · hooks', () => {
  it('a Claude approval → aw- permission_request; reply once → permission_resolved', async () => {
    writeSettings()
    const { w, of, records, updates } = setup()
    await w.start()
    const held = post('claude', claudePerm)
    await until(() => of('permission_request').length === 1)
    const req = of('permission_request')[0].request
    expect(req.id).toMatch(/^aw-/)
    expect(req.who).toBe('Claude Code')
    expect(records.some((r) => r.refId === `perm-${req.id}` && r.status === 'running')).toBe(true)
    expect(w.newestPending()?.id).toBe(req.id)
    expect(w.reply(req.id, 'once')).toBe(true)
    const res = await held
    expect(res.status).toBe(200)
    expect(JSON.parse(res.body).hookSpecificOutput.decision.behavior).toBe('allow')
    expect(of('permission_resolved')).toEqual([{ type: 'permission_resolved', id: req.id, reply: 'once' }])
    expect(updates.find(([id]) => id === `perm-${req.id}`)?.[1]).toMatchObject({ status: 'ok' })
  })

  it('an Antigravity run_command approval → aw- permission_request who Antigravity; reply once → auto_approve', async () => {
    writeSettings({ watch: { antigravity: true } })
    const { w, of } = setup()
    await w.start()
    const held = post('antigravity', { conversationId: 'c1', workspacePaths: ['/tmp/agy'], toolCall: { name: 'run_command', args: { CommandLine: 'ls -la' } } }, '145')
    await until(() => of('permission_request').length === 1)
    const req = of('permission_request')[0].request
    expect(req).toMatchObject({ who: 'Antigravity', target: 'ls -la', directory: '/tmp/agy', always: [], watched: true })
    expect(req.id).toMatch(/^aw-/)
    expect(w.reply(req.id, 'once')).toBe(true)
    expect(JSON.parse((await held).body)).toEqual({ decision: 'auto_approve' })
  })

  it('a Hermes hook makes a watched session and never an approval; watch.hermes alone keeps the engine up', async () => {
    writeSettings({ watch: { claude: false, opencode: false, antigravity: false, hermes: true } })
    const { w, of } = setup()
    await w.start()
    const body = (n: string) => ({ hook_event_name: n, session_id: 'h1', cwd: '/tmp/hp', tool_name: null, tool_input: null, extra: {} })
    expect((await post('hermes', body('pre_llm_call'), '3')).body).toBe('')
    await until(() => of('agent_sessions_state').some((m) => m.sessions.some((s: any) => s.agent === 'hermes' && s.state === 'working')))
    expect(of('permission_request')).toEqual([])
  })

  it('forwards a started session and an approval ask to awareness, never the tool arguments', async () => {
    writeSettings()
    const awareness: Array<Record<string, any>> = []
    const { w } = setup({ extra: { awareness: { record: (e) => { awareness.push(e as Record<string, any>) } } } })
    await w.start()
    await post('claude', { session_id: 's1', cwd: '/tmp/p', hook_event_name: 'UserPromptSubmit' })
    await until(() => awareness.some((e) => e.summary === 'Claude Code started in /tmp/p'))
    void post('claude', { ...claudePerm, tool_input: { command: 'rm -rf /secret' } }, '1')
    await until(() => awareness.some((e) => e.summary === 'Claude Code asked approval for Bash'))
    expect(awareness.every((e) => e.kind === 'agent' && e.sessionKey === 'claude:s1')).toBe(true)
    expect(JSON.stringify(awareness)).not.toContain('/secret')
  })

  it('broadcasts agent_sessions_state, debounced', async () => {
    writeSettings()
    const { w, of } = setup()
    await w.start()
    for (let i = 0; i < 3; i++) await post('claude', { session_id: 's1', cwd: '/tmp/p', hook_event_name: 'UserPromptSubmit' })
    await until(() => of('agent_sessions_state').length >= 1)
    await new Promise((r) => setTimeout(r, 250))
    const last = of('agent_sessions_state').at(-1)!
    expect(last.sessions).toHaveLength(1)
    expect(of('agent_sessions_state').length).toBeLessThanOrEqual(2)
  })

  it('flipping watch.claude and watch.opencode off in the file stops the engine within ~1.5 s', async () => {
    writeSettings()
    const { w, of } = setup()
    await w.start()
    expect((await post('claude', claudePerm, '1')).status).toBe(200) // reachable (held 1 s, expires empty)
    writeSettings({ watch: { claude: false, opencode: false, antigravity: false, hermes: false } })
    await until(() => of('agent_sessions_state').length > 0 && !fs.existsSync(sock), 2500)
    await expect(post('claude', claudePerm)).rejects.toBeTruthy()
  })

  it('enabled=false also stops it', async () => {
    writeSettings({ enabled: false })
    const { w } = setup()
    await w.start()
    await expect(post('claude', claudePerm)).rejects.toBeTruthy()
  })

  it('a socket owned by a live foreign server → one error record, no throw, the OpenCode service path still works', async () => {
    const other = await startHookServer(sock, async () => null)
    try {
      writeSettings()
      const watch = makeWatch()
      const { w, records, of } = setup({ watch })
      await expect(w.start()).resolves.toBeUndefined()
      expect(records.filter((r) => r.kind === 'error')).toEqual([
        { kind: 'error', status: 'failed', title: 'agent watch · unavailable', detail: 'Another app is already watching your agents.' },
      ])
      // A later settings tick must not repeat the record.
      writeSettings({ holdSeconds: 20 })
      await new Promise((r) => setTimeout(r, 1300))
      expect(records.filter((r) => r.kind === 'error')).toHaveLength(1)
      watch.onPermission!({ id: 'per_1', sessionId: 'ses_u', directory: '/w', kind: 'bash', patterns: ['ls'], always: [], action: 'x', askedAt: 1 })
      await until(() => of('permission_request').length === 1)
    } finally {
      await other.close()
    }
  })
})

/** A YuriForm as OpencodeWatch hands it on (two choice fields). */
const form = (over: Record<string, unknown> = {}) => ({
  id: 'frm_1', sessionId: 'ses_u', directory: '/w', title: 'Questions',
  fields: [
    { name: 'q0', label: 'First?', kind: 'choice', options: ['a', 'b'] },
    { name: 'q1', label: 'Second?', kind: 'choice', options: ['x', 'y'] },
  ],
  ...over,
}) as never

describe("DaemonAgentWatch · the user's OpenCode v2 service", () => {
  const permEv = (over: Record<string, unknown> = {}) => ({ id: 'per_1', sessionId: 'ses_u', directory: '/w', kind: 'bash', patterns: ['ls -la'], always: ['ls*'], action: 'a', askedAt: 7, ...over }) as never

  it('maps permission.asked to an aw- request and replies with session.permission.reply', async () => {
    // A real OpencodeWatch over a fake client of the user's service.
    let push: (ev: unknown) => void = () => {}
    const reply = vi.fn(async (_i: unknown) => undefined)
    const client = {
      event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {
        const q: unknown[] = []
        let wake: (() => void) | null = null
        push = (ev) => { q.push(ev); wake?.() }
        for (;;) { while (!q.length) await new Promise<void>((r) => { wake = r }); yield q.shift() }
      } }) },
      permission: { request: { list: async () => ({ data: [] }) }, reply },
      form: { list: async () => ({ data: [] }) },
      session: { list: async () => ({ data: [{ id: 'ses_u', location: { directory: '/w' }, time: { updated: 1 } }] }), get: async () => ({ id: 'ses_u' }), active: async () => ({}) },
    }
    const watch = new OpencodeWatch({ discover: async () => ({ url: 'http://127.0.0.1:1', headers: {}, version: '2.1.2' }), make: () => client as never, pollMs: 10, upAfterMs: 5 })
    writeSettings({ watch: { claude: false, opencode: true } })
    const { w, of } = setup({ watch })
    await w.start()
    await until(() => watch.state() === 'up')
    await new Promise((r) => setTimeout(r, 20))
    push({ type: 'permission.asked', location: { directory: '/w' }, data: { id: 'per_9', sessionID: 'ses_u', action: 'shell', resources: ['echo hi'], save: ['echo *'] } })
    await until(() => of('permission_request').length === 1)
    const req = of('permission_request')[0].request
    expect(isWatchedId(req.id)).toBe(true)
    expect(req).toMatchObject({ who: 'OpenCode', sessionId: 'ses_u', directory: '/w', watched: true, patterns: ['echo hi'], always: ['echo hi'] })
    expect(w.reply(req.id, 'always')).toBe(true)
    await until(() => of('permission_resolved').length === 1)
    expect(reply).toHaveBeenCalledWith({ sessionID: 'ses_u', requestID: 'per_9', decision: 'always' })
    expect(of('permission_resolved')[0]).toEqual({ type: 'permission_resolved', id: req.id, reply: 'always' })
    expect((await w.snapshot()).sessions[0]).toMatchObject({ id: 'opencode:ses_u', viaServer: true })
  })

  /** A fake of the user's service: `streams[n]` is the n-th subscription; `perms` is what request.list answers. */
  function service(perms: unknown[] = []) {
    const streams: Array<{ push(ev: unknown): void; fail(): void }> = []
    const client = {
      perms,
      event: { subscribe: () => {
        const q: Array<{ ev?: unknown; err?: Error }> = []
        let wake: (() => void) | null = null
        streams.push({ push: (ev) => { q.push({ ev }); wake?.() }, fail: () => { q.push({ err: new Error('gone') }); wake?.() } })
        return { async *[Symbol.asyncIterator]() {
          for (;;) {
            while (!q.length) await new Promise<void>((r) => { wake = r })
            const x = q.shift()!
            if (x.err) throw x.err
            yield x.ev
          }
        } }
      } },
      permission: { request: { list: async () => ({ data: client.perms }) }, reply: vi.fn(async (_i: unknown) => undefined) },
      form: { list: async () => ({ data: [] }) },
      session: { list: async () => ({ data: [{ id: 'ses_u', location: { directory: '/w' }, time: { updated: 1 } }] }), get: async () => ({ id: 'ses_u' }), active: async () => ({}) },
    }
    return { client, streams }
  }
  const asked = { type: 'permission.asked', location: { directory: '/w' }, data: { id: 'per_9', sessionID: 'ses_u', action: 'shell', resources: ['echo hi'], save: ['echo *'] } }

  it('a card is resolved when the restarted service no longer lists its request', async () => {
    const svc = service()
    const watch = new OpencodeWatch({ discover: async () => ({ url: 'http://127.0.0.1:1', headers: {}, version: '2.1.2' }), make: () => svc.client as never, pollMs: 10, upAfterMs: 5 })
    writeSettings({ watch: { claude: false, opencode: true } })
    const { w, of } = setup({ watch })
    await w.start()
    await until(() => svc.streams.length === 1)
    svc.streams[0].push(asked)
    await until(() => of('permission_request').length === 1)
    svc.streams[0].fail() // the service restarted; its new instance has nothing pending
    await until(() => of('permission_resolved').length === 1)
    expect(of('permission_resolved')[0]).toEqual({ type: 'permission_resolved', id: of('permission_request')[0].request.id, reply: 'expired' })
  })

  it('a card is resolved when the service is gone past the grace (one poll interval)', async () => {
    const svc = service()
    let up = true
    const watch = new OpencodeWatch({ discover: async () => (up ? { url: 'http://127.0.0.1:1', headers: {}, version: '2.1.2' } : null), make: () => svc.client as never, pollMs: 40, upAfterMs: 5 })
    writeSettings({ watch: { claude: false, opencode: true } })
    const { w, of } = setup({ watch })
    await w.start()
    await until(() => svc.streams.length === 1)
    svc.streams[0].push(asked)
    await until(() => of('permission_request').length === 1)
    up = false
    svc.streams[0].fail()
    await new Promise((r) => setTimeout(r, 15))
    expect(of('permission_resolved')).toHaveLength(0) // within the grace
    await until(() => of('permission_resolved').length === 1)
  })

  it('a failed or thrown reply → permission_resolved expired and the record failed (P9)', async () => {
    for (const replyPermission of [vi.fn(async () => false), vi.fn(async () => { throw new Error('boom') })]) {
      writeSettings({ watch: { claude: false, opencode: true } })
      const watch = makeWatch({ replyPermission } as never)
      const { w, of, updates } = setup({ watch })
      await w.start()
      watch.onPermission!(permEv())
      await until(() => of('permission_request').length === 1)
      const id = of('permission_request')[0].request.id
      w.reply(id, 'once')
      await until(() => of('permission_resolved').length === 1)
      expect(of('permission_resolved')[0]).toEqual({ type: 'permission_resolved', id, reply: 'expired' })
      expect(updates.find(([r]) => r === `perm-${id}`)?.[1]).toMatchObject({ status: 'failed' })
      await w.stop()
    }
  })

  it('a form → agent_question; answers are mapped to field keys for session.form.reply; runs map to row states', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const watch = makeWatch()
    const { w, of } = setup({ watch })
    await w.start()
    watch.onSession!({ type: 'session.execution.started', sessionId: 'ses_u', directory: '/w', data: { sessionID: 'ses_u' } })
    watch.onForm!(form())
    await until(() => of('agent_question').length === 1)
    const q = of('agent_question')[0].request
    expect(q).toMatchObject({ who: 'OpenCode', kind: 'question', sessionId: 'ses_u', questions: [{ question: 'First?', options: ['a', 'b'] }, { question: 'Second?' }] })
    expect((await w.snapshot()).sessions[0]).toMatchObject({ id: 'opencode:ses_u', state: 'asks' })
    expect(w.answerQuestion(q.id, { 'Second?': 'y', 'First?': 'a' })).toBe(true)
    await until(() => of('agent_question_resolved').length === 1)
    expect(watch.replyForm).toHaveBeenCalledWith(expect.objectContaining({ id: 'frm_1' }), { q0: 'a', q1: 'y' })
    watch.onSession!({ type: 'session.execution.succeeded', sessionId: 'ses_u', directory: '', data: { sessionID: 'ses_u' } })
    await until(() => (w.current().sessions[0]?.state as string) === 'idle')
  })

  it('permission.replied / form.replied from the TUI resolve the card', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const watch = makeWatch()
    const { w, of } = setup({ watch })
    await w.start()
    watch.onPermission!(permEv())
    watch.onForm!(form())
    await until(() => of('permission_request').length === 1 && of('agent_question').length === 1)
    watch.onSession!({ type: 'permission.replied', sessionId: 'ses_u', directory: '/w', data: { sessionID: 'ses_u', requestID: 'per_1', reply: 'once' } })
    watch.onSession!({ type: 'form.cancelled', sessionId: 'ses_u', directory: '/w', data: { id: 'frm_1', sessionID: 'ses_u' } })
    await until(() => of('permission_resolved').length === 1 && of('agent_question_resolved').length === 1)
    expect(of('permission_resolved')[0].reply).toBe('expired')
  })

  it('gated by watch.opencode: off → nothing surfaces', async () => {
    writeSettings({ watch: { claude: true, opencode: false } })
    const watch = makeWatch()
    const { w, of } = setup({ watch })
    await w.start()
    watch.onPermission!(permEv())
    await new Promise((r) => setTimeout(r, 60))
    expect(of('permission_request')).toHaveLength(0)
  })

  it('T13.e: watch.opencode off → the watch on the user\'s service is never started; a later toggle starts and stops it', async () => {
    writeSettings({ watch: { claude: true, opencode: false } })
    const watch = makeWatch()
    const { w, of } = setup({ watch })
    await w.start()
    expect(watch.start).not.toHaveBeenCalled()
    writeSettings({ watch: { claude: true, opencode: true } })
    await until(() => watch.start.mock.calls.length === 1, 4000)
    watch.onPermission!(permEv())
    watch.onSession!({ type: 'session.execution.started', sessionId: 'ses_run', directory: '/w', data: { sessionID: 'ses_run' } })
    await until(() => of('permission_request').length === 1 && w.current().sessions.length === 2)
    writeSettings({ watch: { claude: true, opencode: false } })
    await until(() => watch.stop.mock.calls.length === 1, 4000)
    // Its card and its rows go with it.
    expect(of('permission_resolved')).toEqual([{ type: 'permission_resolved', id: of('permission_request')[0].request.id, reply: 'expired' }])
    expect(w.current().sessions).toEqual([])
    await until(() => (of('agent_sessions_state').at(-1)?.sessions ?? [null]).length === 0)
    expect(watch.start).toHaveBeenCalledTimes(1)
  }, 12_000)

  it('T13.e: with OpenCode watching off a real OpencodeWatch never looks for the service', async () => {
    const discover = vi.fn(async () => null)
    const watch = new OpencodeWatch({ discover, make: () => { throw new Error('never') }, pollMs: 10 })
    writeSettings({ watch: { claude: true, opencode: false } })
    const { w } = setup({ watch })
    await w.start()
    await new Promise((r) => setTimeout(r, 60))
    expect(discover).not.toHaveBeenCalled()
    await w.stop()
  })

  it('T13.e: the whole notch off (enabled=false) also stops it and drops its rows', async () => {
    writeSettings()
    const watch = makeWatch()
    const { w } = setup({ watch })
    await w.start()
    expect(watch.start).toHaveBeenCalledTimes(1)
    watch.onSession!({ type: 'session.execution.started', sessionId: 'ses_run', directory: '/w', data: { sessionID: 'ses_run' } })
    await until(() => w.current().sessions.length === 1)
    writeSettings({ enabled: false })
    await until(() => watch.stop.mock.calls.length === 1, 4000)
    writeSettings()
    await until(() => watch.start.mock.calls.length === 2, 4000)
    expect(w.current().sessions).toEqual([]) // the old row did not come back
  }, 12_000)

  it('start() starts the watch and attaches; stop() stops and detaches it', async () => {
    writeSettings()
    const watch = makeWatch()
    const { w } = setup({ watch })
    await w.start()
    expect(watch.start).toHaveBeenCalledTimes(1)
    expect(watch.onPermission).toBeTypeOf('function')
    await w.stop()
    expect(watch.stop).toHaveBeenCalledTimes(1)
    expect(watch.onPermission).toBeNull()
    expect(watch.onForm).toBeNull()
    expect(watch.onSession).toBeNull()
    expect(watch.onGone).toBeNull()
  })

  it("status: OpenCode reads built-in / not_running / unsupported with the row's text; the other agents are untouched", async () => {
    writeSettings()
    const watch = makeWatch()
    const { w } = setup({ watch })
    await w.start()
    expect((await w.status()).opencode).toMatchObject({ installed: 'built-in', oldPlugin: false })
    watch.state.mockReturnValue('not_running')
    expect((await w.status()).opencode).toMatchObject({ installed: 'not_running', note: "OpenCode isn't running" })
    watch.state.mockReturnValue('unsupported')
    watch.version.mockReturnValue('2.4.0')
    const st = await w.status()
    expect(st.opencode).toMatchObject({ installed: 'unsupported', note: "OpenCode 2.4.0 isn't fully supported yet — update Yuri" })
    expect(st.claude.installed).toBe('not_installed')
    // A Claude hook still makes a card while OpenCode is degraded.
    const held = post('claude', claudePerm)
    await until(() => w.current().requests.length === 1)
    w.reply(w.current().requests[0].id, 'once')
    expect(JSON.parse((await held).body)).toBeTruthy()
  })

  it('a watch state change is reported (the settings row is redrawn)', async () => {
    writeSettings()
    const watch = makeWatch()
    const onStatusChange = vi.fn()
    const { w } = setup({ watch, extra: { onStatusChange } })
    await w.start()
    watch.onState!()
    expect(onStatusChange).toHaveBeenCalledTimes(1)
  })
})

describe('DaemonAgentWatch · snapshot', () => {
  it('has sessions, aw- approvals, questions and status', async () => {
    writeSettings()
    const watch = makeWatch()
    const { w, of } = setup({ watch })
    await w.start()
    watch.onPermission!({ id: 'per_1', sessionId: 'ses_u', directory: '/w', kind: 'bash', patterns: ['ls'], always: [], action: 'x', askedAt: 1 })
    watch.onForm!(form({ sessionId: 'ses_v' }))
    await until(() => of('permission_request').length === 1 && of('agent_question').length === 1)
    const s = await w.snapshot()
    expect(s.requests).toHaveLength(1)
    expect(s.requests[0]).toMatchObject({ who: 'OpenCode', watched: true })
    expect(s.questions).toHaveLength(1)
    expect(s.questions[0]).toMatchObject({ kind: 'question', who: 'OpenCode' })
    expect(s.sessions.map((x) => x.id).sort()).toEqual(['opencode:ses_u', 'opencode:ses_v'])
    expect(Object.keys(s.status).sort()).toEqual(['antigravity', 'claude', 'hermes', 'opencode'])
  })

  it('is empty while the watch is off', async () => {
    writeSettings({ enabled: false })
    const { w } = setup()
    await w.start()
    const s = await w.snapshot()
    expect(s.sessions).toEqual([])
    expect(s.requests).toEqual([])
  })
})

describe('DaemonAgentWatch · install/remove', () => {
  it('install failures are recorded, not thrown', async () => {
    writeSettings()
    const { w, records } = setup()
    // home is a file → mkdir fails
    const bad = path.join(dir, 'file')
    fs.writeFileSync(bad, 'x')
    const w2 = new DaemonAgentWatch({ broadcast() {}, record: ((e: any) => { records.push(e); return e }) as never, update: (() => {}) as never, openDb: () => null, home: bad, settingsPath })
    expect(() => w2.install('claude')).not.toThrow()
    expect(records.some((r) => r.kind === 'error' && /Could not install/.test(r.detail))).toBe(true)
    void w
  })
})

describe('fix round 1', () => {
  const perm = (over: Record<string, unknown> = {}) => ({ id: 'per_1', sessionId: 'ses_new', directory: '/w', kind: 'bash', patterns: ['ls'], always: [], action: 'a', askedAt: 1, ...over }) as never

  it('P2.8: openReadonlyDb returns null for a missing file', () => {
    expect(openReadonlyDb(path.join(dir, 'nope.db'))).toBeNull()
  })

  it('P2.4: stop() records an in-flight answer as could-not-send', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const watch = makeWatch({ replyPermission: vi.fn(() => new Promise<boolean>(() => {})) } as never)
    const { w, of, updates } = setup({ watch })
    await w.start()
    watch.onPermission!(perm({ sessionId: 'ses_u' }))
    await until(() => of('permission_request').length === 1)
    const id = of('permission_request')[0].request.id
    w.reply(id, 'once')
    writeSettings({ watch: { claude: false, opencode: false } })
    await until(() => of('permission_resolved').length === 1, 4000)
    expect(updates.find(([r]) => r === `perm-${id}`)?.[1]).toMatchObject({ status: 'failed', detail: 'Could not send the answer' })
  }, 12_000)

  it('P2.5: busy bind is retried and recovers; the error is recorded once; timer cleared on stop', async () => {
    const other = await startHookServer(sock, async () => null)
    writeSettings()
    const { w, records } = setup({ extra: { bindRetryMs: 40 } as never })
    await w.start()
    await new Promise((r) => setTimeout(r, 150))
    expect(records.filter((r) => r.kind === 'error')).toHaveLength(1)
    await other.close()
    await until(() => fs.existsSync(sock), 2000)
    expect((await post('claude', { session_id: 's1', cwd: '/tmp/p', hook_event_name: 'UserPromptSubmit' })).status).toBe(200)
    expect(records.filter((r) => r.kind === 'error')).toHaveLength(1)
    await w.stop()
    expect(fs.existsSync(sock)).toBe(false)
  })
})

describe('opencodeRowNote', () => {
  it('says what the OpenCode row is waiting on', async () => {
    const { opencodeRowNote } = await import('./agent-watch')
    expect(opencodeRowNote('not_running', null)).toBe("OpenCode isn't running")
    expect(opencodeRowNote('unsupported', '2.9.0')).toBe("OpenCode 2.9.0 isn't fully supported yet — update Yuri")
  })
})
