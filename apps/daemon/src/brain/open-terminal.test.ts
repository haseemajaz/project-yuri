import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { openInTerminalTab, terminalLine, terminalScript } from './open-terminal'

let root: string
beforeEach(() => { root = fs.mkdtempSync(path.join('/tmp', 'yt-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })
const left = () => fs.readdirSync(root).filter((n) => n.startsWith('yuri-term-'))
const scriptOf = (line: string) => /^\/bin\/sh '([^']+)'$/.exec(line)![1]

describe('terminalScript / terminalLine', () => {
  it('scopes the password to the opencode process', () => {
    const script = terminalScript("'/bin/opencode' --server 'http://x' -s 'ses_1'", '/t/yuri-term-a/pw', '/t/yuri-term-a')
    expect(script).toContain("exec '/bin/opencode'")
    expect(script).toContain('[ -r ')
    expect(script).not.toMatch(/^export /)
  })

  it('the typed line is only /bin/sh and a quoted path, so any login shell (fish, csh) runs it the same', () => {
    expect(terminalLine('/t/yuri-term-a/run.sh')).toBe("/bin/sh '/t/yuri-term-a/run.sh'")
    expect(terminalLine("/t/it's/run.sh")).toBe("/bin/sh '/t/it'\\''s/run.sh'")
  })
})

describe('openInTerminalTab', () => {
  it('writes 0600 files in a 0700 dir, never puts the password in the line, strips the duplicate cd', async () => {
    let seen: { cwd: string; line: string; mode: number; scriptMode: number; dirMode: number; body: string; script: string } | null = null
    const openTab = async (cwd: string, line: string) => {
      const scriptFile = scriptOf(line)
      const script = fs.readFileSync(scriptFile, 'utf8')
      const file = /\[ -r '([^']+)'/.exec(script)![1]
      seen = {
        cwd, line, script,
        mode: fs.statSync(file).mode & 0o777,
        scriptMode: fs.statSync(scriptFile).mode & 0o777,
        dirMode: fs.statSync(path.dirname(file)).mode & 0o777,
        body: fs.readFileSync(file, 'utf8'),
      }
      return 'ok' as const
    }
    const r = await openInTerminalTab({ openTab, tmpRoot: root, sweepMs: 10 }, {
      command: "cd '/w' && '/bin/oc' --server 'u' -s 'ses_1'", password: 'sekret-pw', directory: '/w',
    })
    expect(r).toBe('ok')
    expect(seen!.line).not.toContain('sekret-pw')
    expect(seen!.script).not.toContain('sekret-pw')
    expect(seen!.script).not.toContain("cd '/w'")
    expect(seen!.script).toContain("exec '/bin/oc' --server 'u' -s 'ses_1'")
    expect(seen!.mode).toBe(0o600)
    expect(seen!.scriptMode).toBe(0o600)
    expect(seen!.dirMode).toBe(0o700)
    expect(seen!.body).toBe('sekret-pw')
    await new Promise((res) => setTimeout(res, 40))
    expect(left()).toEqual([])
  })

  it('the line, run, hands the password only to the exec\'d command and removes the temp dir', async () => {
    let out = ''
    const openTab = async (_cwd: string, line: string) => {
      // Run the typed line through a shell as a terminal would; the command stands in for opencode.
      out = execFileSync('/bin/sh', ['-c', line], { encoding: 'utf8', env: { PATH: process.env.PATH } })
      return 'ok' as const
    }
    await openInTerminalTab({ openTab, tmpRoot: root, sweepMs: 60_000 }, { command: 'printenv OPENCODE_PASSWORD', password: 'sekret-pw', directory: '/w' })
    expect(out.trim()).toBe('sekret-pw')
    expect(left()).toEqual([])
  })

  it.each(['denied', 'failed'] as const)('removes the temp dir when openTab says %s', async (result) => {
    const r = await openInTerminalTab({ openTab: async () => result, tmpRoot: root }, { command: 'x', password: 'p', directory: '/w' })
    expect(r).toBe(result)
    expect(left()).toEqual([])
  })

  it('removes the temp dir when openTab throws', async () => {
    await expect(openInTerminalTab({ openTab: async () => { throw new Error('boom') }, tmpRoot: root }, { command: 'x', password: 'p', directory: '/w' })).rejects.toThrow('boom')
    expect(left()).toEqual([])
  })
})
