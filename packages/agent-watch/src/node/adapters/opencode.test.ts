import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createOpencodeAdapter } from './opencode.js'
import { OPENCODE_PLUGIN_MARKER, opencodePluginSource } from './opencode-plugin.js'
import { backupsDir, hookSocketPath, opencodePluginPath } from '../paths.js'
import type { HookCall } from '../hook-server.js'

let home: string
let dirs: string[] = []
beforeEach(() => {
  home = fs.mkdtempSync('/tmp/aw-oc-')
  dirs.push(home)
})
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  dirs = []
})
const adapter = (openDb?: any) =>
  createOpencodeAdapter({ home, run: async () => ({ stdout: '1.18.34\n', code: 0 }), ...(openDb ? { openDb } : {}) })
const call = (type: string, properties: unknown, term?: string): HookCall => ({
  agent: 'opencode',
  wait: 600,
  body: { type, properties, directory: '/w/proj' },
  ...(term ? { term } : {}),
})
const file = () => opencodePluginPath(home)

describe('opencode plugin source', () => {
  const src = opencodePluginSource('/tmp/x/hook.sock')
  it('starts with the marker and guards AGENT_WATCH_SKIP before any fetch', () => {
    expect(src.split('\n')[0]).toBe(OPENCODE_PLUGIN_MARKER)
    expect(src.indexOf('AGENT_WATCH_SKIP')).toBeGreaterThan(-1)
    expect(src.indexOf('AGENT_WATCH_SKIP')).toBeLessThan(src.indexOf('fetch'))
    expect(src).toContain('X-Wait')
    expect(src).toContain('postSessionIdPermissionsPermissionId')
    expect(src).toContain('/question/{requestID}/reply')
  })
  it('parses as an ES module and bakes in a path containing a space, single-escaped', async () => {
    const sock = '/tmp/App Support/AgentNotch/hook.sock'
    const s = opencodePluginSource(sock)
    expect(s).toContain(`const SOCKET = ${JSON.stringify(sock)}`)
    expect(s).not.toContain('\\\\')
    // eslint-disable-next-line no-new-func
    new Function(s.replace(/^export const /m, 'const '))
    const mod = await import(`data:text/javascript;base64,${Buffer.from(s).toString('base64')}`)
    process.env.AGENT_WATCH_SKIP = '1'
    try {
      expect(await mod.AgentNotch({ client: {}, directory: '/x' })).toEqual({})
    } finally {
      delete process.env.AGENT_WATCH_SKIP
    }
    const hooks = await mod.AgentNotch({ client: {}, directory: '/x' })
    expect(typeof hooks.event).toBe('function')
    await hooks.event({ event: { type: 'session.idle', properties: {} } }) // no socket: silent
  })
})

describe('opencode install / remove / status', () => {
  it('missing → not_installed; install writes 0644 with our source; status installed', () => {
    const a = adapter()
    expect(a.status(home)).toBe('not_installed')
    a.install(home)
    expect(fs.readFileSync(file(), 'utf8')).toBe(opencodePluginSource(hookSocketPath(home)))
    expect(fs.statSync(file()).mode & 0o777).toBe(0o644)
    expect(a.status(home)).toBe('installed')
    expect(a.plan(home).alreadyInstalled).toBe(true)
  })
  it('marker with different text → outdated; reinstall fixes it without a backup', () => {
    const a = adapter()
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    fs.writeFileSync(file(), `${OPENCODE_PLUGIN_MARKER}\n// old\n`)
    expect(a.status(home)).toBe('outdated')
    a.install(home)
    expect(a.status(home)).toBe('installed')
    expect(fs.existsSync(backupsDir(home))).toBe(false)
  })
  it('a non-marker file is not_installed, is backed up on install, and remove refuses it', () => {
    const a = adapter()
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    fs.writeFileSync(file(), 'export default 1\n')
    expect(a.status(home)).toBe('not_installed')
    expect(() => a.remove(home)).toThrow(/refusing/)
    expect(fs.readFileSync(file(), 'utf8')).toBe('export default 1\n')
    a.install(home)
    const backups = fs.readdirSync(backupsDir(home))
    expect(backups).toHaveLength(1)
    expect(fs.readFileSync(path.join(backupsDir(home), backups[0]), 'utf8')).toBe('export default 1\n')
    expect(a.status(home)).toBe('installed')
  })
  it('remove deletes our file and is a no-op when missing', () => {
    const a = adapter()
    a.remove(home)
    a.install(home)
    a.remove(home)
    expect(fs.existsSync(file())).toBe(false)
  })
  it('detect uses the injected runner', async () => {
    expect(await adapter().detect()).toEqual({ installed: true, version: '1.18.34' })
    const none = createOpencodeAdapter({ home, run: async () => ({ stdout: '', code: 127 }) })
    expect(await none.detect()).toEqual({ installed: false })
  })
})

describe('opencode parse', () => {
  const ask = (id: string, permission: string, patterns: string[], always: string[] = []) =>
    call('permission.asked', { id, sessionID: 'ses_1', permission, patterns, metadata: {}, always, tool: { messageID: 'm', callID: 'c' } }, 'w0t0p0:ABC')
  it('permission.asked → approval', () => {
    const [e] = adapter().parse(ask('per_1', 'bash', ['ls', '-la'], ['ls *']))
    expect(e).toMatchObject({
      kind: 'approval', sessionId: 'ses_1', cwd: '/w/proj', term: 'w0t0p0:ABC', title: 'bash', detail: 'ls -la',
      canAnswer: true, canAlways: true, nativeId: 'per_1',
    })
    expect((adapter().parse(ask('p2', 'bash', ['x']))[0] as any).canAlways).toBe(false)
  })
  it('two asks for one command → two approvals', () => {
    const a = adapter()
    const evs = [...a.parse(ask('per_a', 'external_directory', ['/etc/*'])), ...a.parse(ask('per_b', 'bash', ['cat /etc/hosts']))]
    expect(evs.map((e: any) => e.nativeId)).toEqual(['per_a', 'per_b'])
  })
  it('question.asked → question', () => {
    const [e] = adapter().parse(
      call('question.asked', {
        id: 'que_1', sessionID: 'ses_1',
        questions: [{ question: 'Which?', header: 'H', options: [{ label: 'A', description: 'a' }, { label: 'B' }], multiple: true }],
      }),
    )
    expect(e).toMatchObject({
      kind: 'question', sessionId: 'ses_1', nativeId: 'que_1',
      questions: [{ question: 'Which?', header: 'H', options: ['A', 'B'], multiSelect: true }],
    })
  })
  it('replied / rejected → resolved', () => {
    const a = adapter()
    expect(a.parse(call('permission.replied', { sessionID: 's', requestID: 'per_1', reply: 'once' }))).toEqual([{ kind: 'resolved', nativeId: 'per_1' }])
    expect(a.parse(call('question.replied', { sessionID: 's', requestID: 'que_1', answers: [] }))).toEqual([{ kind: 'resolved', nativeId: 'que_1' }])
    expect(a.parse(call('question.rejected', { sessionID: 's', requestID: 'que_2' }))).toEqual([{ kind: 'resolved', nativeId: 'que_2' }])
  })
  it('session.status busy → working, idle → idle; session.idle → idle', () => {
    const a = adapter()
    expect(a.parse(call('session.status', { sessionID: 's', status: { type: 'busy' } }))[0]).toMatchObject({ kind: 'session', state: 'working', sessionId: 's', cwd: '/w/proj' })
    expect(a.parse(call('session.status', { sessionID: 's', status: { type: 'idle' } }))[0]).toMatchObject({ state: 'idle' })
    expect(a.parse(call('session.status', { sessionID: 's', status: { type: 'retry' } }))[0]).toMatchObject({ state: 'working' })
    expect(a.parse(call('session.idle', { sessionID: 's' }))[0]).toMatchObject({ state: 'idle' })
  })
  it('garbage gives []', () => {
    const a = adapter()
    for (const body of [null, 'x', {}, { type: 'permission.asked' }, { type: 'foo', properties: {} }]) {
      expect(a.parse({ agent: 'opencode', wait: 1, body })).toEqual([])
    }
  })
})

describe('opencode encode', () => {
  const a = adapter()
  const approval = a.parse(call('permission.asked', { id: 'p', sessionID: 's', permission: 'bash', patterns: [], always: [] }))[0]
  const question = a.parse(
    call('question.asked', {
      id: 'q', sessionID: 's',
      questions: [{ question: 'One?', options: [{ label: 'x' }] }, { question: 'Two?', options: [{ label: 'y' }, { label: 'z' }] }],
    }),
  )[0]
  it('reply / answers / release', () => {
    expect(a.encode(approval, { reply: 'always' })).toEqual({ reply: 'always' })
    expect(a.encode(approval, { release: true })).toBeNull()
    expect(a.encode(question, { release: true })).toBeNull()
  })
  it('answers are one label array per question, in question order', () => {
    expect(a.encode(question, { answers: { 'Two?': 'z', 'One?': 'x' } })).toEqual({ answers: [['x'], ['z']] })
  })
  it('all-empty answers → null (the terminal keeps the question)', () => {
    expect(a.encode(question, { answers: {} })).toBeNull()
    expect(a.encode(question, { answers: { 'Nope?': 'x' } })).toBeNull()
    expect(a.encode(question, { answers: { 'Two?': 'z' } })).toEqual({ answers: [[], ['z']] })
  })
})

describe('opencode readSessionInfo', () => {
  const db = (row: unknown, seen?: { sql?: string; arg?: unknown; file?: string }) => (f: string) => {
    if (seen) seen.file = f
    return { prepare: (sql: string) => ({ get: (...a: unknown[]) => { if (seen) { seen.sql = sql; seen.arg = a[0] } return row } }) }
  }
  it('real OpenCode shape {id, providerID} (string and object) → provider/model', () => {
    const real = { id: 'nemotron-3.5-super-vl-free', providerID: 'opencode' }
    expect(adapter(db({ model: JSON.stringify(real), time_updated: 5 })).readSessionInfo('s')).toEqual({ model: 'opencode/nemotron-3.5-super-vl-free', updatedAt: 5 })
    expect(adapter(db({ model: real, time_updated: 5 })).readSessionInfo('s')).toEqual({ model: 'opencode/nemotron-3.5-super-vl-free', updatedAt: 5 })
    expect(adapter(db({ model: JSON.stringify({ id: 'solo' }), time_updated: 5 })).readSessionInfo('s')?.model).toBe('solo')
  })
  it('JSON model → provider/model, plain text kept, time in ms', () => {
    const seen: any = {}
    const a = adapter(db({ model: JSON.stringify({ providerID: 'anthropic', modelID: 'sonnet-5' }), time_updated: 1760000000000 }, seen))
    expect(a.readSessionInfo('ses_1')).toEqual({ model: 'anthropic/sonnet-5', updatedAt: 1760000000000 })
    expect(seen.sql).toBe('SELECT model, time_updated FROM session WHERE id = ?')
    expect(seen.arg).toBe('ses_1')
    expect(seen.file).toBe(path.join(home, '.local', 'share', 'opencode', 'opencode.db'))
    expect(adapter(db({ model: 'gpt-x', time_updated: 5 })).readSessionInfo('s')).toEqual({ model: 'gpt-x', updatedAt: 5 })
  })
  it('never throws; null when unknown', () => {
    expect(adapter().readSessionInfo('s')).toBeNull()
    expect(adapter(db(undefined)).readSessionInfo('s')).toBeNull()
    expect(adapter(() => { throw new Error('boom') }).readSessionInfo('s')).toBeNull()
  })
})

describe('opencode plugin, executed', () => {
  const SOCK = '/tmp/x y/hook.sock'
  const load = async () =>
    import(`data:text/javascript;base64,${Buffer.from(opencodePluginSource(SOCK)).toString('base64')}`)
  const tick = () => new Promise((r) => setTimeout(r, 20))
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })
  const mkClient = () => ({ postSessionIdPermissionsPermissionId: vi.fn(), _client: { post: vi.fn() } })
  const stub = (bodyFor: (type: string) => string | Error) => {
    const calls: { url: string; init: any }[] = []
    globalThis.fetch = (async (url: any, init: any) => {
      calls.push({ url, init })
      const r = bodyFor(JSON.parse(init.body).type)
      if (r instanceof Error) throw r
      return { text: async () => r }
    }) as any
    return calls
  }
  const permEv = { type: 'permission.asked', properties: { id: 'p1', sessionID: 's1' } }
  const quesEv = { type: 'question.asked', properties: { id: 'q1', sessionID: 's1' } }

  it('answers permission and question through the client; posts with unix socket and waits', async () => {
    const calls = stub((t) => (t === 'permission.asked' ? '{"reply":"once"}' : t === 'question.asked' ? '{"answers":[["A"]]}' : ''))
    const client = mkClient()
    const mod = await load()
    const plug = await mod.AgentNotch({ client, directory: '/d' })
    await plug.event({ event: permEv })
    await plug.event({ event: quesEv })
    await plug.event({ event: { type: 'session.status', properties: { sessionID: 's1', status: { type: 'busy' } } } })
    await tick()
    expect(client.postSessionIdPermissionsPermissionId).toHaveBeenCalledWith({ path: { id: 's1', permissionID: 'p1' }, body: { response: 'once' } })
    expect(client._client.post).toHaveBeenCalledWith({ url: '/question/{requestID}/reply', path: { requestID: 'q1' }, body: { answers: [['A']] } })
    expect(calls.map((c) => c.init.headers['X-Wait'])).toEqual(['600', '600', '1'])
    for (const c of calls) {
      expect(c.init.unix).toBe(SOCK)
      expect(c.init.headers['X-Agent']).toBe('opencode')
    }
    expect(JSON.parse(calls[0].init.body)).toEqual({ ...permEv, directory: '/d' })
  })
  it('an empty-body 200 or a rejecting fetch → no client call, no throw', async () => {
    for (const mode of ['empty', 'reject']) {
      stub(() => (mode === 'empty' ? '' : new Error('down')))
      const client = mkClient()
      const plug = await (await load()).AgentNotch({ client, directory: '/d' })
      await expect(plug.event({ event: permEv })).resolves.toBeUndefined()
      await expect(plug.event({ event: quesEv })).resolves.toBeUndefined()
      await tick()
      expect(client.postSessionIdPermissionsPermissionId).not.toHaveBeenCalled()
      expect(client._client.post).not.toHaveBeenCalled()
    }
  })
  it('an all-empty answers array does not post a question reply', async () => {
    stub(() => '{"answers":[[],[]]}')
    const client = mkClient()
    const plug = await (await load()).AgentNotch({ client, directory: '/d' })
    await plug.event({ event: quesEv })
    await tick()
    expect(client._client.post).not.toHaveBeenCalled()
  })
})

describe('opencode Reach Yuri', () => {
  const cfg = () => path.join(home, '.config', 'opencode', 'opencode.json')
  const URL = 'http://127.0.0.1:4198/mcp'
  const reach = { url: URL, token: 'tok-secret-123' }
  const write = (o: unknown) => {
    fs.mkdirSync(path.dirname(cfg()), { recursive: true })
    fs.writeFileSync(cfg(), JSON.stringify(o, null, 2) + '\n')
  }
  const read = () => JSON.parse(fs.readFileSync(cfg(), 'utf8'))

  it('install adds only mcp["yuri-notch"], keeping the rest, with a backup', async () => {
    write({ theme: 'x', mcp: { other: { type: 'local', command: ['a'] } } })
    await adapter().installReach!(home, reach)
    const j = read()
    expect(j.theme).toBe('x')
    expect(j.mcp.other).toEqual({ type: 'local', command: ['a'] })
    expect(j.mcp['yuri-notch']).toEqual({ type: 'remote', url: URL, enabled: true, headers: { Authorization: 'Bearer tok-secret-123' } })
    expect(fs.readdirSync(backupsDir(home)).some((f) => f.startsWith('opencode-'))).toBe(true)
  })

  it('status: not_installed / installed / outdated on a different url', async () => {
    const a = adapter()
    expect(await a.reachStatus!(home, URL)).toBe('not_installed')
    await a.installReach!(home, reach)
    expect(await a.reachStatus!(home, URL)).toBe('installed')
    expect(await a.reachStatus!(home, 'http://127.0.0.1:4199/mcp')).toBe('outdated')
  })

  it('remove deletes only our key; the file deep-equals the original', async () => {
    const orig = { theme: 'x', mcp: { other: { type: 'local', command: ['a'] } } }
    write(orig)
    const a = adapter()
    await a.installReach!(home, reach)
    await a.removeReach!(home)
    expect(read()).toEqual(orig)
    expect(await a.reachStatus!(home, URL)).toBe('not_installed')
  })

  it('remove drops the mcp key we created, and the file if we created it and it is empty', async () => {
    write({ theme: 'x' })
    const a = adapter()
    await a.installReach!(home, reach)
    await a.removeReach!(home)
    expect(read()).toEqual({ theme: 'x' })
    fs.rmSync(cfg())
    await a.installReach!(home, reach)
    await a.removeReach!(home)
    expect(fs.existsSync(cfg())).toBe(false)
  })

  it('a file the user created is kept (as {}) when it ends up empty', async () => {
    write({})
    const a = adapter()
    await a.installReach!(home, reach)
    await a.removeReach!(home)
    expect(read()).toEqual({})
  })

  it('refuses a non-object or invalid config and leaves it untouched', async () => {
    fs.mkdirSync(path.dirname(cfg()), { recursive: true })
    fs.writeFileSync(cfg(), '[1]')
    await expect(adapter().installReach!(home, reach)).rejects.toThrow(/not a JSON object/)
    fs.writeFileSync(cfg(), '{ nope')
    await expect(adapter().installReach!(home, reach)).rejects.toThrow(/not valid JSON/)
    expect(fs.readFileSync(cfg(), 'utf8')).toBe('{ nope')
  })

  it('writes through a symlinked config', async () => {
    const real = path.join(home, 'dotfiles', 'opencode.json')
    fs.mkdirSync(path.dirname(real), { recursive: true })
    fs.writeFileSync(real, '{}')
    fs.mkdirSync(path.dirname(cfg()), { recursive: true })
    fs.symlinkSync(real, cfg())
    await adapter().installReach!(home, reach)
    expect(fs.lstatSync(cfg()).isSymbolicLink()).toBe(true)
    expect(JSON.parse(fs.readFileSync(real, 'utf8')).mcp['yuri-notch'].url).toBe(URL)
  })

  it('plan never shows the token and says what is written', () => {
    const p = adapter().planReach!(home, URL)
    const text = p.summary.join('\n')
    expect(text).toContain(URL)
    expect(text).toContain('Bearer ••••')
    expect(text).not.toContain('tok-secret')
    expect(p.file).toBe(cfg())
    expect(p.alreadyInstalled).toBe(false)
  })

  it('tightens a 0644 config to 0600 on install and restores the original mode on remove', async () => {
    write({ theme: 'x' })
    fs.chmodSync(cfg(), 0o644)
    const a = adapter()
    await a.installReach!(home, reach)
    expect(fs.statSync(cfg()).mode & 0o777).toBe(0o600)
    await a.removeReach!(home)
    expect(fs.statSync(cfg()).mode & 0o777).toBe(0o644)
  })

  it('planReach warns when opencode.jsonc exists', () => {
    fs.mkdirSync(path.dirname(cfg()), { recursive: true })
    fs.writeFileSync(path.join(path.dirname(cfg()), 'opencode.jsonc'), '{}')
    expect(adapter().planReach!(home, URL).summary.join('\n')).toContain(
      'OpenCode also has opencode.jsonc; Yuri adds its entry to opencode.json, which OpenCode merges.',
    )
  })

  it('reinstall with a new token replaces the entry', async () => {
    const a = adapter()
    await a.installReach!(home, reach)
    await a.installReach!(home, { url: URL, token: 'new' })
    expect(read().mcp['yuri-notch'].headers.Authorization).toBe('Bearer new')
    await a.removeReach!(home)
    expect(fs.existsSync(cfg())).toBe(false)
  })
})
