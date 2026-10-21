import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createClaudeAdapter } from './claude.js'
import { bridgePath } from '../paths.js'
import type { HookCall } from '../hook-server.js'

let home: string
let dirs: string[] = []
beforeEach(() => {
  home = fs.mkdtempSync('/tmp/aw-claude-')
  dirs.push(home)
})
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  dirs = []
})
const adapter = () => createClaudeAdapter({ home, run: async () => ({ stdout: '2.1.287 (Claude Code)\n', code: 0 }) })
const call = (body: unknown, term?: string): HookCall => ({ agent: 'claude', wait: 5, body, ...(term ? { term } : {}) })

const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'SubagentStop', 'PreCompact', 'SessionEnd', 'PermissionRequest']
const fixture = () => ({
  hooks: Object.fromEntries(
    EVENTS.map((e) => [e, [{ hooks: [{ type: 'command', command: '/Users/x/.config/iterm2/cc-status' }] }]]),
  ),
  statusLine: { type: 'command', command: 'echo hi' },
  model: 'opus',
})
const settings = () => path.join(home, '.claude', 'settings.json')
const writeSettings = (v: unknown) => {
  fs.mkdirSync(path.dirname(settings()), { recursive: true })
  fs.writeFileSync(settings(), typeof v === 'string' ? v : JSON.stringify(v, null, 2))
}
const readSettings = () => JSON.parse(fs.readFileSync(settings(), 'utf8'))

const perm = {
  session_id: 's1',
  cwd: '/p/x',
  hook_event_name: 'PermissionRequest',
  tool_name: 'Bash',
  tool_input: { command: 'pnpm test' },
  permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'pnpm test' }] }],
}

describe('claude adapter parse / encode', () => {
  it('parses a PermissionRequest into an approval', () => {
    const [e] = adapter().parse(call(perm, 'w0t0p0:ABC'))
    expect(e).toMatchObject({
      kind: 'approval', sessionId: 's1', cwd: '/p/x', title: 'Bash', detail: 'pnpm test',
      canAnswer: true, canAlways: true, term: 'w0t0p0:ABC',
    })
  })

  it('canAlways is false without suggestions; detail falls back to file_path then JSON', () => {
    const a = adapter()
    const [w] = a.parse(call({ ...perm, tool_name: 'Write', tool_input: { file_path: '/a/b' }, permission_suggestions: undefined }))
    expect(w).toMatchObject({ detail: '/a/b', canAlways: false })
    const [j] = a.parse(call({ ...perm, tool_input: { x: 'y'.repeat(500) } }))
    expect((j as any).detail).toHaveLength(300)
  })

  it('encodes once / always / reject exactly', () => {
    const a = adapter()
    const [e] = a.parse(call(perm))
    expect(a.encode(e, { reply: 'once' })).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    })
    expect(a.encode(e, { reply: 'always' })).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'allow', updatedPermissions: perm.permission_suggestions },
      },
    })
    expect(a.encode(e, { reply: 'reject' })).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'deny', message: 'Denied from the notch.' },
      },
    })
    expect(a.encode(e, { release: true })).toBeNull()
  })

  it('parses AskUserQuestion and encodes answers keeping the questions', () => {
    const a = adapter()
    const tool_input = {
      questions: [
        { question: 'Which DB?', header: 'DB', multiSelect: false, options: [{ label: 'Postgres' }, { label: 'MySQL' }, { label: 'SQLite' }] },
      ],
    }
    const [q] = a.parse(call({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input }))
    expect(q).toMatchObject({
      kind: 'question',
      questions: [{ question: 'Which DB?', header: 'DB', options: ['Postgres', 'MySQL', 'SQLite'], multiSelect: false }],
    })
    expect(a.encode(q, { answers: { 'Which DB?': 'Postgres' } })).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: { ...tool_input, answers: { 'Which DB?': 'Postgres' } },
      },
    })
    expect(a.encode(q, { release: true })).toBeNull()
  })

  it('ignores PreToolUse for other tools', () => {
    expect(adapter().parse(call({ session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Bash' }))).toEqual([])
  })

  it('maps session events', () => {
    const a = adapter()
    const st = (n: string, extra = {}) => (a.parse(call({ session_id: 's', hook_event_name: n, ...extra }))[0] as any)?.state
    expect(st('UserPromptSubmit')).toBe('working')
    expect(st('Stop')).toBe('idle')
    expect(st('Notification', { notification_type: 'idle_prompt' })).toBe('waiting')
    expect(a.parse(call({ session_id: 's', hook_event_name: 'Notification', notification_type: 'other' }))).toEqual([])
    expect(st('SessionEnd')).toBe('ended')
    expect(a.parse(call({ session_id: 's', hook_event_name: 'SessionStart', model: 'opus' }))[0]).toMatchObject({
      state: 'idle', model: 'opus',
    })
  })

  it('gives [] for a payload with no session_id or a non-object body', () => {
    const a = adapter()
    expect(a.parse(call({ hook_event_name: 'Stop' }))).toEqual([])
    expect(a.parse(call(null))).toEqual([])
    expect(a.parse(call('x'))).toEqual([])
  })
})

describe('claude adapter install', () => {
  it('install/remove round-trips the user fixture; status flips', () => {
    const a = adapter()
    writeSettings(fixture())
    expect(a.status(home)).toBe('not_installed')
    a.install(home)
    expect(a.status(home)).toBe('installed')
    const cmd = `'${bridgePath(home)}' claude 310`
    expect(readSettings().hooks.PermissionRequest.at(-1).hooks[0].command).toBe(cmd)
    expect(readSettings().hooks.PreToolUse.at(-1).matcher).toBe('AskUserQuestion')
    expect(readSettings().hooks.Stop.at(-1).hooks[0]).toMatchObject({ timeout: 10 })
    expect(fs.existsSync(bridgePath(home))).toBe(true)
    a.remove(home)
    expect(a.status(home)).toBe('not_installed')
    expect(readSettings()).toEqual(fixture())
    expect(fs.existsSync(path.join(home, 'Library/Application Support/AgentNotch/installed/claude.json'))).toBe(false)
    expect(fs.existsSync(bridgePath(home))).toBe(true) // bridge is shared, never removed
  })

  it('on the iTerm fixture, install twice equals install once, and remove restores it', () => {
    const a = adapter()
    writeSettings(fixture())
    a.install(home)
    const once = readSettings()
    a.install(home)
    expect(readSettings()).toEqual(once)
    a.remove(home)
    expect(readSettings()).toEqual(fixture())
  })

  it('install twice then remove restores a file that had no hooks', () => {
    const a = adapter()
    const original = { model: 'opus' }
    writeSettings(original)
    a.install(home)
    a.install(home)
    a.remove(home)
    expect(readSettings()).toEqual(original)
  })

  it('install creates a missing settings file; remove leaves {}', () => {
    const a = adapter()
    a.install(home)
    expect(a.status(home)).toBe('installed')
    a.remove(home)
    expect(readSettings()).toEqual({})
  })

  it('remove with a missing or corrupt record removes our groups only', () => {
    const a = adapter()
    writeSettings(fixture())
    a.install(home)
    fs.writeFileSync(path.join(home, 'Library/Application Support/AgentNotch/installed/claude.json'), '{nope')
    a.remove(home)
    expect(readSettings()).toEqual(fixture())
  })

  it('status is outdated when an event is missing or a timeout differs', () => {
    const a = adapter()
    writeSettings(fixture())
    a.install(home)
    const s = readSettings()
    s.hooks.Stop.at(-1).hooks[0].timeout = 99
    writeSettings(s)
    expect(a.status(home)).toBe('outdated')
    const s2 = readSettings()
    s2.hooks.Stop.at(-1).hooks[0].timeout = 10
    s2.hooks.SessionEnd = s2.hooks.SessionEnd.slice(0, -1)
    writeSettings(s2)
    expect(a.status(home)).toBe('outdated')
  })

  it('status and plan do not throw on a malformed settings file', () => {
    const a = adapter()
    writeSettings('{ not json')
    expect(a.status(home)).toBe('not_installed')
    const p = a.plan(home)
    expect(p.alreadyInstalled).toBe(false)
    expect(p.summary.join('\n')).toContain('not valid JSON')
    expect(() => a.install(home)).toThrow()
    expect(fs.readFileSync(settings(), 'utf8')).toBe('{ not json')
  })

  it('plan lists the seven hooks', () => {
    const p = adapter().plan(home)
    expect(p.add).toHaveLength(7)
    expect(p.file).toBe(settings())
  })
})

describe('claude adapter detect / readSessionInfo', () => {
  it('detect uses the injected runner (version, and not-installed on failure)', async () => {
    expect(await adapter().detect()).toEqual({ installed: true, version: '2.1.287' })
    const bad = createClaudeAdapter({ home, run: async () => ({ stdout: '', code: 127 }) })
    expect((await bad.detect()).installed).toBe(false)
    const boom = createClaudeAdapter({ home, run: async () => { throw new Error('x') } })
    expect((await boom.detect()).installed).toBe(false)
  })

  it('reads the newest assistant model from the transcript tail', () => {
    const dir = path.join(home, '.claude', 'projects', '-p-my-app')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 's1.jsonl'),
      [
        JSON.stringify({ type: 'user', message: { content: 'hi' } }),
        JSON.stringify({ type: 'assistant', timestamp: '2026-10-20T10:00:00.000Z', message: { model: 'old-model' } }),
        JSON.stringify({ type: 'assistant', timestamp: '2026-10-20T11:00:00.000Z', message: { model: 'claude-opus-x' } }),
      ].join('\n') + '\n',
    )
    expect(adapter().readSessionInfo('s1', '/p/my_app'.replace('_', '/'), home)).toEqual({
      model: 'claude-opus-x',
      updatedAt: Date.parse('2026-10-20T11:00:00.000Z'),
    })
  })

  it('ignores the <synthetic> model and keeps the last real one', () => {
    const dir = path.join(home, '.claude', 'projects', '-p-syn')
    fs.mkdirSync(dir, { recursive: true })
    const rec = (model: string, ts: string) => JSON.stringify({ type: 'assistant', timestamp: ts, message: { model } })
    fs.writeFileSync(path.join(dir, 'a.jsonl'), [rec('claude-real', '2026-10-20T10:00:00.000Z'), rec('<synthetic>', '2026-10-20T11:00:00.000Z')].join('\n') + '\n')
    fs.writeFileSync(path.join(dir, 'b.jsonl'), rec('<synthetic>', '2026-10-20T11:00:00.000Z') + '\n')
    expect(adapter().readSessionInfo('a', '/p/syn', home)).toEqual({ model: 'claude-real', updatedAt: Date.parse('2026-10-20T11:00:00.000Z') })
    expect(adapter().readSessionInfo('b', '/p/syn', home)).not.toHaveProperty('model')
  })

  it('reports contextTokens (input + cache read + cache creation) from the newest assistant usage', () => {
    const dir = path.join(home, '.claude', 'projects', '-p-ctx')
    fs.mkdirSync(dir, { recursive: true })
    const rec = (tokens: number) =>
      JSON.stringify({ type: 'assistant', timestamp: '2026-10-20T11:00:00.000Z', message: { model: 'claude-sonnet-4', usage: { input_tokens: 4_000, cache_read_input_tokens: tokens, cache_creation_input_tokens: 10_000 } } })
    fs.writeFileSync(path.join(dir, 'a.jsonl'), rec(70_000) + '\n')
    fs.writeFileSync(path.join(dir, 'b.jsonl'), rec(400_000) + '\n')
    expect(adapter().readSessionInfo('a', '/p/ctx', home)).toMatchObject({ contextTokens: 84_000 })
    expect(adapter().readSessionInfo('b', '/p/ctx', home)).toMatchObject({ contextTokens: 414_000 })
    expect(adapter().readSessionInfo('a', '/p/ctx', home)).not.toHaveProperty('contextPct')
  })

  it('reads only the 64 KB tail: newest assistant wins over one in the skipped head', () => {
    const dir = path.join(home, '.claude', 'projects', '-p-big')
    fs.mkdirSync(dir, { recursive: true })
    const head = JSON.stringify({ type: 'assistant', timestamp: '2026-10-19T10:00:00.000Z', message: { model: 'head-model' } })
    const filler = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(1000) } })
    const tail = JSON.stringify({ type: 'assistant', timestamp: '2026-10-20T12:00:00.000Z', message: { model: 'tail-model' } })
    const lines = [head, ...Array(80).fill(filler), tail]
    const text = lines.join('\n') + '\n'
    expect(Buffer.byteLength(text)).toBeGreaterThan(64 * 1024)
    fs.writeFileSync(path.join(dir, 'big.jsonl'), text)
    expect(adapter().readSessionInfo('big', '/p/big', home)?.model).toBe('tail-model')
    // a head-only read (first 64 KB) would find only the old model, so the tail read is what matters
    const headOnly = text.slice(0, 64 * 1024).split('\n').filter((l) => l.includes('assistant'))
    expect(headOnly.map((l) => JSON.parse(l).message.model)).toEqual(['head-model'])
  })

  it('slugs dots and underscores to dashes in the project dir name', () => {
    const dir = path.join(home, '.claude', 'projects', '-p-my-app-x')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 's9.jsonl'),
      JSON.stringify({ type: 'assistant', timestamp: '2026-10-20T11:00:00.000Z', message: { model: 'm' } }) + '\n',
    )
    expect(adapter().readSessionInfo('s9', '/p/my.app_x', home)?.model).toBe('m')
  })

  it('returns null for a missing file, no cwd, or no assistant line', () => {
    const a = adapter()
    expect(a.readSessionInfo('nope', '/p/x', home)).toBeNull()
    expect(a.readSessionInfo('nope', undefined, home)).toBeNull()
    const dir = path.join(home, '.claude', 'projects', '-p-x')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'e.jsonl'), '{"type":"user"}\ngarbage\n')
    expect(a.readSessionInfo('e', '/p/x', home)).toBeNull()
  })
})

describe('claude Reach Yuri', () => {
  const URL = 'http://127.0.0.1:4198/mcp'
  const TOKEN = 'tok-secret-123'
  const claudeJson = () => path.join(home, '.claude.json')
  const fake = (codes: (number | null)[] = []) => {
    const calls: { cmd: string; args: string[] }[] = []
    const a = createClaudeAdapter({
      home,
      run: async (cmd, args) => {
        calls.push({ cmd, args })
        return { stdout: '', code: codes.length ? (codes.shift() as number | null) : 0 }
      },
    })
    return { a, calls }
  }

  it('install runs remove then add with an argv array, token only in the -H value', async () => {
    const { a, calls } = fake()
    await a.installReach!(home, { url: URL, token: TOKEN })
    expect(calls.map((c) => c.args)).toEqual([
      ['mcp', 'remove', '-s', 'user', 'yuri-notch'],
      ['mcp', 'add', '-s', 'user', '--transport', 'http', 'yuri-notch', URL, '-H', `Authorization: Bearer ${TOKEN}`],
    ])
    expect(calls.every((c) => c.cmd === 'claude')).toBe(true)
  })

  it('a failing add throws without leaking the token', async () => {
    const { a } = fake([1, 2])
    const err = await a.installReach!(home, { url: URL, token: TOKEN }).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toMatch(/claude mcp add failed/)
    expect((err as Error).message).not.toContain(TOKEN)
  })

  it('same url + same token and already installed: skips remove+add', async () => {
    fs.writeFileSync(claudeJson(), JSON.stringify({ mcpServers: { 'yuri-notch': { url: URL } } }))
    const { a, calls } = fake()
    await a.installReach!(home, { url: URL, token: TOKEN, sameToken: true })
    expect(calls).toEqual([])
    await a.installReach!(home, { url: URL, token: TOKEN })
    expect(calls.length).toBe(2)
  })

  it('add failing after the remove says the previous registration was removed', async () => {
    const { a } = fake([0, 1])
    await expect(a.installReach!(home, { url: URL, token: TOKEN })).rejects.toThrow(
      'The previous Yuri registration was removed; try Install again.',
    )
  })

  it('remove with no claude CLI throws a manual-command hint', async () => {
    const { a } = fake([null])
    await expect(a.removeReach!(home)).rejects.toThrow(
      "Couldn't run claude — remove it yourself with: claude mcp remove -s user yuri-notch",
    )
  })

  it('remove runs claude mcp remove -s user; non-zero is fine when nothing is registered', async () => {
    const { a, calls } = fake([1])
    await a.removeReach!(home)
    expect(calls[0].args).toEqual(['mcp', 'remove', '-s', 'user', 'yuri-notch'])
  })

  it('remove failing while still registered throws', async () => {
    fs.writeFileSync(claudeJson(), JSON.stringify({ mcpServers: { 'yuri-notch': { url: URL } } }))
    const { a } = fake([1])
    await expect(a.removeReach!(home)).rejects.toThrow(/claude mcp remove failed/)
  })

  it('status reads ~/.claude.json read-only: not_installed / installed / outdated', async () => {
    const { a } = fake()
    expect(await a.reachStatus!(home, URL)).toBe('not_installed')
    const body = JSON.stringify({ mcpServers: { 'yuri-notch': { type: 'http', url: URL } } })
    fs.writeFileSync(claudeJson(), body)
    expect(await a.reachStatus!(home, URL)).toBe('installed')
    expect(await a.reachStatus!(home, 'http://127.0.0.1:4199/mcp')).toBe('outdated')
    expect(fs.readFileSync(claudeJson(), 'utf8')).toBe(body)
    fs.writeFileSync(claudeJson(), '{ broken')
    expect(await a.reachStatus!(home, URL)).toBe('not_installed')
  })

  it('plan shows the command with a masked token and never writes', () => {
    const { a, calls } = fake()
    const p = a.planReach!(home, URL)
    const text = p.summary.join('\n')
    expect(text).toContain('claude mcp add -s user --transport http yuri-notch')
    expect(text).toContain('Bearer ••••')
    expect(text).not.toContain(TOKEN)
    expect(p.file).toBe(claudeJson())
    expect(calls).toEqual([])
  })
})
