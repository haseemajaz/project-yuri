import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { DEFAULT_NOTCH_SETTINGS } from '@yuri/agent-watch'
import { loadNotchSettings, saveNotchSettings } from './notch-settings'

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
