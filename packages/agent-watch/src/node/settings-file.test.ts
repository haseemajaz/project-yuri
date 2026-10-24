import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { DEFAULT_NOTCH_SETTINGS } from '../index.js'
import { loadNotchSettings, saveNotchSettings, watchNotchSettings } from './settings-file.js'

const tmp = () => mkdtempSync(join(tmpdir(), 'yuri-notch-'))

describe('loadNotchSettings', () => {
  it('gives the defaults when there is no file yet', () => {
    expect(loadNotchSettings(join(tmp(), 'notch.json'))).toEqual(DEFAULT_NOTCH_SETTINGS)
  })

  it('gives the defaults for a file that is not JSON, is empty, or is a directory', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'bad.json'), '{not json')
    writeFileSync(join(dir, 'empty.json'), '')
    mkdirSync(join(dir, 'adir.json'))
    for (const name of ['bad.json', 'empty.json', 'adir.json']) {
      expect(loadNotchSettings(join(dir, name))).toEqual(DEFAULT_NOTCH_SETTINGS)
    }
  })
})

describe('saveNotchSettings', () => {
  it('round-trips and leaves no temp file behind', () => {
    const dir = tmp()
    const p = join(dir, 'notch.json')
    saveNotchSettings({ ...DEFAULT_NOTCH_SETTINGS, enabled: true }, p)
    expect(loadNotchSettings(p).enabled).toBe(true)
    expect(readdirSync(dir)).toEqual(['notch.json'])
  })

  it('creates the folder when it does not exist yet', () => {
    const p = join(tmp(), 'nested', '.yuri', 'notch.json')
    saveNotchSettings(DEFAULT_NOTCH_SETTINGS, p)
    expect(loadNotchSettings(p)).toEqual(DEFAULT_NOTCH_SETTINGS)
  })
})

describe('watchNotchSettings', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

  it('calls once per change, not for identical rewrites, and not after stop', async () => {
    const p = join(tmp(), 'notch.json')
    saveNotchSettings(DEFAULT_NOTCH_SETTINGS, p)
    const seen: boolean[] = []
    const stop = watchNotchSettings((s) => seen.push(s.enabled), p, 50)
    await wait(100)
    saveNotchSettings({ ...DEFAULT_NOTCH_SETTINGS, enabled: true }, p)
    await wait(300)
    expect(seen).toEqual([true])
    saveNotchSettings({ ...DEFAULT_NOTCH_SETTINGS, enabled: true }, p)
    await wait(300)
    expect(seen).toEqual([true])
    stop()
    saveNotchSettings(DEFAULT_NOTCH_SETTINGS, p)
    await wait(300)
    expect(seen).toEqual([true])
  }, 15000)

  it('a change between the caller\'s load and the watch is reported (the applied settings are the baseline)', async () => {
    const p = join(tmp(), 'notch.json')
    saveNotchSettings(DEFAULT_NOTCH_SETTINGS, p)
    const applied = loadNotchSettings(p)
    saveNotchSettings({ ...DEFAULT_NOTCH_SETTINGS, enabled: true }, p) // lands before the watch starts
    const seen: boolean[] = []
    const stop = watchNotchSettings((s) => seen.push(s.enabled), p, 50, applied)
    await wait(300)
    stop()
    expect(seen).toEqual([true])
  }, 15000)

  it('a write right after the watch starts (before its first stat) is not missed', async () => {
    const p = join(tmp(), 'notch.json')
    saveNotchSettings(DEFAULT_NOTCH_SETTINGS, p)
    const applied = loadNotchSettings(p)
    const seen: boolean[] = []
    const stop = watchNotchSettings((s) => seen.push(s.enabled), p, 50, applied)
    saveNotchSettings({ ...DEFAULT_NOTCH_SETTINGS, enabled: true }, p)
    await wait(300)
    stop()
    expect(seen).toEqual([true])
  }, 15000)
})
