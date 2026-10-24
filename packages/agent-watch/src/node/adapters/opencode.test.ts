import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { OPENCODE_PLUGIN_MARKER, createOpencodeAdapter, opencodeOldPlugins } from './opencode.js'
import { backupsDir, opencodeDisabledPluginPath, opencodePluginPath } from '../paths.js'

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
const adapter = () => createOpencodeAdapter({ home, run: async () => ({ stdout: '2.1.2\n', code: 0 }) })
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const OURS = `${OPENCODE_PLUGIN_MARKER}\nexport const AgentNotch = async () => ({})\n`

describe('opencode v2: built in, nothing to install', () => {
  it('status reads built-in whatever is on disk (the daemon swaps in not_running / unsupported)', () => {
    expect(adapter().status(home)).toBe('built-in')
    put(opencodePluginPath(home), OURS)
    expect(adapter().status(home)).toBe('built-in')
  })

  it('the hook socket carries nothing for OpenCode any more', () => {
    const a = adapter()
    const body = { type: 'permission.asked', properties: { id: 'p', sessionID: 's', patterns: ['ls'] }, directory: '/w' }
    expect(a.parse({ agent: 'opencode', wait: 600, body })).toEqual([])
    expect(a.readSessionInfo('s', '/w', home)).toBeNull()
  })

  it('detect uses the injected runner', async () => {
    expect(await adapter().detect()).toEqual({ installed: true, version: '2.1.2' })
  })
})

describe('opencode: Remove old plugin', () => {
  it('the plan names each old plugin file, and nothing when there is none', () => {
    expect(adapter().plan(home)).toMatchObject({ alreadyInstalled: true })
    put(opencodePluginPath(home), OURS)
    put(opencodeDisabledPluginPath(home), OURS)
    const plan = adapter().plan(home)
    expect(plan.alreadyInstalled).toBe(false)
    expect(plan.summary.join('\n')).toContain(opencodePluginPath(home))
    expect(plan.summary.join('\n')).toContain(opencodeDisabledPluginPath(home))
    expect(opencodeOldPlugins(home)).toEqual([opencodePluginPath(home), opencodeDisabledPluginPath(home)])
  })

  it('deletes both copies of our v1 plugin, only when the first line is the marker', () => {
    put(opencodePluginPath(home), OURS)
    put(opencodeDisabledPluginPath(home), 'export const Theirs = 1\n') // a user file with our name
    adapter().install(home)
    expect(fs.existsSync(opencodePluginPath(home))).toBe(false)
    expect(fs.readFileSync(opencodeDisabledPluginPath(home), 'utf8')).toBe('export const Theirs = 1\n')
    expect(opencodeOldPlugins(home)).toEqual([])
  })

  it('a marker further down is not ours; remove is the same action and a no-op when nothing is there', () => {
    put(opencodePluginPath(home), `// header\n${OPENCODE_PLUGIN_MARKER}\n`)
    adapter().remove(home)
    expect(fs.existsSync(opencodePluginPath(home))).toBe(true)
    fs.rmSync(opencodePluginPath(home))
    expect(() => adapter().remove(home)).not.toThrow()
    expect(() => adapter().install(home)).not.toThrow()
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

  const entry = (token = 'tok-secret-123') => ({ type: 'remote', url: URL, headers: { Authorization: `Bearer ${token}` } })

  it('install adds only mcp.servers["yuri-notch"] (v2 shape, no `enabled`), keeping the rest, with a backup', async () => {
    write({ theme: 'x', mcp: { servers: { other: { type: 'local', command: ['a'], disabled: true } } } })
    await adapter().installReach!(home, reach)
    const j = read()
    expect(j.theme).toBe('x')
    expect(j.mcp).toEqual({ servers: { other: { type: 'local', command: ['a'], disabled: true }, 'yuri-notch': entry() } })
    expect(fs.readdirSync(backupsDir(home)).some((f) => f.startsWith('opencode-'))).toBe(true)
  })

  it('v2 fixture: status, plan and remove read mcp.servers', async () => {
    const orig = { mcp: { servers: { other: { type: 'remote', url: 'https://x' } } } }
    write({ mcp: { servers: { ...orig.mcp.servers, 'yuri-notch': entry() } } })
    const a = adapter()
    expect(await a.reachStatus!(home, URL)).toBe('installed')
    expect(a.planReach!(home, URL).alreadyInstalled).toBe(true)
    expect(await a.reachStatus!(home, 'http://127.0.0.1:4199/mcp')).toBe('outdated')
    await a.removeReach!(home)
    expect(read()).toEqual(orig)
    expect(await a.reachStatus!(home, URL)).toBe('not_installed')
  })

  it('v1 fixture: an old mcp["yuri-notch"] reads outdated, and reinstall moves it to mcp.servers', async () => {
    write({ mcp: { 'yuri-notch': { type: 'remote', url: URL, enabled: true, headers: { Authorization: 'Bearer old' } }, other: { type: 'local', command: ['a'] } } })
    const a = adapter()
    expect(await a.reachStatus!(home, URL)).toBe('outdated')
    expect(a.planReach!(home, URL).alreadyInstalled).toBe(false)
    await a.installReach!(home, reach)
    expect(read().mcp).toEqual({ other: { type: 'local', command: ['a'] }, servers: { 'yuri-notch': entry() } })
    expect(await a.reachStatus!(home, URL)).toBe('installed')
    await a.removeReach!(home)
    expect(read()).toEqual({ mcp: { other: { type: 'local', command: ['a'] } } })
  })

  it('v1 fixture: remove deletes an old mcp["yuri-notch"] too', async () => {
    write({ theme: 'x', mcp: { 'yuri-notch': { type: 'remote', url: URL, enabled: true }, other: { type: 'local', command: ['a'] } } })
    await adapter().removeReach!(home)
    expect(read()).toEqual({ theme: 'x', mcp: { other: { type: 'local', command: ['a'] } } })
  })

  it('a v2 server literally named "type" is still the v2 map; a v1 server named "servers" is not', async () => {
    const typeServer = { type: 'local', command: ['t'] }
    write({ mcp: { servers: { type: typeServer } } })
    const a = adapter()
    await a.installReach!(home, reach)
    expect(read().mcp).toEqual({ servers: { type: typeServer, 'yuri-notch': entry() } })
    expect(await a.reachStatus!(home, URL)).toBe('installed')
    await a.removeReach!(home)
    expect(read().mcp).toEqual({ servers: { type: typeServer } })

    const v1 = { mcp: { servers: { type: 'remote', url: 'https://x' } } }
    write(v1)
    await expect(a.installReach!(home, reach)).rejects.toThrow(/mcp\.servers/)
    expect(read()).toEqual(v1)
  })

  it('refuses an mcp.servers that is not the v2 map', async () => {
    write({ mcp: { servers: [1] } })
    await expect(adapter().installReach!(home, reach)).rejects.toThrow(/mcp\.servers/)
    expect(read()).toEqual({ mcp: { servers: [1] } })
  })

  it('status: not_installed / installed / outdated on a different url', async () => {
    const a = adapter()
    expect(await a.reachStatus!(home, URL)).toBe('not_installed')
    await a.installReach!(home, reach)
    expect(await a.reachStatus!(home, URL)).toBe('installed')
    expect(await a.reachStatus!(home, 'http://127.0.0.1:4199/mcp')).toBe('outdated')
  })

  it('remove deletes only our key; the file deep-equals the original', async () => {
    const orig = { theme: 'x', mcp: { servers: { other: { type: 'local', command: ['a'] } } } }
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
    expect(JSON.parse(fs.readFileSync(real, 'utf8')).mcp.servers['yuri-notch'].url).toBe(URL)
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
    expect(read().mcp.servers['yuri-notch'].headers.Authorization).toBe('Bearer new')
    await a.removeReach!(home)
    expect(fs.existsSync(cfg())).toBe(false)
  })
})
