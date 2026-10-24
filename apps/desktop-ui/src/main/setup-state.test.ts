import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { readDaemonPort, readDaemonToken, readSetupState } from './setup-state'

/** A throwaway HOME containing exactly the config given (or none at all). */
function homeWith(config?: unknown): string {
  const home = mkdtempSync(join(tmpdir(), 'yuri-home-'))
  if (config !== undefined) {
    mkdirSync(join(home, '.yuri'), { recursive: true })
    writeFileSync(
      join(home, '.yuri', 'config.json'),
      typeof config === 'string' ? config : JSON.stringify(config),
    )
  }
  return home
}

describe('readSetupState', () => {
  it('reports a virgin machine as not set up', () => {
    // The genuine first run: no ~/.yuri at all.
    expect(readSetupState(homeWith())).toEqual({ hasKey: false, keyCount: 0 })
  })

  it('reports a configured machine as set up, so setup is not asked for again', () => {
    const home = homeWith({ ai: { gemini: { keys: ['AIzaOne', 'AIzaTwo'] } } })
    expect(readSetupState(home)).toEqual({ hasKey: true, keyCount: 2 })
  })

  it('stays set up across launches — nothing is consumed by reading', () => {
    const home = homeWith({ ai: { gemini: { keys: ['AIzaOne'] } } })
    expect(readSetupState(home).hasKey).toBe(true)
    expect(readSetupState(home).hasKey).toBe(true)
    expect(readSetupState(home).hasKey).toBe(true)
  })

  it('does not count blank entries as keys', () => {
    // An array of empty strings has a length but configures nothing; calling
    // that "set up" sends the user back to the failure setup exists to prevent.
    expect(readSetupState(homeWith({ ai: { gemini: { keys: ['', '   '] } } })))
      .toEqual({ hasKey: false, keyCount: 0 })
    expect(readSetupState(homeWith({ ai: { gemini: { keys: ['', 'AIzaReal'] } } })))
      .toEqual({ hasKey: true, keyCount: 1 })
  })

  it('treats a config with no keys section as not set up', () => {
    expect(readSetupState(homeWith({ voice: { language: 'en' } })).hasKey).toBe(false)
    expect(readSetupState(homeWith({ ai: { gemini: {} } })).hasKey).toBe(false)
  })

  it('treats a malformed config as not set up rather than throwing', () => {
    // Setup can repair a broken config; assuming it is fine cannot.
    expect(readSetupState(homeWith('{ not json'))).toEqual({ hasKey: false, keyCount: 0 })
  })
})

describe('readDaemonPort', () => {
  it('reads the port Settings saved', () => {
    expect(readDaemonPort(homeWith({ server: { port: 9700, host: 'localhost' } }))).toBe(9700)
  })

  it('falls back to 9600 with no file, a broken file, or a nonsense port', () => {
    expect(readDaemonPort(homeWith())).toBe(9600)
    expect(readDaemonPort(homeWith('{oops'))).toBe(9600)
    expect(readDaemonPort(homeWith({ server: { port: 80 } }))).toBe(9600)
  })
})

describe('readDaemonToken', () => {
  it('uses the token main gave the daemon it forked', () => {
    expect(readDaemonToken('forked-token', homeWith())).toBe('forked-token')
  })

  it('otherwise reads the one the daemon wrote, fresh each time', () => {
    const home = homeWith({})
    expect(readDaemonToken(null, home)).toBe('')
    writeFileSync(join(home, '.yuri', 'daemon-token'), 'first\n')
    expect(readDaemonToken(null, home)).toBe('first')
    writeFileSync(join(home, '.yuri', 'daemon-token'), 'second')
    expect(readDaemonToken(null, home)).toBe('second')
  })
})
