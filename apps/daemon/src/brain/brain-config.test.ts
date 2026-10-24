import { describe, expect, test } from 'vitest'
import { brainServerEnv, buildBrainConfig, userOpencodeDb, YURI_MCP_ALLOW } from './brain-config'

const c = buildBrainConfig({
  pluginPath: '/p/opencode-plugin',
  endpoint: { url: 'http://127.0.0.1:4198/mcp', token: 't' },
  pluginToken: 'pt',
  endpointBase: 'http://127.0.0.1:4198',
})

describe('buildBrainConfig', () => {
  test('config loads the yuri plugin with its endpoint options', () => {
    expect(c.plugins).toEqual([
      { package: '/p/opencode-plugin', options: { endpoint: 'http://127.0.0.1:4198', token: 'pt' } },
    ])
  })
  test('config adds the yuri MCP with the opencode consumer header', () => {
    expect((c.mcp as any).servers.yuri).toEqual({
      type: 'remote',
      url: 'http://127.0.0.1:4198/mcp',
      headers: { Authorization: 'Bearer t' },
    })
  })
  test("config disables the user's Reach entry", () => {
    // A full entry: 2.1.2 drops a partial {disabled:true} as malformed (live, Task 16).
    expect((c.mcp as any).servers['yuri-notch']).toEqual({ type: 'remote', url: 'http://127.0.0.1:9/disabled', disabled: true })
  })
  test('config allows the yuri MCP tools without a prompt', () => {
    expect(c.permissions).toEqual(YURI_MCP_ALLOW)
    expect(YURI_MCP_ALLOW).toEqual([{ action: 'yuri_*', resource: '*', effect: 'allow' }])
  })
})

describe('brainServerEnv', () => {
  test('env isolates runtime dirs and shares the user DB', () => {
    const e = brainServerEnv({
      password: 'pw',
      home: '/h',
      config: { a: 1 },
      base: { PATH: '/bin', OPENCODE_SERVER_PASSWORD: 'leak' },
    })
    expect(e.OPENCODE_PASSWORD).toBe('pw')
    expect(e.OPENCODE_SERVER_PASSWORD).toBeUndefined()
    expect(e.XDG_DATA_HOME).toBe('/h/.yuri/opencode-home/data')
    expect(e.XDG_STATE_HOME).toBe('/h/.yuri/opencode-home/state')
    expect(e.XDG_CACHE_HOME).toBe('/h/.yuri/opencode-home/cache')
    expect(e.OPENCODE_DB).toBe('/h/.local/share/opencode/opencode.db')
    expect(e.OPENCODE_DISABLE_AUTOUPDATE).toBe('1')
    expect(e.AGENT_WATCH_SKIP).toBe('1')
    expect(JSON.parse(e.OPENCODE_CONFIG_CONTENT!)).toEqual({ a: 1 })
    expect(e.OPENCODE_CONFIG_DIR).toBeUndefined()
    expect(e.PATH).toBe('/bin')
  })
  test('drops an inherited OPENCODE_CONFIG_DIR and never mutates base', () => {
    const base = { OPENCODE_CONFIG_DIR: '/x', OPENCODE_SERVER_PASSWORD: 'leak' }
    const e = brainServerEnv({ password: 'pw', home: '/h', config: {}, base })
    expect(e.OPENCODE_CONFIG_DIR).toBeUndefined()
    expect(base).toEqual({ OPENCODE_CONFIG_DIR: '/x', OPENCODE_SERVER_PASSWORD: 'leak' })
  })
  test('userOpencodeDb path', () => {
    expect(userOpencodeDb('/h')).toBe('/h/.local/share/opencode/opencode.db')
  })
})
