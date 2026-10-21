import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { applyJsonHooks, planJsonHooks, removeJsonHooks, writeWithBackup, type HookEntry } from './json-hooks.js'

const TAG = '/Users/x/Library/Application Support/AgentNotch/bin/agent-notch-hook'
const CMD = `${TAG} claude 320`
const entries: HookEntry[] = [
  { event: 'PermissionRequest', command: CMD, timeout: 320 },
  { event: 'PreToolUse', matcher: 'AskUserQuestion', command: CMD, timeout: 320 },
  { event: 'Stop', command: CMD, timeout: 5, name: 'agent-notch' },
]
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'SubagentStop', 'PreCompact', 'SessionEnd', 'PermissionRequest']
const fixture = () => ({
  hooks: Object.fromEntries(
    EVENTS.map((e) => [e, [{ hooks: [{ type: 'command', command: '/Users/x/.config/iterm2/cc-status' }] }]]),
  ),
  statusLine: { type: 'command', command: 'echo hi' },
  model: 'opus',
  theme: 'dark',
})

describe('json hooks core', () => {
  it('apply then remove restores the user fixture exactly', () => {
    const original = fixture()
    const { next, record } = applyJsonHooks(original, entries, TAG)
    expect(original).toEqual(fixture()) // input not mutated
    expect((next.hooks as any).PermissionRequest[0].hooks[0].command).toContain('cc-status')
    expect((next.hooks as any).PermissionRequest).toHaveLength(2)
    expect(removeJsonHooks(next, TAG, record)).toEqual(original)
  })

  it('applying twice equals applying once', () => {
    const once = applyJsonHooks(fixture(), entries, TAG).next
    expect(applyJsonHooks(once, entries, TAG).next).toEqual(once)
  })

  it('a file without hooks round-trips and records what it created', () => {
    const original = { model: 'opus' }
    const { next, record } = applyJsonHooks(original, entries, TAG)
    expect(record.createdHooksKey).toBe(true)
    expect(record.createdEvents.sort()).toEqual(['PermissionRequest', 'PreToolUse', 'Stop'])
    expect(removeJsonHooks(next, TAG, record)).toEqual(original)
  })

  it('a lost record removes only our groups and leaves empty containers', () => {
    const { next } = applyJsonHooks({ model: 'opus' }, entries, TAG)
    const out = removeJsonHooks(next, TAG, null) as any
    expect(out.hooks).toEqual({ PermissionRequest: [], PreToolUse: [], Stop: [] })
  })

  it('leaves mixed groups (ours + theirs) alone', () => {
    const mixed = { hooks: { Stop: [{ hooks: [{ type: 'command', command: CMD }, { type: 'command', command: 'other' }] }] } }
    expect((removeJsonHooks(mixed, TAG, null) as any).hooks.Stop).toHaveLength(1)
  })

  it('plan reports alreadyInstalled after apply and names events and commands', () => {
    const plan = planJsonHooks(fixture(), entries, TAG, '/f')
    expect(plan.alreadyInstalled).toBe(false)
    expect(plan.summary.join('\n')).toContain('PermissionRequest')
    expect(plan.summary.join('\n')).toContain(CMD)
    const after = applyJsonHooks(fixture(), entries, TAG).next
    expect(planJsonHooks(after, entries, TAG, '/f').alreadyInstalled).toBe(true)
  })
})

describe('writeWithBackup', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  })
  const tmp = () => {
    const d = fs.mkdtempSync('/tmp/aw-')
    dirs.push(d)
    return d
  }

  it('backs up (0600) and rewrites atomically keeping the mode', () => {
    const d = tmp()
    const f = path.join(d, 's.json')
    fs.writeFileSync(f, '{"a":1}', { mode: 0o640 })
    fs.chmodSync(f, 0o640)
    writeWithBackup(f, { a: 2 }, path.join(d, 'bk'), 'claude')
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ a: 2 })
    expect(fs.statSync(f).mode & 0o777).toBe(0o640)
    const [b] = fs.readdirSync(path.join(d, 'bk'))
    expect(b).toMatch(/^claude-.*\.json$/)
    expect(fs.statSync(path.join(d, 'bk', b)).mode & 0o777).toBe(0o600)
    expect(fs.readFileSync(path.join(d, 'bk', b), 'utf8')).toBe('{"a":1}')
    expect(fs.readdirSync(d).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('creates a missing file without a backup', () => {
    const d = tmp()
    const f = path.join(d, 'sub', 's.json')
    writeWithBackup(f, { a: 1 }, path.join(d, 'bk'), 'claude')
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual({ a: 1 })
    expect(fs.existsSync(path.join(d, 'bk'))).toBe(false)
  })

  it('writes through a symlink and keeps the link', () => {
    const d = tmp()
    const real = path.join(d, 'real.json')
    const link = path.join(d, 'link.json')
    fs.writeFileSync(real, '{"a":1}')
    fs.symlinkSync(real, link)
    writeWithBackup(link, { a: 2 }, path.join(d, 'bk'), 'claude')
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    expect(JSON.parse(fs.readFileSync(real, 'utf8'))).toEqual({ a: 2 })
  })

  it.each([['array', '[1]'], ['scalar', '3'], ['unparsable', '{nope']])('refuses a %s file and writes nothing', (_n, text) => {
    const d = tmp()
    const f = path.join(d, 's.json')
    fs.writeFileSync(f, text)
    expect(() => writeWithBackup(f, { a: 1 }, path.join(d, 'bk'), 'claude')).toThrow(/refusing/)
    expect(fs.readFileSync(f, 'utf8')).toBe(text)
    expect(fs.existsSync(path.join(d, 'bk'))).toBe(false)
  })
})
