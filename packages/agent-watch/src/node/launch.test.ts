import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { statSync, existsSync, mkdtempSync, writeFileSync, chmodSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dirname } from 'node:path'
import { canHandOff, launchCommand, writeTaskFile, discardTaskFile } from './launch.js'

describe('launchCommand', () => {
  it('start', () => {
    expect(launchCommand('claude', { kind: 'start' })).toBe('claude')
    expect(launchCommand('opencode', { kind: 'start' })).toBe('opencode')
    expect(launchCommand('antigravity', { kind: 'start' })).toBe('agy')
    expect(launchCommand('hermes', { kind: 'start' })).toBe('hermes')
  })
  it('resume', () => {
    expect(launchCommand('claude', { kind: 'resume', sessionId: 'abc-1_X' })).toBe("claude --resume 'abc-1_X'")
    expect(launchCommand('opencode', { kind: 'resume', sessionId: 'ses_1' })).toBe("opencode -s 'ses_1'")
    expect(launchCommand('antigravity', { kind: 'resume', sessionId: 'c-9' })).toBe("agy --conversation='c-9'")
    expect(launchCommand('hermes', { kind: 'resume', sessionId: '20261021_101500_ab12cd' })).toBe("hermes --resume '20261021_101500_ab12cd'")
  })
  it('hermes has no interactive initial-prompt flag (-z / chat -q are one-shot): hand-off to it is refused, not offered', () => {
    const f = `${tmpdir()}/yuri-handoff-x/task.txt`
    expect(canHandOff('hermes')).toBe(false)
    for (const a of ['claude', 'opencode', 'antigravity'] as const) expect(canHandOff(a)).toBe(true)
    expect(() => launchCommand('hermes', { kind: 'handoff', taskFile: f })).toThrow(/hand-?off/i)
  })
  it.each(["a'b", 'a b', '', 'a;b', '$(x)', 'a\nb', '-x\'y', '-x', '-', '_a'])('rejects bad id %j', (id) => {
    expect(() => launchCommand('claude', { kind: 'resume', sessionId: id })).toThrow()
  })
  it('hand-off reads the file once, removes it, then execs with one argv element', () => {
    const f = `${tmpdir()}/yuri-handoff-x/task.txt`
    const t = (b: string, flag: string) => `{ T="$(cat '${f}')" && rm -rf '${tmpdir()}/yuri-handoff-x' && ${b} ${flag}"$T"; }`
    expect(launchCommand('claude', { kind: 'handoff', taskFile: f })).toBe(t('claude', ''))
    expect(launchCommand('opencode', { kind: 'handoff', taskFile: f })).toBe(t('opencode', '--prompt '))
    expect(launchCommand('antigravity', { kind: 'handoff', taskFile: f })).toBe(t('agy', '--prompt-interactive '))
  })
  it.each(['relative/t.txt', "/tmp/a'b/t.txt", '/tmp/a\nb', '/tmp/a\u0000b', '', '/tmp/yuri-handoff-x/other.txt', '/etc/yuri-handoff-x/task.txt', `${tmpdir()}/notours/task.txt`])('rejects bad taskFile %j', (p) => {
    expect(() => launchCommand('claude', { kind: 'handoff', taskFile: p })).toThrow()
  })
  it('rejects non-string ids and unknown agents at runtime', () => {
    expect(() => launchCommand('claude', { kind: 'resume', sessionId: undefined as unknown as string })).toThrow()
    expect(() => launchCommand('bogus' as never, { kind: 'start' })).toThrow()
  })
  it('end to end with a fake agent: argv is one element, file is gone', () => {
    const text = `it's "quoted" $(touch /tmp/pwned) \`id\` $HOME\nline2\n\ttabbed`
    const f = writeTaskFile(text)
    const cmd = 'claude() { printf "%s|" "$#"; printf %s "$1"; }; ' + launchCommand('claude', { kind: 'handoff', taskFile: f })
    const out = execFileSync('sh', ['-c', cmd], { encoding: 'utf8' })
    expect(out).toBe(`1|${text}`)
    expect(existsSync(f)).toBe(false)
  })
})

describe('writeTaskFile', () => {
  // NOTE: "$(cat f)" strips trailing newlines, so fixtures here have none (ruling R25).
  const cases: Record<string, string> = {
    quotes: `He said "hi" and 'bye'`,
    subst: 'a $(echo pwned) b ${HOME} c',
    backticks: 'x `id` y',
    newlines: 'l1\nl2\r\nl3\n\nl5',
    big: 'z'.repeat(50 * 1024),
  }
  for (const [name, text] of Object.entries(cases)) {
    it(`round-trips ${name} byte-for-byte`, () => {
      const f = writeTaskFile(text)
      const out = execFileSync('sh', ['-c', `printf %s "$(cat '${f}')"`], { encoding: 'utf8' })
      expect(out).toBe(text)
    })
  }
  it('is 0600 in a 0700 dir under tmp', () => {
    const f = writeTaskFile('hello')
    expect(statSync(f).mode & 0o777).toBe(0o600)
    expect(statSync(dirname(f)).mode & 0o777).toBe(0o700)
    expect(f).toMatch(/yuri-handoff-[^/]+\/task\.txt$/)
  })
  it('refuses text starting with "-" (would be parsed as a flag) and empty text', () => {
    expect(() => writeTaskFile('-rf do it')).toThrow(/start with/)
    expect(() => writeTaskFile('')).toThrow()
  })
  it('allows a dash after leading whitespace-free first char', () => {
    expect(() => writeTaskFile('Fix - this')).not.toThrow()
  })
})

describe('under real zsh with openTab-style cd prefix', () => {
  const agents = [['claude', 'claude'], ['opencode', 'opencode'], ['antigravity', 'agy']] as const
  function fake(bin: string) {
    const bd = mkdtempSync(join(tmpdir(), 'aw-bin-'))
    const rec = join(bd, 'rec.txt')
    const p = join(bd, bin)
    writeFileSync(p, `#!/bin/sh\n{ printf 'cwd=%s\\n' "$PWD"; printf 'argc=%s\\n' "$#"; printf 'arg=%s' "$*"; } > '${rec}'\n`)
    chmodSync(p, 0o755)
    return { bd, rec }
  }
  const run = (cmd: string, bd: string) =>
    execFileSync('/bin/zsh', ['-f', '-c', cmd], { encoding: 'utf8', env: { PATH: `${bd}:/usr/bin:/bin` } })
  for (const [agent, bin] of agents) {
    it(`${agent}: failed cd means the agent never runs and the task file is kept`, () => {
      const { bd, rec } = fake(bin)
      const f = writeTaskFile('do the thing')
      try {
        try { run(`cd '/nonexistent-yuri' && ${launchCommand(agent, { kind: 'handoff', taskFile: f })}`, bd) } catch { /* cd failure */ }
        expect(existsSync(rec)).toBe(false)
        expect(existsSync(f)).toBe(true)
      } finally { discardTaskFile(f) }
    })
    it(`${agent}: success runs in cwd with exact text and removes the task dir`, () => {
      const { bd, rec } = fake(bin)
      const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'aw-cwd-')))
      const text = `it's "q" $(touch ${cwd}/PWNED) \`id\` ! !! * ? end`
      const f = writeTaskFile(text)
      run(`cd '${cwd}' && ${launchCommand(agent, { kind: 'handoff', taskFile: f })}`, bd)
      const r = readFileSync(rec, 'utf8')
      expect(r.startsWith(`cwd=${cwd}\nargc=`)).toBe(true)
      expect(r.endsWith(text)).toBe(true)
      expect(r).toMatch(agent === 'claude' ? /argc=1\n/ : /argc=2\n/)
      expect(existsSync(`${cwd}/PWNED`)).toBe(false)
      expect(existsSync(f)).toBe(false)
      expect(existsSync(dirname(f))).toBe(false)
    })
  }
})

describe('discardTaskFile', () => {
  it('removes the whole yuri-handoff dir, idempotently', () => {
    const f = writeTaskFile('x')
    discardTaskFile(f)
    expect(existsSync(dirname(f))).toBe(false)
    expect(() => discardTaskFile(f)).not.toThrow()
  })
  it('refuses to delete anything else', () => {
    const d = mkdtempSync(join(tmpdir(), 'other-'))
    writeFileSync(join(d, 'task.txt'), 'k')
    discardTaskFile(join(d, 'task.txt'))
    expect(existsSync(d)).toBe(true)
    discardTaskFile('/etc/passwd')
    expect(existsSync('/etc/passwd')).toBe(true)
  })
})
