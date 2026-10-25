import { homedir } from 'os'
import { join, resolve } from 'path'

/**
 * Resolves local file paths, supporting `~/...` tilde expansion.
 */
export function resolveShowcasePath(rawPath: string, home = homedir()): string {
  const trimmed = rawPath.trim()
  if (trimmed.startsWith('~/')) {
    return join(home, trimmed.slice(2))
  }
  return resolve(trimmed)
}

/**
 * Converts a filesystem path into a `yuri-file://` URL for Electron.
 */
export function toYuriFileUrl(rawPath: string, home = homedir()): string {
  const resolved = resolveShowcasePath(rawPath, home)
  const normalized = resolved.startsWith('/') ? resolved : `/${resolved}`
  return `yuri-file://${encodeURI(normalized)}`
}
