import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { openInTerminalTab, terminalLine } from './open-terminal'

let root: string
beforeEach(() => { root = fs.mkdtempSync(path.join('/tmp', 'yt-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })
const left = () => fs.readdirSync(root).filter((n) => n.startsWith('yuri-term-'))

describe('terminalLine', () => {
  it('scopes the password to the opencode process', () => {
    const line = terminalLine("'/bin/opencode' --server 'http://x' -s 'ses_1'", '/t/yuri-term-a/pw', '/t/yuri-term-a')
    expect(line.startsWith('(')).toBe(true)
    expect(line.endsWith(')')).toBe(true)
    expect(line).toContain("exec '/bin/opencode'")
    expect(line).toContain('[ -r ')
    expect(line).not.toMatch(/^export /)
  })
})

describe('openInTerminalTab', () => {
  it('writes a 0600 file in a 0700 dir, never puts the password in the line, strips the duplicate cd', async () => {
    let seen: { cwd: string; line: string; mode: number; dirMode: number; body: string } | null = null
    const openTab = async (cwd: string, line: string) => {
      const file = /\[ -r '([^']+)'/.exec(line)![1]
      seen = { cwd, line, mode: fs.statSync(file).mode & 0o777, dirMode: fs.statSync(path.dirname(file)).mode & 0o777, body: fs.readFileSync(file, 'utf8') }
      return 'ok' as const
    }
    const r = await openInTerminalTab({ openTab, tmpRoot: root, sweepMs: 10 }, {
      command: "cd '/w' && '/bin/oc' --server 'u' -s 'ses_1'", password: 'sekret-pw', directory: '/w',
    })
    expect(r).toBe('ok')
    expect(seen!.line).not.toContain('sekret-pw')
    expect(seen!.line).not.toContain("cd '/w'")
    expect(seen!.mode).toBe(0o600)
    expect(seen!.dirMode).toBe(0o700)
    expect(seen!.body).toBe('sekret-pw')
    await new Promise((res) => setTimeout(res, 40))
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
