import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { DEFAULT_NOTCH_SETTINGS, type NotchSettings } from '@yuri/agent-watch'
import { startHookServer, type WatchedRequest } from '@yuri/agent-watch/node'
import { DaemonAgentWatch, isWatchedId, openReadonlyDb, watchedToPermissionRequest, watchedToQuestionMessage, watchMessageAgent, type DaemonAgentWatchDeps, type ForeignBrain } from './agent-watch'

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

function makeBrain(over: Partial<ForeignBrain> = {}) {
  const brain = {
    onForeignPermission: null,
    onForeignEvent: null,
    replyForeignPermission: vi.fn(async () => true),
    replyForeignQuestion: vi.fn(async () => true),
    isOwnSession: vi.fn((id: string) => id === 'ses_own'),
    ...over,
  } as unknown as ForeignBrain & { replyForeignPermission: ReturnType<typeof vi.fn>; replyForeignQuestion: ReturnType<typeof vi.fn> }
  return brain
}

function setup(opts: { brain?: ForeignBrain; openDb?: (p: string) => unknown; extra?: Partial<DaemonAgentWatchDeps> } = {}) {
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
    ...(opts.brain ? { brain: opts.brain } : {}),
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

  it('a socket owned by a live foreign server → one error record, no throw, foreign path still works', async () => {
    const other = await startHookServer(sock, async () => null)
    try {
      writeSettings()
      const brain = makeBrain()
      const { w, records, of } = setup({ brain })
      await expect(w.start()).resolves.toBeUndefined()
      expect(records.filter((r) => r.kind === 'error')).toEqual([
        { kind: 'error', status: 'failed', title: 'agent watch · unavailable', detail: 'Another app is already watching your agents.' },
      ])
      // A later settings tick must not repeat the record.
      writeSettings({ holdSeconds: 20 })
      await new Promise((r) => setTimeout(r, 1300))
      expect(records.filter((r) => r.kind === 'error')).toHaveLength(1)
      brain.onForeignPermission!({ id: 'per_1', sessionId: 'ses_u', directory: '/w', kind: 'bash', patterns: ['ls'], always: [], action: 'x', askedAt: 1 })
      await until(() => of('permission_request').length === 1)
    } finally {
      await other.close()
    }
  })
})

describe('DaemonAgentWatch · shared OpenCode server (foreign)', () => {
  const permEv = (over: Record<string, unknown> = {}) => ({ id: 'per_1', sessionId: 'ses_u', directory: '/w', kind: 'bash', patterns: ['ls -la'], always: ['ls*'], action: 'a', askedAt: 7, ...over })

  it('foreign approval → aw- card who OpenCode; answering calls replyForeignPermission', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const brain = makeBrain()
    const { w, of } = setup({ brain })
    await w.start()
    brain.onForeignPermission!(permEv() as never)
    await until(() => of('permission_request').length === 1)
    const req = of('permission_request')[0].request
    expect(req).toMatchObject({ who: 'OpenCode', sessionId: 'ses_u', directory: '/w', watched: true })
    expect(w.reply(req.id, 'once')).toBe(true)
    await until(() => of('permission_resolved').length === 1)
    expect(brain.replyForeignPermission).toHaveBeenCalledWith({ id: 'per_1', sessionId: 'ses_u', directory: '/w' }, 'once')
    expect(of('permission_resolved')[0]).toEqual({ type: 'permission_resolved', id: req.id, reply: 'once' })
  })

  it('external answer false → permission_resolved expired and the record failed (P9)', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const brain = makeBrain({ replyForeignPermission: vi.fn(async () => false) } as never)
    const { w, of, updates } = setup({ brain })
    await w.start()
    brain.onForeignPermission!(permEv() as never)
    await until(() => of('permission_request').length === 1)
    const id = of('permission_request')[0].request.id
    w.reply(id, 'once')
    await until(() => of('permission_resolved').length === 1)
    expect(of('permission_resolved')[0]).toEqual({ type: 'permission_resolved', id, reply: 'expired' })
    expect(updates.find(([r]) => r === `perm-${id}`)?.[1]).toMatchObject({ status: 'failed' })
  })

  it('a thrown answer also resolves expired', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const brain = makeBrain({ replyForeignPermission: vi.fn(async () => { throw new Error('boom') }) } as never)
    const { w, of } = setup({ brain })
    await w.start()
    brain.onForeignPermission!(permEv() as never)
    await until(() => of('permission_request').length === 1)
    w.reply(of('permission_request')[0].request.id, 'reject')
    await until(() => of('permission_resolved').length === 1)
    expect(of('permission_resolved')[0].reply).toBe('expired')
  })

  it('H8: a foreign permission from a child of an own session is dropped; a user session is not', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const brain = makeBrain()
    const prepared: string[] = []
    const openDb = vi.fn(() => ({
      prepare: (sql: string) => ({
        get: (id: string) => {
          prepared.push(`${sql}|${id}`)
          return id === 'ses_child' ? { parent_id: 'ses_own' } : id === 'ses_u' ? { parent_id: null } : undefined
        },
      }),
    }))
    const { w, of } = setup({ brain, openDb })
    await w.start()
    brain.onForeignPermission!(permEv({ id: 'per_c', sessionId: 'ses_child' }) as never)
    brain.onForeignPermission!(permEv({ id: 'per_u', sessionId: 'ses_u' }) as never)
    await until(() => of('permission_request').length === 1)
    await new Promise((r) => setTimeout(r, 50))
    expect(of('permission_request')).toHaveLength(1)
    expect(of('permission_request')[0].request.sessionId).toBe('ses_u')
    expect(prepared[0]).toBe('SELECT parent_id FROM session WHERE id = ?|ses_child')
    expect(openDb).toHaveBeenCalledWith(path.join(dir, '.local', 'share', 'opencode', 'opencode.db'))
    expect(openDb).toHaveBeenCalledTimes(1) // handle cached
    await expect(w.snapshot()).resolves.toBeTruthy()
  })

  it('foreign question → agent_question; answers go in question order to replyForeignQuestion; session status maps', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const brain = makeBrain()
    const { w, of } = setup({ brain })
    await w.start()
    brain.onForeignEvent!({ type: 'session.status', sessionId: 'ses_u', directory: '/w', properties: { sessionID: 'ses_u', status: { type: 'busy' } } })
    brain.onForeignEvent!({
      type: 'question.asked', sessionId: 'ses_u', directory: '/w',
      properties: { id: 'que_1', sessionID: 'ses_u', questions: [
        { question: 'First?', options: [{ label: 'a' }, { label: 'b' }] },
        { question: 'Second?', options: [{ label: 'x' }, { label: 'y' }], multiple: false },
      ] },
    })
    await until(() => of('agent_question').length === 1)
    const q = of('agent_question')[0].request
    expect(q).toMatchObject({ who: 'OpenCode', kind: 'question', sessionId: 'ses_u' })
    expect((await w.snapshot()).sessions[0]).toMatchObject({ id: 'opencode:ses_u', state: 'asks' })
    expect(w.answerQuestion(q.id, { 'Second?': 'y', 'First?': 'a' })).toBe(true)
    await until(() => of('agent_question_resolved').length === 1)
    expect(brain.replyForeignQuestion).toHaveBeenCalledWith({ id: 'que_1', sessionId: 'ses_u', directory: '/w' }, [['a'], ['y']])
    expect(of('agent_question_resolved')[0]).toEqual({ type: 'agent_question_resolved', id: q.id })
  })

  it('permission.replied / question.rejected from the TUI resolve the card', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const brain = makeBrain()
    const { w, of } = setup({ brain })
    await w.start()
    brain.onForeignPermission!(permEv() as never)
    await until(() => of('permission_request').length === 1)
    brain.onForeignEvent!({ type: 'permission.replied', sessionId: 'ses_u', directory: '/w', properties: { sessionID: 'ses_u', requestID: 'per_1', reply: 'once' } })
    await until(() => of('permission_resolved').length === 1)
    expect(of('permission_resolved')[0].reply).toBe('expired')
  })

  it('gated by watch.opencode: off → nothing surfaces', async () => {
    writeSettings({ watch: { claude: true, opencode: false } })
    const brain = makeBrain()
    const { w, of } = setup({ brain })
    await w.start()
    brain.onForeignPermission!(permEv() as never)
    await new Promise((r) => setTimeout(r, 60))
    expect(of('permission_request')).toHaveLength(0)
  })

  it('stop() detaches the brain callbacks', async () => {
    writeSettings()
    const brain = makeBrain()
    const { w } = setup({ brain })
    await w.start()
    expect(brain.onForeignPermission).toBeTypeOf('function')
    await w.stop()
    expect(brain.onForeignPermission).toBeNull()
    expect(brain.onForeignEvent).toBeNull()
  })
})

describe('DaemonAgentWatch · snapshot', () => {
  it('has sessions, aw- approvals, questions and status', async () => {
    writeSettings()
    const brain = makeBrain()
    const { w, of } = setup({ brain })
    await w.start()
    brain.onForeignPermission!({ id: 'per_1', sessionId: 'ses_u', directory: '/w', kind: 'bash', patterns: ['ls'], always: [], action: 'x', askedAt: 1 })
    brain.onForeignEvent!({ type: 'question.asked', sessionId: 'ses_v', directory: '/w', properties: { id: 'que_1', sessionID: 'ses_v', questions: [{ question: 'Q?', options: [{ label: 'a' }] }] } })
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
  const dbWith = (rows: Record<string, unknown>) => () => ({ prepare: () => ({ get: (id: string) => rows[id] }) })

  it('P2.2: a missing row is retried once after the delay before surfacing (child of own → dropped)', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const brain = makeBrain()
    const rows: Record<string, unknown> = {}
    const { w, of } = setup({ brain, openDb: dbWith(rows), extra: { retryDelayMs: 40 } as never })
    await w.start()
    brain.onForeignPermission!(perm())
    setTimeout(() => { rows.ses_new = { parent_id: 'ses_own' } }, 15)
    await new Promise((r) => setTimeout(r, 200))
    expect(of('permission_request')).toHaveLength(0)
  })

  it('P2.2: still missing after the retry → surfaces', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const brain = makeBrain()
    const { w, of } = setup({ brain, openDb: dbWith({}), extra: { retryDelayMs: 20 } as never })
    await w.start()
    brain.onForeignPermission!(perm())
    await until(() => of('permission_request').length === 1)
  })

  it('P2.8: fail-open when openDb is null or throws', async () => {
    for (const openDb of [() => null, () => { throw new Error('x') }]) {
      writeSettings({ watch: { claude: false, opencode: true } })
      const brain = makeBrain()
      const { w, of } = setup({ brain, openDb, extra: { retryDelayMs: 5 } as never })
      await w.start()
      brain.onForeignPermission!(perm())
      await until(() => of('permission_request').length === 1)
      await w.stop()
    }
  })

  it('P2.8: a two-level parent chain to an own session is dropped', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const brain = makeBrain()
    const { w, of } = setup({ brain, openDb: dbWith({ ses_gc: { parent_id: 'ses_c' }, ses_c: { parent_id: 'ses_own' } }), extra: { retryDelayMs: 5 } as never })
    await w.start()
    brain.onForeignPermission!(perm({ sessionId: 'ses_gc' }))
    await new Promise((r) => setTimeout(r, 100))
    expect(of('permission_request')).toHaveLength(0)
  })

  it('P2.8: openReadonlyDb returns null for a missing file', () => {
    expect(openReadonlyDb(path.join(dir, 'nope.db'))).toBeNull()
  })

  it('P2.4: stop() records an in-flight answer as could-not-send', async () => {
    writeSettings({ watch: { claude: false, opencode: true } })
    const brain = makeBrain({ replyForeignPermission: vi.fn(() => new Promise<boolean>(() => {})) } as never)
    const { w, of, updates } = setup({ brain })
    await w.start()
    brain.onForeignPermission!(perm({ sessionId: 'ses_u' }))
    await until(() => of('permission_request').length === 1)
    const id = of('permission_request')[0].request.id
    w.reply(id, 'once')
    writeSettings({ watch: { claude: false, opencode: false } })
    await until(() => of('permission_resolved').length === 1)
    expect(updates.find(([r]) => r === `perm-${id}`)?.[1]).toMatchObject({ status: 'failed', detail: 'Could not send the answer' })
  })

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
