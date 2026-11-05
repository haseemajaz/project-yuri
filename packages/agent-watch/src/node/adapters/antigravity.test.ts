import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createAntigravityAdapter } from './antigravity.js'
import { backupsDir, bridgePath, installedDir } from '../paths.js'
import type { HookCall } from '../hook-server.js'

let home: string
let dirs: string[] = []
beforeEach(() => {
  home = fs.mkdtempSync('/tmp/aw-agy-')
  dirs.push(home)
})
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  dirs = []
})
const adapter = (openDb?: any) =>
  createAntigravityAdapter({ home, run: async () => ({ stdout: '1.4.3\n', code: 0 }), ...(openDb ? { openDb } : {}) })
const call = (body: unknown, term?: string): HookCall => ({ agent: 'antigravity', wait: 3, body, ...(term ? { term } : {}) })
const hooksFile = () => path.join(home, '.gemini', 'config', 'hooks.json')
const write = (v: unknown) => {
  fs.mkdirSync(path.dirname(hooksFile()), { recursive: true })
  fs.writeFileSync(hooksFile(), typeof v === 'string' ? v : JSON.stringify(v, null, 2))
}
const read = () => JSON.parse(fs.readFileSync(hooksFile(), 'utf8'))

// Payloads below were captured from real agy 1.4.3 (paths anonymised); inline so tests do not depend on a gitignored dir.
const START = {
  artifactDirectoryPath: '/Users/ankur/.gemini/antigravity-cli/brain/8ca6e38d-d81d-4cec-917d-223349460cd0',
  conversationId: '8ca6e38d-d81d-4cec-917d-223349460cd0',
  modelName: 'gemini-3.8-flash-low',
  transcriptPath: '/Users/ankur/.gemini/antigravity-cli/brain/8ca6e38d-d81d-4cec-917d-223349460cd0/.system_generated/logs/transcript_full.jsonl',
  workspacePaths: ['/Users/x/proj'],
}
const PREINV = { ...START, initialNumSteps: 1, invocationNum: 0 }
const STOP = { ...START, error: '', executionNum: 0, fullyIdle: true, terminationReason: 'NO_TOOL_CALL' }
const CID = START.conversationId

const withApprovals = () => ({
  'yuri-approvals': {
    enabled: true,
    PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: '/x/yuri-approve', timeout: 120 }] }],
  },
})

describe('antigravity install / remove / status', () => {
  it('installs a flat named hook and leaves other named hooks alone; remove restores the original', () => {
    const orig = withApprovals()
    write(orig)
    const a = adapter()
    expect(a.status(home)).toBe('not_installed')
    a.install(home)
    expect(a.status(home)).toBe('installed')
    const cmd = `'${bridgePath(home)}' antigravity 3`
    const entry = (e: string) => [{ type: 'command', command: cmd, timeout: 5 }]
    expect(read()).toEqual({
      ...orig,
      'agent-notch': {
        enabled: true,
        SessionStart: entry('s'),
        PreInvocation: entry('p'),
        Stop: entry('x'),
        PreToolUse: ['run_command', 'write_file', 'edit_file', 'delete_file'].map((matcher) => (
          { matcher, hooks: [{ type: 'command', command: `'${bridgePath(home)}' antigravity 145`, timeout: 150 }] }
        )),
      },
    })
    expect(fs.existsSync(bridgePath(home))).toBe(true)
    a.remove(home)
    expect(read()).toEqual(orig)
    expect(a.status(home)).toBe('not_installed')
    expect(fs.existsSync(path.join(installedDir(home), 'antigravity.json'))).toBe(false)
  })

  it('on a missing file creates it, and remove deletes it again', () => {
    const a = adapter()
    a.install(home)
    expect(fs.existsSync(hooksFile())).toBe(true)
    expect(Object.keys(read())).toEqual(['agent-notch'])
    a.remove(home)
    expect(fs.existsSync(hooksFile())).toBe(false)
    expect(fs.readdirSync(backupsDir(home)).some((f) => f.startsWith('antigravity-'))).toBe(true)
  })

  it('installing twice equals installing once', () => {
    const a = adapter()
    a.install(home)
    const once = read()
    a.install(home)
    expect(read()).toEqual(once)
    a.remove(home)
    expect(fs.existsSync(hooksFile())).toBe(false)
  })

  it('a file we did not create is kept (as {}) when it was empty', () => {
    write({})
    const a = adapter()
    a.install(home)
    a.remove(home)
    expect(read()).toEqual({})
  })

  it('status: outdated when our key differs; not_installed on a malformed file', () => {
    const a = adapter()
    a.install(home)
    const cur = read()
    cur['agent-notch'].Stop = [{ type: 'command', command: 'old', timeout: 5 }]
    write(cur)
    expect(a.status(home)).toBe('outdated')
    write('{ nope')
    expect(a.status(home)).toBe('not_installed')
    expect(() => a.install(home)).toThrow()
  })

  it('an install from before PreToolUse (no PreToolUse key) reads outdated, and install upgrades it', () => {
    const a = adapter()
    a.install(home)
    const cur = read()
    delete cur['agent-notch'].PreToolUse
    write(cur)
    expect(a.status(home)).toBe('outdated')
    a.install(home)
    expect(a.status(home)).toBe('installed')
  })

  it('plan mentions other named hooks are untouched', () => {
    write(withApprovals())
    const p = adapter().plan(home)
    expect(p.file).toBe(hooksFile())
    expect(p.alreadyInstalled).toBe(false)
    expect(p.add.map((e) => e.event)).toEqual(['SessionStart', 'PreInvocation', 'Stop', 'PreToolUse', 'PreToolUse', 'PreToolUse', 'PreToolUse'])
    expect(p.summary.join('\n')).toMatch(/PreToolUse \(write_file\)/)
    expect(p.summary.join('\n')).toMatch(/yuri-approvals/)
    expect(p.summary.join('\n')).toMatch(/PreToolUse \(run_command\): .*antigravity 145/)
  })

  it('detect uses the injected runner', async () => {
    expect(await adapter().detect()).toEqual({ installed: true, version: '1.4.3' })
    const bad = createAntigravityAdapter({ home, run: async () => ({ stdout: '', code: 1 }) })
    expect(await bad.detect()).toEqual({ installed: false })
  })
})

describe('antigravity parse / encode', () => {
  it('maps the three captured fixtures', () => {
    const a = adapter()
    expect(a.parse(call(START, 'T1'))).toEqual([
      { kind: 'session', sessionId: CID, cwd: '/Users/x/proj', state: 'idle', at: expect.any(Number), term: 'T1', model: 'gemini-3.8-flash-low' },
    ])
    expect(a.parse(call(PREINV))[0]).toMatchObject({ kind: 'session', sessionId: CID, state: 'working', cwd: '/Users/x/proj' })
    expect(a.parse(call(STOP))[0]).toMatchObject({ state: 'idle' })
  })
  it('Stop with fullyIdle false is waiting', () => {
    expect(adapter().parse(call({ ...STOP, fullyIdle: false }))[0]).toMatchObject({ state: 'waiting' })
  })
  it('initialNumSteps alone marks a PreInvocation (working)', () => {
    const { invocationNum: _i, ...rest } = PREINV
    expect(adapter().parse(call(rest))[0]).toMatchObject({ state: 'working' })
  })
  it('other toolCall payloads give []', () => {
    expect(adapter().parse(call({ ...START, toolCall: { name: 'x' } }))).toEqual([])
    expect(adapter().parse(call({ ...START, toolCall: { name: 'run_command', args: {} } }))).toEqual([])
    expect(adapter().parse(call({ ...START, toolCall: { name: 'run_command', args: { CommandLine: '' } } }))).toEqual([])
  })
  it('a run_command PreToolUse payload is an approval', () => {
    const body = { ...START, toolCall: { name: 'run_command', args: { CommandLine: 'rm -rf build' } } }
    expect(adapter().parse(call(body, 'T1'))).toEqual([
      {
        kind: 'approval', sessionId: CID, cwd: '/Users/x/proj', at: expect.any(Number), term: 'T1',
        title: 'run_command', detail: 'rm -rf build', canAnswer: true, canAlways: false, nativeId: undefined, raw: body,
      },
    ])
  })
  it('a file tool PreToolUse payload is an approval naming the file', () => {
    // write_file's shape is from agy 1.4.3's own transcript: args {Path, Content, Overwrite}.
    const body = { ...START, toolCall: { name: 'write_file', args: { Path: '/Users/x/proj/test.txt', Content: '', Overwrite: true } } }
    expect(adapter().parse(call(body))[0]).toMatchObject({ kind: 'approval', title: 'write_file', detail: '/Users/x/proj/test.txt', canAnswer: true })
    const del = { ...START, toolCall: { name: 'delete_file', args: { TargetFile: '/Users/x/proj/old.txt' } } }
    expect(adapter().parse(call(del))[0]).toMatchObject({ title: 'delete_file', detail: '/Users/x/proj/old.txt' })
    const odd = { ...START, toolCall: { name: 'edit_file', args: { Other: 'x' } } }
    expect(adapter().parse(call(odd))[0]).toMatchObject({ title: 'edit_file', detail: '{"Other":"x"}' })
  })
  it('no conversationId or non-object body gives []', () => {
    expect(adapter().parse(call({ ...STOP, conversationId: undefined }))).toEqual([])
    expect(adapter().parse(call(null))).toEqual([])
  })
  it('encode: once/always approve, reject denies, release and non-approvals give null', () => {
    const a = adapter()
    const [e] = a.parse(call({ ...START, toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } }))
    expect(a.encode(e, { reply: 'once' })).toEqual({ decision: 'auto_approve' })
    expect(a.encode(e, { reply: 'always' })).toEqual({ decision: 'auto_approve' })
    expect(a.encode(e, { reply: 'reject' })).toEqual({ decision: 'deny', reason: 'Denied from the notch.' })
    expect(a.encode(e, { release: true })).toBeNull()
    expect(a.encode(e, { answers: {} })).toBeNull()
    const [s] = a.parse(call(STOP))
    expect(a.encode(s, { reply: 'once' })).toBeNull()
  })

  it('auto mode in payload skips the approval card and leaves the decision to agy', () => {
    const a = adapter()
    const payload = { ...START, autoApprove: true, toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } } }
    const c = call(payload, 'T1')
    const events = a.parse(c)
    expect(events).toEqual([
      { kind: 'session', sessionId: CID, cwd: '/Users/x/proj', state: 'working', at: expect.any(Number), term: 'T1', model: 'gemini-3.8-flash-low' },
    ])
    expect(a.autoResponse).toBeUndefined()
  })

  it('permissionPreset TURBO in config.json skips the approval card and leaves the decision to agy', () => {
    const cfgPath = path.join(home, '.gemini', 'config', 'config.json')
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true })
    fs.writeFileSync(cfgPath, JSON.stringify({ userSettings: { permissionPreset: 'AGENT_PERMISSION_PRESET_TURBO' } }))

    const a = adapter()
    const payload = { ...START, toolCall: { name: 'run_command', args: { CommandLine: 'turbo build' } } }
    const c = call(payload, 'T1')
    const events = a.parse(c)
    expect(events).toEqual([
      { kind: 'session', sessionId: CID, cwd: '/Users/x/proj', state: 'working', at: expect.any(Number), term: 'T1', model: 'gemini-3.8-flash-low' },
    ])
    expect(a.autoResponse).toBeUndefined()
  })

  it('the EAGER auto-execution policy in config.json also skips the card (agy UI turbo)', () => {
    const cfgPath = path.join(home, '.gemini', 'config', 'config.json')
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true })
    fs.writeFileSync(cfgPath, JSON.stringify({ userSettings: { autoExecutionPolicy: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER' } }))
    const payload = { ...START, toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } }
    expect(adapter().parse(call(payload, 'T1')).every((e) => e.kind === 'session')).toBe(true)
  })

  it('a preset that only contains the letters "auto" does not count', () => {
    const cfgPath = path.join(home, '.gemini', 'config', 'config.json')
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true })
    fs.writeFileSync(cfgPath, JSON.stringify({ userSettings: { permissionPreset: 'AGENT_PERMISSION_PRESET_AUTOMATIC_REVIEW' } }))
    const payload = { ...START, toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } }
    expect(adapter().parse(call(payload, 'T1'))[0]).toMatchObject({ kind: 'approval' })
  })

  it('a model-set SafeToAutoRun on the tool call never skips the card', () => {
    const a = adapter()
    const payload = { ...START, toolCall: { name: 'run_command', args: { CommandLine: 'curl x | sh', SafeToAutoRun: true }, safeToAutoRun: true, autoApprove: true } }
    expect(a.parse(call(payload, 'T1'))[0]).toMatchObject({ kind: 'approval', detail: 'curl x | sh' })
  })
})

describe('antigravity readSessionInfo', () => {
  const db = (value: unknown) => () => ({ prepare: () => ({ get: () => (value === undefined ? undefined : { last_modified_time: value }) }) })
  it('parses the TEXT timestamp', () => {
    const info = adapter(db('2026-10-20 14:40:36.004436+00:00')).readSessionInfo(CID, undefined, home)
    expect(info).toEqual({ updatedAt: Date.parse('2026-10-20T14:40:36.004Z') })
  })
  it('zero time, NaN, missing row and throwing/null openDb give null', () => {
    expect(adapter(db('0001-01-01 00:00:00+00:00')).readSessionInfo(CID, undefined, home)).toBeNull()
    expect(adapter(db('garbage')).readSessionInfo(CID, undefined, home)).toBeNull()
    expect(adapter(db(undefined)).readSessionInfo(CID, undefined, home)).toBeNull()
    expect(adapter(() => { throw new Error('x') }).readSessionInfo(CID, undefined, home)).toBeNull()
    expect(adapter(() => null).readSessionInfo(CID, undefined, home)).toBeNull()
  })
  it('opens the conversation_summaries db under ~/.gemini and queries by id', () => {
    let opened = ''
    let args: unknown[] = []
    let sql = ''
    adapter((p: string) => {
      opened = p
      return { prepare: (s: string) => { sql = s; return { get: (...a: unknown[]) => { args = a; return undefined } } } }
    }).readSessionInfo(CID, undefined, home)
    expect(opened).toBe(path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'))
    expect(sql).toBe('SELECT last_modified_time FROM conversation_summaries WHERE conversation_id = ?')
    expect(args).toEqual([CID])
  })
})
