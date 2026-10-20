import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { parseNotchSettings, type NotchSettings } from '@yuri/agent-watch'

/**
 * The notch's settings file. Main owns it (not the daemon) because main decides at
 * launch whether to build the tray or the notch, before the daemon is up — and so the
 * file can move with the notch if it ever ships on its own.
 */
export const NOTCH_SETTINGS_PATH = join(homedir(), '.yuri', 'notch.json')

/** Never throws: a missing, half-written or hand-mangled file reads as defaults. */
export function loadNotchSettings(path = NOTCH_SETTINGS_PATH): NotchSettings {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    raw = undefined
  }
  return parseNotchSettings(raw)
}

/** Atomic: a crash mid-write leaves the old file, never a truncated one. */
export function saveNotchSettings(s: NotchSettings, path = NOTCH_SETTINGS_PATH): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n')
  renameSync(tmp, path)
}
