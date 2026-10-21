import { describe, expect, it } from 'vitest'
import { Buffer } from 'node:buffer'
import { agentNotchDir, backupsDir, bridgePath, hookSocketPath, installedDir, opencodePluginPath } from './paths.js'

describe('paths', () => {
  it('puts the hook socket under Application Support/AgentNotch', () => {
    expect(hookSocketPath('/h')).toBe('/h/Library/Application Support/AgentNotch/hook.sock')
    expect(agentNotchDir('/h')).toBe('/h/Library/Application Support/AgentNotch')
  })

  it('keeps the socket path under the 104-byte sun_path limit with a 32-char home name', () => {
    const home = '/Users/' + 'a'.repeat(32)
    expect(Buffer.byteLength(hookSocketPath(home))).toBeLessThan(104)
  })

  it('derives the other paths exactly', () => {
    const d = '/h/Library/Application Support/AgentNotch'
    expect(bridgePath('/h')).toBe(`${d}/bin/agent-notch-hook`)
    expect(backupsDir('/h')).toBe(`${d}/backups`)
    expect(installedDir('/h')).toBe(`${d}/installed`)
    expect(opencodePluginPath('/h')).toBe('/h/.config/opencode/plugins/agent-notch.js')
  })
})
