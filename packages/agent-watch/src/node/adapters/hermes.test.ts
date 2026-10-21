import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createHermesAdapter } from './hermes.js'
import { backupsDir, bridgePath, installedDir } from '../paths.js'
import type { HookCall } from '../hook-server.js'

let home: string
let dirs: string[] = []
beforeEach(() => {
  home = fs.mkdtempSync('/tmp/aw-hermes-')
  dirs.push(home)
})
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  dirs = []
})
const adapter = (openDb?: any, run?: any) =>
  createHermesAdapter({ home, run: run ?? (async () => ({ stdout: 'Hermes Agent v0.9.1\n', code: 0 })), ...(openDb ? { openDb } : {}) })
const call = (body: unknown, term?: string): HookCall => ({ agent: 'hermes', wait: 3, body, ...(term ? { term } : {}) })
const cfg = () => path.join(home, '.hermes', 'config.yaml')
const write = (text: string) => {
  fs.mkdirSync(path.dirname(cfg()), { recursive: true })
  fs.writeFileSync(cfg(), text)
}
const read = () => fs.readFileSync(cfg(), 'utf8')
const START = '# >>> agent-notch (managed by Yuri — remove via the notch)'
const END = '# <<< agent-notch'
const EVENTS = ['on_session_start', 'pre_llm_call', 'post_llm_call', 'on_session_end', 'on_session_finalize']

describe('hermes capabilities / detect', () => {
  it('reports honest static capabilities', () => {
    expect(adapter().capabilities).toEqual({ watch: true, approve: false, send: 'iterm', launch: true, reachYuri: false })
    expect(adapter().agent).toBe('hermes')
    expect((adapter() as any).installReach).toBeUndefined()
  })
  it('detects via --version and degrades to not installed', async () => {
    const seen: string[][] = []
    const a = adapter(undefined, async (cmd: string, args: string[]) => { seen.push([cmd, ...args]); return { stdout: 'Hermes Agent v0.9.1\n', code: 0 } })
    expect((await a.detect()).installed).toBe(true)
    expect(seen).toEqual([['hermes', '--version']])
    expect((await adapter(undefined, async () => ({ stdout: '', code: 127 })).detect()).installed).toBe(false)
    expect((await adapter(undefined, async () => { throw new Error('ENOENT') }).detect()).installed).toBe(false)
  })
})

describe('hermes install', () => {
  const cmd = () => `'${bridgePath(home)}' hermes 3`
  const block = () =>
    [
      START,
      'hooks:',
      ...EVENTS.flatMap((e) => [`  ${e}:`, `    - command: "${cmd()}"`, '      timeout: 5']),
      END,
      '',
    ].join('\n')

  it('on a missing file creates it with only the marked block, and remove deletes it again', () => {
    const a = adapter()
    expect(a.status(home)).toBe('not_installed')
    a.install(home)
    expect(read()).toBe(block())
    expect(read()).not.toContain('pre_tool_call')
    expect(a.status(home)).toBe('installed')
    expect(fs.existsSync(bridgePath(home))).toBe(true)
    expect(fs.existsSync(path.join(installedDir(home), 'hermes.json'))).toBe(true)
    a.remove(home)
    expect(fs.existsSync(cfg())).toBe(false)
    expect(a.status(home)).toBe('not_installed')
    expect(fs.existsSync(path.join(installedDir(home), 'hermes.json'))).toBe(false)
  })

  it.each([
    ['trailing newline', 'model: x\nterminal:\n  cwd: .\n'],
    ['no trailing newline', 'model: x\nterminal:\n  cwd: .'],
    ['comments only', '# hooks: are described below\n# nothing here\n'],
    ['empty file', ''],
    ['CRLF', 'model: x\r\nfoo: 1\r\n'],
  ])('file without hooks (%s): appends the block, backs up, and remove restores the exact bytes', (_n, orig) => {
    write(orig)
    const a = adapter()
    a.install(home)
    const after = read()
    expect(after.startsWith(orig)).toBe(true)
    expect(after).toContain(START)
    expect(a.status(home)).toBe('installed')
    const backups = fs.readdirSync(backupsDir(home)).filter((f) => f.startsWith('hermes-'))
    expect(backups).toHaveLength(1)
    expect(fs.readFileSync(path.join(backupsDir(home), backups[0]!), 'utf8')).toBe(orig)
    a.remove(home)
    expect(read()).toBe(orig)
  })

  it('install is idempotent: a second install leaves one block', () => {
    write('a: 1\n')
    const a = adapter()
    a.install(home)
    const once = read()
    a.install(home)
    expect(read()).toBe(once)
    expect(read().split(START).length).toBe(2)
    a.remove(home)
    expect(read()).toBe('a: 1\n')
  })

  it('REFUSES when the file already has a top-level hooks: key; the file is untouched and the message has the lines', () => {
    const orig = 'model: x\nhooks:\n  on_session_end:\n    - command: "/me/mine.sh"\n'
    write(orig)
    const a = adapter()
    let err: Error | null = null
    try { a.install(home) } catch (e) { err = e as Error }
    expect(err).toBeInstanceOf(Error)
    for (const e of EVENTS) expect(err!.message).toContain(`${e}:`)
    expect(err!.message).toContain(`command: "${cmd()}"`)
    expect(err!.message).toContain('timeout: 5')
    expect(err!.message).toContain('hooks:')
    expect(read()).toBe(orig)
    expect(a.status(home)).toBe('not_installed')
    expect(fs.existsSync(backupsDir(home)) ? fs.readdirSync(backupsDir(home)).filter((f) => f.startsWith('hermes-')) : []).toHaveLength(0)
    expect(fs.existsSync(path.join(installedDir(home), 'hermes.json'))).toBe(false)
  })

  it.each(['"hooks":\n  a: 1\n', "'hooks': {}\n", ' hooks: 1\n'.trim() + '\n'])('refuses a quoted or plain key %j', (orig) => {
    write('a: 1\n' + orig)
    expect(() => adapter().install(home)).toThrow(/hooks:/)
    expect(read()).toBe('a: 1\n' + orig)
  })

  it('plan is blocked (with the paste lines) when the user has hooks, and not otherwise', () => {
    const a = adapter()
    expect(a.plan(home).blocked).toBeFalsy()
    write('hooks:\n  on_session_end: []\n')
    const p = a.plan(home)
    expect(p.blocked).toBe(true)
    expect(p.blockedReason).toMatch(/hooks/)
    expect(p.summary.join('\n')).toContain(`command: "${cmd()}"`)
    fs.rmSync(cfg())
    a.install(home)
    expect(a.plan(home).blocked).toBeFalsy() // our own block is not "user hooks"
  })

  it.each(['hooks: {}\n', 'hooks:\n', 'hooks: # none\n  on_session_end: []\n'])('refuses on %j too', (orig) => {
    write('a: 1\n' + orig)
    expect(() => adapter().install(home)).toThrow(/hooks:/)
    expect(read()).toBe('a: 1\n' + orig)
  })

  it('an indented or commented hooks: is not a top-level key', () => {
    write('a:\n  hooks: 1\n# hooks:\n')
    adapter().install(home)
    expect(read()).toContain(START)
  })

  it('plan: lists the events, the first-use consent note, and the refusal lines when hooks exist', () => {
    const a = adapter()
    const p = a.plan(home)
    expect(p.file).toBe(cfg())
    expect(p.alreadyInstalled).toBe(false)
    expect(p.add.map((x) => x.event)).toEqual(EVENTS)
    expect(p.add.every((x) => x.command === cmd() && x.timeout === 5)).toBe(true)
    expect(p.summary.join('\n')).toMatch(/asks once/i)
    a.install(home)
    expect(a.plan(home).alreadyInstalled).toBe(true)
    a.remove(home)
    write('hooks:\n  on_session_end: []\n')
    const q = a.plan(home)
    expect(q.alreadyInstalled).toBe(false)
    expect(q.summary.join('\n')).toMatch(/already has a hooks/i)
    expect(q.summary.join('\n')).toContain(`command: "${cmd()}"`)
  })

  it('remove after the user edited INSIDE the block removes the whole block and nothing outside', () => {
    const before = 'model: x\n'
    const after = 'other:\n  keep: me\n'
    write(before)
    const a = adapter()
    a.install(home)
    const withBlock = read()
    const edited = withBlock.replace('timeout: 5', 'timeout: 9\n      matcher: "mine"') + after
    fs.writeFileSync(cfg(), edited)
    expect(a.status(home)).toBe('outdated')
    a.remove(home)
    expect(read()).toBe(before + after)
  })

  it('remove keeps text the user added before and after the block, byte for byte', () => {
    write('a: 1\n')
    const a = adapter()
    a.install(home)
    const cur = read()
    const i = cur.indexOf(START)
    fs.writeFileSync(cfg(), cur.slice(0, i) + 'MID: 1\n\n' + cur.slice(i) + '\n# tail comment\nz: 2')
    a.remove(home)
    expect(read()).toBe('a: 1\nMID: 1\n\n\n# tail comment\nz: 2')
  })

  it('remove with no block, or no file, is a no-op', () => {
    const a = adapter()
    a.remove(home)
    write('a: 1\n')
    a.remove(home)
    expect(read()).toBe('a: 1\n')
  })

  it('status: a block whose command differs is outdated; an unreadable file is not installed', () => {
    write('a: 1\n')
    const a = adapter()
    a.install(home)
    fs.writeFileSync(cfg(), read().replace('hermes 3', 'hermes 4'))
    expect(a.status(home)).toBe('outdated')
    fs.rmSync(cfg())
    expect(a.status(home)).toBe('not_installed')
  })

  it('writes through a symlinked config.yaml and keeps its mode', () => {
    const real = path.join(home, 'dotfiles', 'hermes.yaml')
    fs.mkdirSync(path.dirname(real), { recursive: true })
    fs.writeFileSync(real, 'a: 1\n', { mode: 0o640 })
    fs.mkdirSync(path.dirname(cfg()), { recursive: true })
    fs.symlinkSync(real, cfg())
    const a = adapter()
    a.install(home)
    expect(fs.lstatSync(cfg()).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(real, 'utf8')).toContain(START)
    expect(fs.statSync(real).mode & 0o777).toBe(0o640)
    a.remove(home)
    expect(fs.readFileSync(real, 'utf8')).toBe('a: 1\n')
  })

  it('a home path with a quote or backslash stays a valid single shell word and YAML string', () => {
    const odd = path.join(home, "o'd \\ \"q\"")
    fs.mkdirSync(odd, { recursive: true })
    createHermesAdapter({ home: odd, run: async () => ({ stdout: '', code: 0 }) }).install(odd)
    const text = fs.readFileSync(path.join(odd, '.hermes', 'config.yaml'), 'utf8')
    const line = text.split('\n').find((l) => l.includes('command:'))!
    const yamlStr = line.slice(line.indexOf('"'))
    const decoded = JSON.parse(yamlStr) as string
    expect(decoded).toBe(`'${bridgePath(odd).replace(/'/g, `'\\''`)}' hermes 3`)
  })
})

describe('hermes config rewritten by Hermes (markers dropped)', () => {
  const cmd = () => `'${bridgePath(home)}' hermes 3`
  const dumped = (events: string[], quote: 'double' | 'single' = 'double') =>
    ['model: x', 'hooks:', ...events.flatMap((e) => [
      `  ${e}:`,
      quote === 'double' ? `  - command: "${cmd()}"` : `  - command: '${cmd().replace(/'/g, "''")}'`,
      '    timeout: 5',
    ]), 'foo: 1', ''].join('\n')

  it('status: all managed events present without markers is installed; some is outdated; none is not installed', () => {
    const a = adapter()
    write(dumped(EVENTS))
    expect(a.status(home)).toBe('installed')
    write(dumped(EVENTS, 'single'))
    expect(a.status(home)).toBe('installed')
    write(dumped(EVENTS.slice(0, 2)))
    expect(a.status(home)).toBe('outdated')
    write('model: x\nhooks:\n  on_session_start:\n  - command: "other"\n')
    expect(a.status(home)).toBe('not_installed')
  })

  it('install treats unmarked complete entries as installed: no refusal, file untouched, plan says already installed', () => {
    const a = adapter()
    write(dumped(EVENTS))
    const before = read()
    expect(a.plan!(home).alreadyInstalled).toBe(true)
    expect(a.plan!(home).blocked).toBeFalsy()
    expect(() => a.install(home)).not.toThrow()
    expect(read()).toBe(before)
    expect(fs.existsSync(backupsDir(home))).toBe(false)
  })

  it('install still refuses when the unmarked hooks are only partly ours', () => {
    write(dumped(EVENTS.slice(0, 2)))
    expect(() => adapter().install(home)).toThrow(/hooks:/)
  })

  it('remove without markers refuses with the exact lines, never rewrites YAML, and keeps the record', () => {
    const a = adapter()
    write('model: x\n')
    a.install(home)
    // Hermes re-dumps the file: markers gone, entries kept.
    write(dumped(EVENTS))
    const before = read()
    let msg = ''
    try { a.remove(home) } catch (e) { msg = (e as Error).message }
    expect(msg).toContain('Hermes rewrote its config; remove these lines yourself')
    expect(msg).toContain(`  - command: "${cmd()}"`)
    expect(read()).toBe(before)
    expect(fs.existsSync(path.join(installedDir(home), 'hermes.json'))).toBe(true)
    expect(a.status(home)).toBe('installed')
  })

  it('remove with markers present still removes just the block', () => {
    const a = adapter()
    write('a: 1\n')
    a.install(home)
    a.remove(home)
    expect(read()).toBe('a: 1\n')
  })
})

describe('hermes parse', () => {
  const base = { session_id: 'sess_1', cwd: '/w/p', tool_name: null, tool_input: null, extra: {} }
  it.each([
    ['on_session_start', 'idle'],
    ['pre_llm_call', 'working'],
    ['post_llm_call', 'idle'],
    ['on_session_end', 'idle'], // fires after every turn, not at exit
    ['on_session_finalize', 'ended'],
  ])('%s → %s', (name, state) => {
    const out = adapter().parse(call({ ...base, hook_event_name: name }, 'w0t0p0:ABC'))
    expect(out).toEqual([{ kind: 'session', sessionId: 'sess_1', cwd: '/w/p', state, at: expect.any(Number), term: 'w0t0p0:ABC' }])
  })
  it('takes the model from extra when present; cwd/term optional', () => {
    const out = adapter().parse(call({ hook_event_name: 'on_session_start', session_id: 's', extra: { model: 'gpt-x' } }))
    expect(out).toEqual([{ kind: 'session', sessionId: 's', state: 'idle', at: expect.any(Number), model: 'gpt-x' }])
  })
  it('falls back to extra.session_id', () => {
    const out = adapter().parse(call({ hook_event_name: 'pre_llm_call', extra: { session_id: 'z9' } }))
    expect(out[0]).toMatchObject({ sessionId: 'z9', state: 'working' })
  })
  it.each([
    [null], ['x'], [[]], [{}], [{ hook_event_name: 'pre_llm_call' }], [{ hook_event_name: 'pre_llm_call', session_id: '' }],
    [{ session_id: 's' }], [{ hook_event_name: 'subagent_stop', session_id: 's' }],
    [{ hook_event_name: 'pre_tool_call', session_id: 's', tool_name: 'terminal', tool_input: { command: 'ls' } }],
  ])('junk or unobserved payload %j gives no events', (b) => {
    expect(adapter().parse(call(b))).toEqual([])
  })
  it('encode prints nothing for anything', () => {
    const e = adapter().parse(call({ ...base, hook_event_name: 'pre_llm_call' }))[0]!
    expect(adapter().encode(e, { reply: 'once' })).toBeNull()
    expect(adapter().encode(e, { release: true })).toBeNull()
  })
})

describe('hermes readSessionInfo', () => {
  const dbWith = (row: unknown) => {
    const sqls: string[] = []
    return {
      sqls,
      db: { prepare: (sql: string) => { sqls.push(sql); return { get: () => row, all: () => [] } } },
    }
  }
  it('reads model and last activity (seconds → ms) from state.db', () => {
    fs.mkdirSync(path.join(home, '.hermes'), { recursive: true })
    fs.writeFileSync(path.join(home, '.hermes', 'state.db'), '')
    const f = dbWith({ model: 'claude-x', started_at: 1_700_000_000.5, last_at: 1_700_000_100.25 })
    const opened: string[] = []
    const a = adapter((p: string) => { opened.push(p); return f.db })
    expect(a.readSessionInfo('s1', '/w', home)).toEqual({ model: 'claude-x', updatedAt: 1_700_000_100_250 })
    expect(opened).toEqual([path.join(home, '.hermes', 'state.db')])
    expect(f.sqls[0]).toMatch(/FROM sessions/)
    expect(f.sqls[0]).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i)
  })
  it('falls back to started_at; null for unknown, missing db, or throwing db', () => {
    fs.mkdirSync(path.join(home, '.hermes'), { recursive: true })
    fs.writeFileSync(path.join(home, '.hermes', 'state.db'), '')
    expect(adapter(() => dbWith({ model: '', started_at: 100, last_at: null }).db).readSessionInfo('s', undefined, home)).toEqual({ updatedAt: 100_000 })
    expect(adapter(() => dbWith(undefined).db).readSessionInfo('s', undefined, home)).toBeNull()
    expect(adapter(() => null).readSessionInfo('s', undefined, home)).toBeNull()
    expect(adapter(() => { throw new Error('locked') }).readSessionInfo('s', undefined, home)).toBeNull()
    expect(adapter().readSessionInfo('s', undefined, home)).toBeNull()
  })
})
