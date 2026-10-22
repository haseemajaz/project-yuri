import { describe, expect, it } from 'vitest'
import { asAppleScriptString, createITerm, itermUuid, looksMidTyping, promptState, type Osa } from './iterm.js'
import { capabilitiesFor } from './capabilities.js'

const UUID = 'A22C4630-1111-2222-3333-444455556666'
const TERM = `w0t0p0:${UUID}`

type Res = { stdout?: string; stderr?: string; code?: number | null }
function fake(res: Res | ((script: string) => Res)) {
  const scripts: string[] = []
  const osa: Osa = async (script) => {
    scripts.push(script)
    const r = typeof res === 'function' ? res(script) : res
    return { stdout: r.stdout ?? '', stderr: r.stderr ?? '', code: r.code === undefined ? 0 : r.code }
  }
  return { osa, scripts }
}
const DENIED: Res = { stderr: 'execution error: Not authorized to send Apple events to iTerm. (-1743)', code: 1 }

describe('itermUuid', () => {
  it('takes the UUID after the colon', () => {
    expect(itermUuid(TERM)).toBe(UUID)
    expect(itermUuid(`w0t0p0:${UUID.toLowerCase()}`)).toBe(UUID.toLowerCase())
  })
  it('is null for anything else', () => {
    for (const t of [undefined, '', 'w0t0p0', 'w0t0p0:', 'w0t0p0:junk', `w0t0p0:${UUID}x`, `w0t0p0:"${UUID}`, 'w0t0p0:A22C4630-1111-2222-3333-44445555666G'])
      expect(itermUuid(t)).toBeNull()
  })
})

describe('asAppleScriptString', () => {
  it('escapes quotes and backslashes, and builds newlines with linefeed', () => {
    expect(asAppleScriptString('a"b\\c')).toBe('"a\\"b\\\\c"')
    const s = asAppleScriptString('x\ny\rz\tw')
    expect(s).not.toMatch(/[\n\r\t]/)
    expect(s).toContain('linefeed')
  })
  it('keeps a hostile payload inert inside one literal', () => {
    const s = asAppleScriptString('"; do shell script "id" --\\ $(whoami) `x`')
    const inner = s.slice(1, -1).replace(/\\\\/g, '').replace(/\\"/g, '')
    expect(inner).not.toContain('"')
    expect(s.startsWith('"') && s.endsWith('"')).toBe(true)
  })
  it('spells unicode line separators by id', () => {
    for (const [c, n] of [['\u2028', 8232], ['\u2029', 8233], ['\u0085', 133]] as const) {
      const r = asAppleScriptString(`a${c}b`)
      expect(r).toContain(`character id ${n}`)
      expect(r).not.toContain(c)
    }
  })
  it('encodes other control characters by code', () => {
    expect(asAppleScriptString('a\u0001b')).toContain('ASCII character 1')
  })
})

describe('contents', () => {
  it('returns the text on ok', async () => {
    const { osa, scripts } = fake({ stdout: 'OK\nline1\nline2\n' })
    expect(await createITerm({ osa }).contents(UUID)).toEqual({ ok: true, text: 'line1\nline2' })
    expect(scripts[0]).toContain(`"${UUID}"`)
    expect(scripts[0]).toContain('application "iTerm" is running')
  })
  it('may be short or empty', async () => {
    const { osa } = fake({ stdout: 'OK\n' })
    expect(await createITerm({ osa }).contents(UUID)).toEqual({ ok: true, text: '' })
  })
  it('normalises carriage returns', async () => {
    const { osa } = fake({ stdout: 'OK\na\rb\r\nc\n' })
    expect(await createITerm({ osa }).contents(UUID)).toEqual({ ok: true, text: 'a\nb\nc' })
  })
  it('gone when not found / not running', async () => {
    const { osa } = fake({ stdout: 'GONE\n' })
    expect(await createITerm({ osa }).contents(UUID)).toEqual({ ok: false, reason: 'gone' })
  })
  it('denied vs gone on failure', async () => {
    expect(await createITerm({ osa: fake(DENIED).osa }).contents(UUID)).toEqual({ ok: false, reason: 'denied' })
    expect(await createITerm({ osa: fake({ code: 1, stderr: 'boom' }).osa }).contents(UUID)).toEqual({ ok: false, reason: 'gone' })
    expect(await createITerm({ osa: fake({ code: null }).osa }).contents(UUID)).toEqual({ ok: false, reason: 'gone' })
  })
  it('a malformed uuid never reaches AppleScript', async () => {
    const { osa, scripts } = fake({ stdout: 'OK\nx' })
    expect(await createITerm({ osa }).contents('x" & (do shell script "id") & "')).toEqual({ ok: false, reason: 'gone' })
    expect(scripts).toHaveLength(0)
  })
})

describe('writeText', () => {
  it('ok / gone / denied / failed', async () => {
    expect(await createITerm({ osa: fake({ stdout: 'OK\n' }).osa }).writeText(UUID, 'hi')).toBe('ok')
    expect(await createITerm({ osa: fake({ stdout: 'GONE\n' }).osa }).writeText(UUID, 'hi')).toBe('gone')
    expect(await createITerm({ osa: fake(DENIED).osa }).writeText(UUID, 'hi')).toBe('denied')
    expect(await createITerm({ osa: fake({ code: 1, stderr: 'x' }).osa }).writeText(UUID, 'hi')).toBe('failed')
  })
  it('timeout is failed and is not retried', async () => {
    const { osa, scripts } = fake({ code: null })
    expect(await createITerm({ osa }).writeText(UUID, 'hi')).toBe('failed')
    expect(scripts).toHaveLength(1)
  })
  it('hostile text stays inside one string literal', async () => {
    const { osa, scripts } = fake({ stdout: 'OK\n' })
    await createITerm({ osa }).writeText(UUID, 'say "hi" \\ $(whoami)')
    expect(scripts[0]).toContain(asAppleScriptString('say "hi" \\ $(whoami)'))
  })
  it('refuses multi-line / control text without running anything', async () => {
    const { osa, scripts } = fake({ stdout: 'OK\n' })
    expect(await createITerm({ osa }).writeText(UUID, 'a\nb')).toBe('failed')
    expect(await createITerm({ osa }).writeText(UUID, 'a\u0003b')).toBe('failed')
    expect(scripts).toHaveLength(0)
  })
  it('refuses empty / whitespace-only text and unicode line separators', async () => {
    const { osa, scripts } = fake({ stdout: 'OK\n' })
    const t = createITerm({ osa })
    for (const x of ['', '   ', ' \u00a0 ', 'a\u2028b', 'a\u2029b', 'a\u0085b']) expect(await t.writeText(UUID, x)).toBe('failed')
    expect(scripts).toHaveLength(0)
  })
  it('malformed uuid is gone, nothing run', async () => {
    const { osa, scripts } = fake({ stdout: 'OK\n' })
    expect(await createITerm({ osa }).writeText('nope', 'hi')).toBe('gone')
    expect(scripts).toHaveLength(0)
  })
})

describe('focus', () => {
  it('maps results', async () => {
    expect(await createITerm({ osa: fake({ stdout: 'OK\n' }).osa }).focus(UUID)).toBe('ok')
    expect(await createITerm({ osa: fake({ stdout: 'GONE\n' }).osa }).focus(UUID)).toBe('gone')
    expect(await createITerm({ osa: fake(DENIED).osa }).focus(UUID)).toBe('denied')
    expect(await createITerm({ osa: fake({ code: 1 }).osa }).focus(UUID)).toBe('failed')
    expect(await createITerm({ osa: fake({ code: null }).osa }).focus(UUID)).toBe('failed')
  })
  it('selects and activates', async () => {
    const { osa, scripts } = fake({ stdout: 'OK\n' })
    await createITerm({ osa }).focus(UUID)
    expect(scripts[0]).toMatch(/select/)
    expect(scripts[0]).toMatch(/activate/)
  })
})

describe('openTab', () => {
  it("quotes cwd in POSIX single quotes with '\\'' escaping and runs the command", async () => {
    const { osa, scripts } = fake({ stdout: 'OK\n' })
    expect(await createITerm({ osa }).openTab("/tmp/it's here", 'claude --resume abc')).toBe('ok')
    expect(scripts[0]).toContain(asAppleScriptString("cd '/tmp/it'\\''s here' && claude --resume abc"))
  })
  it('handles iTerm not running and no window', async () => {
    const { osa, scripts } = fake({ stdout: 'OK\n' })
    await createITerm({ osa }).openTab('/tmp', 'opencode')
    expect(scripts[0]).toContain('create window with default profile')
    expect(scripts[0]).toContain('create tab with default profile')
    expect(scripts[0]).toContain('count of windows')
  })
  it('I3: writes into the session of the tab or window it CREATED, never "current session of current window"', async () => {
    const { osa, scripts } = fake({ stdout: 'OK\n' })
    await createITerm({ osa }).openTab('/tmp', 'opencode')
    const sc = scripts[0]!
    expect(sc).toContain('set w to (create window with default profile)')
    expect(sc).toContain('set t to (create tab with default profile)')
    expect(sc).toMatch(/set s to current session of t/)
    expect(sc).toMatch(/set s to current session of w/)
    expect(sc).toContain(`tell s to write text ${asAppleScriptString("cd '/tmp' && opencode")}`)
    expect(sc).not.toContain('current session of current window')
    // A tab (or window) is created on every path — also when iTerm was just launched and restored windows.
    expect(sc).not.toMatch(/wasRunning/)
    const write = sc.indexOf('write text')
    expect(sc.indexOf('create tab')).toBeLessThan(write)
    expect(sc.indexOf('create window')).toBeLessThan(write)
  })
  it('rejects relative cwd and control characters without running', async () => {
    const { osa, scripts } = fake({ stdout: 'OK\n' })
    const t = createITerm({ osa })
    for (const cwd of ['rel/dir', '', '/tmp/a\nb', '/tmp/a\u0000b', '~/x']) expect(await t.openTab(cwd, 'claude')).toBe('failed')
    expect(await t.openTab('/tmp', 'claude\nwhoami')).toBe('failed')
    expect(await t.openTab('/tmp', '')).toBe('failed')
    expect(scripts).toHaveLength(0)
  })
  it('denied / failed', async () => {
    expect(await createITerm({ osa: fake(DENIED).osa }).openTab('/tmp', 'x')).toBe('denied')
    expect(await createITerm({ osa: fake({ code: 1 }).osa }).openTab('/tmp', 'x')).toBe('failed')
    expect(await createITerm({ osa: fake({ code: null }).osa }).openTab('/tmp', 'x')).toBe('failed')
  })
})

describe('permission', () => {
  it('granted / denied / unknown', async () => {
    expect(await createITerm({ osa: fake({ stdout: 'OK\n' }).osa }).permission()).toBe('granted')
    expect(await createITerm({ osa: fake(DENIED).osa }).permission()).toBe('denied')
    expect(await createITerm({ osa: fake({ code: 1, stderr: 'weird' }).osa }).permission()).toBe('unknown')
    expect(await createITerm({ osa: fake({ code: null }).osa }).permission()).toBe('unknown')
  })
  it('never launches iTerm: not running is unknown and the probe is guarded', async () => {
    const { osa, scripts } = fake({ stdout: 'NOTRUNNING\n' })
    expect(await createITerm({ osa }).permission()).toBe('unknown')
    expect(scripts[0]).toContain('if application "iTerm" is running')
    expect(scripts[0]).not.toMatch(/launch|activate/)
  })
})

// ---- screens (synthetic content, real shapes) ----
const CLAUDE_EMPTY = `
 ● Done. I fixed the failing test in parser.ts.

╭────────────────────────────────────────────────╮
│ >                                              │
╰────────────────────────────────────────────────╯
  ? for shortcuts
`
const CLAUDE_TYPED = CLAUDE_EMPTY.replace('│ >                                              │', '│ > also fix the other te                        │')
const CLAUDE_MULTILINE = CLAUDE_EMPTY.replace(
  '│ >                                              │',
  '│ > first line                                   │\n│ second line                                    │',
)
const CLAUDE_RULES_EMPTY = `
 ● Done.

────────────────────────────────────────────────
>
────────────────────────────────────────────────
  ? for shortcuts
`
const CLAUDE_RULES_TYPED = CLAUDE_RULES_EMPTY.replace('\n>\n', '\n> hello wor\n')
const CLAUDE_MENU = `
╭────────────────────────────────────────────────╮
│ Bash command                                   │
│   npm test                                     │
│ Do you want to proceed?                        │
│ ❯ 1. Yes                                       │
│   2. No                                        │
╰────────────────────────────────────────────────╯
`

const OPENCODE_EMPTY = `
  Fixed the parser.

▌
▌
▌ Build · claude-sonnet OpenCode
  ctrl+t variants  tab agents  ctrl+p commands
`
const OPENCODE_CURSOR_EMPTY = OPENCODE_EMPTY.replace('▌\n▌\n▌ Build', '▌█\n▌\n▌ Build')
const OPENCODE_TYPED = OPENCODE_EMPTY.replace('▌\n▌\n▌ Build', '▌ run the tests ag█\n▌\n▌ Build')
const OPENCODE_NO_FOOTER = OPENCODE_EMPTY.replace('  ctrl+t variants  tab agents  ctrl+p commands\n', '')

const AGY_EMPTY = `
  I updated the config.

────────────────────────────────────────────────
>
────────────────────────────────────────────────
  Gemini 3.8 Flash · low
`
const AGY_TYPED = AGY_EMPTY.replace('\n>\n', '\n> refactor the lo\n')
const AGY_MENU = `
  Run this command?
    npm install

  ❯ 1. Yes, run command
    2. No, and tell agy what to do

────────────────────────────────────────────────
>
────────────────────────────────────────────────
  Gemini 3.8 Flash · low
`
const SHELL = `
Last login: Tue Oct 21 09:00:00 on ttys003
➜  /tmp
`

describe('looksMidTyping', () => {
  it('claude: empty box is idle, typed text is typing', () => {
    expect(looksMidTyping(CLAUDE_EMPTY, 'claude')).toBe(false)
    expect(looksMidTyping(CLAUDE_TYPED, 'claude')).toBe(true)
    expect(looksMidTyping(CLAUDE_RULES_EMPTY, 'claude')).toBe(false)
    expect(looksMidTyping(CLAUDE_RULES_TYPED, 'claude')).toBe(true)
  })
  it('claude: multi-line input and menus count as typing', () => {
    expect(looksMidTyping(CLAUDE_MULTILINE, 'claude')).toBe(true)
    expect(looksMidTyping(CLAUDE_MENU, 'claude')).toBe(true)
  })
  it('claude: known placeholder is empty; placeholder plus typing is typing', () => {
    const ph = (t: string) => CLAUDE_EMPTY.replace('│ >                                              │', `│ > ${t.padEnd(44)} │`)
    expect(looksMidTyping(ph('Try "fix lint errors"'), 'claude')).toBe(false)
    expect(looksMidTyping(ph('Try "fix lint errors" and more'), 'claude')).toBe(true)
    expect(looksMidTyping(ph('Try something'), 'claude')).toBe(true)
  })
  it('claude: the box must be the bottom-most content', () => {
    expect(looksMidTyping(CLAUDE_EMPTY + '$ ', 'claude')).toBe(true)
    expect(looksMidTyping(CLAUDE_EMPTY + 'user@mac ~ % ', 'claude')).toBe(true)
    expect(looksMidTyping(CLAUDE_RULES_EMPTY + '$ ', 'claude')).toBe(true)
    expect(looksMidTyping(CLAUDE_EMPTY + 'a\nb\nc\nd\n', 'claude')).toBe(true)
  })
  it('opencode: known placeholder is empty', () => {
    const ph = (t: string) => OPENCODE_EMPTY.replace('▌\n▌\n▌ Build', `▌ ${t}\n▌\n▌ Build`)
    expect(looksMidTyping(ph('Ask anything... "Fix broken tests"'), 'opencode')).toBe(false)
    expect(looksMidTyping(ph('█Ask anything...'), 'opencode')).toBe(false)
    expect(looksMidTyping(ph('Ask anything... "Fix broken tests" please'), 'opencode')).toBe(true)
    expect(looksMidTyping(ph('Ask anything about x'), 'opencode')).toBe(true)
  })
  it('opencode: empty bar idle, typed text typing, no footer unsure', () => {
    expect(looksMidTyping(OPENCODE_EMPTY, 'opencode')).toBe(false)
    expect(looksMidTyping(OPENCODE_CURSOR_EMPTY, 'opencode')).toBe(false)
    expect(looksMidTyping(OPENCODE_TYPED, 'opencode')).toBe(true)
    expect(looksMidTyping(OPENCODE_NO_FOOTER, 'opencode')).toBe(true)
  })
  it('agy: empty prompt idle, typed typing, menu typing', () => {
    expect(looksMidTyping(AGY_EMPTY, 'antigravity')).toBe(false)
    expect(looksMidTyping(AGY_TYPED, 'antigravity')).toBe(true)
    expect(looksMidTyping(AGY_MENU, 'antigravity')).toBe(true)
    expect(looksMidTyping(AGY_EMPTY.replace('  Gemini 3.8 Flash · low\n', ''), 'antigravity')).toBe(true)
  })
  it('a shell prompt, empty or short text, or the wrong agent screen is unsure -> true', () => {
    for (const a of ['claude', 'opencode', 'antigravity'] as const) {
      expect(looksMidTyping(SHELL, a)).toBe(true)
      expect(looksMidTyping('', a)).toBe(true)
      expect(looksMidTyping('x', a)).toBe(true)
    }
    expect(looksMidTyping(OPENCODE_EMPTY, 'claude')).toBe(true)
    expect(looksMidTyping(CLAUDE_EMPTY, 'opencode')).toBe(true)
    expect(looksMidTyping(OPENCODE_EMPTY, 'antigravity')).toBe(true)
  })
  it('only the bottom of the screen matters', () => {
    const scrolled = `> old line you typed earlier\n${'output\n'.repeat(30)}${CLAUDE_EMPTY}`
    expect(looksMidTyping(scrolled, 'claude')).toBe(false)
  })
})

describe('promptState (I2: only "typing" may be overridden by Send anyway)', () => {
  it('claude', () => {
    expect(promptState(CLAUDE_EMPTY, 'claude')).toBe('empty')
    expect(promptState(CLAUDE_RULES_EMPTY, 'claude')).toBe('empty')
    expect(promptState(CLAUDE_TYPED, 'claude')).toBe('typing')
    expect(promptState(CLAUDE_RULES_TYPED, 'claude')).toBe('typing')
    expect(promptState(CLAUDE_MULTILINE, 'claude')).toBe('typing')
    // A permission menu is not the prompt: typing + Enter there would pick an option.
    expect(promptState(CLAUDE_MENU, 'claude')).toBe('not_agent')
    // Claude exited: its last box is left above a shell prompt.
    expect(promptState(CLAUDE_EMPTY + 'user@mac ~ % ', 'claude')).toBe('not_agent')
    expect(promptState(CLAUDE_RULES_EMPTY + '$ ', 'claude')).toBe('not_agent')
    expect(promptState(CLAUDE_EMPTY + 'a\nb\nc\nd\n', 'claude')).toBe('not_agent')
  })
  it('opencode', () => {
    expect(promptState(OPENCODE_EMPTY, 'opencode')).toBe('empty')
    expect(promptState(OPENCODE_TYPED, 'opencode')).toBe('typing')
    expect(promptState(OPENCODE_NO_FOOTER, 'opencode')).toBe('typing') // its status line is there: unsure, but OpenCode
  })
  it('antigravity', () => {
    expect(promptState(AGY_EMPTY, 'antigravity')).toBe('empty')
    expect(promptState(AGY_TYPED, 'antigravity')).toBe('typing')
    expect(promptState(AGY_MENU, 'antigravity')).toBe('not_agent')
    expect(promptState(AGY_EMPTY.replace('  Gemini 3.8 Flash · low\n', ''), 'antigravity')).toBe('not_agent')
  })
  it('hermes: its screen is unverified, so it is never "empty" (Send anyway may override), but a shell or blank screen is not_agent', () => {
    expect(promptState(SHELL, 'hermes')).toBe('not_agent')
    expect(promptState('', 'hermes')).toBe('not_agent')
    expect(promptState('Hermes Agent\n\n> ', 'hermes')).toBe('typing')
    expect(looksMidTyping('Hermes Agent\n\n> ', 'hermes')).toBe(true)
    expect(promptState(CLAUDE_EMPTY, 'hermes')).toBe('typing')
  })
  it('hermes fail-safe is pinned: no screen is ever "empty" until a real fixture is captured', () => {
    for (const screen of [CLAUDE_EMPTY, OPENCODE_EMPTY, AGY_EMPTY, 'Hermes Agent\n\n❯ ', 'Hermes Agent\n\n> ']) {
      expect(promptState(screen, 'hermes')).not.toBe('empty')
    }
  })
  it('a bare shell, an empty screen or another agent is not_agent', () => {
    for (const a of ['claude', 'opencode', 'antigravity'] as const) {
      expect(promptState(SHELL, a)).toBe('not_agent')
      expect(promptState('', a)).toBe('not_agent')
      expect(promptState('x', a)).toBe('not_agent')
    }
    expect(promptState(OPENCODE_EMPTY, 'claude')).toBe('not_agent')
    expect(promptState(CLAUDE_EMPTY, 'opencode')).toBe('not_agent')
    expect(promptState(OPENCODE_EMPTY, 'antigravity')).toBe('not_agent')
  })
  it('looksMidTyping is exactly "not empty"', () => {
    for (const [screen, a] of [[CLAUDE_EMPTY, 'claude'], [CLAUDE_MENU, 'claude'], [SHELL, 'opencode'], [AGY_TYPED, 'antigravity']] as const)
      expect(looksMidTyping(screen, a)).toBe(promptState(screen, a) !== 'empty')
  })
})

describe('capabilities never give claude/agy a server route', () => {
  it('viaServer:true is ignored for claude and antigravity', () => {
    expect(capabilitiesFor('claude', { viaServer: true, term: TERM }).send).toBe('iterm')
    expect(capabilitiesFor('claude', { viaServer: true }).send).toBe(false)
    expect(capabilitiesFor('antigravity', { viaServer: true, term: TERM }).send).toBe('iterm')
    expect(capabilitiesFor('antigravity', { viaServer: true }).send).toBe(false)
  })
})
