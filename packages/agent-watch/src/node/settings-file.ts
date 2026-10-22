import { mkdirSync, readFileSync, renameSync, unwatchFile, watchFile, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { NOTCH_SETTINGS_PATH } from './paths.js'
import { parseNotchSettings, type NotchSettings } from '../index.js'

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

/**
 * Calls `onChange` with the parsed settings when the file changes to a value different
 * from the last one seen (a rewrite with identical content is silent). Returns a stop fn.
 */
export function watchNotchSettings(
  onChange: (s: NotchSettings) => void,
  path = NOTCH_SETTINGS_PATH,
  intervalMs = 1000,
): () => void {
  let last = JSON.stringify(loadNotchSettings(path))
  const listener = (): void => {
    const next = loadNotchSettings(path)
    const key = JSON.stringify(next)
    if (key === last) return
    last = key
    onChange(next)
  }
  watchFile(path, { interval: intervalMs }, listener)
  return () => unwatchFile(path, listener)
}
