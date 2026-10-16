import { existsSync, realpathSync, statSync } from 'fs'
import { join, resolve, sep } from 'path'

/** Folders the renderer may ask main to open: the app vault, plus the user's Obsidian
 *  vault when one is connected (read from config.json — main does not trust the page). */
export function allowedMemoryRoots(home: string, configJson: string | null): string[] {
  const roots = [join(home, '.yuri', 'vault')]
  try {
    const v = configJson ? JSON.parse(configJson)?.memoryVault : undefined
    if (v?.kind === 'obsidian' && typeof v.vaultPath === 'string' && v.vaultPath.trim()) roots.push(resolve(v.vaultPath.trim()))
  } catch { /* unreadable config — app vault only */ }
  return roots
}

export function isAllowedMemoryPath(target: string, roots: string[]): boolean {
  const t = resolve(target)
  return roots.some((r) => t === resolve(r) || t.startsWith(resolve(r) + sep))
}

/** What open-memory-path will hand to the OS: an existing markdown file whose real
 *  location (symlinks followed) is inside a root — never an app, script or folder. */
export function canOpenMemoryPath(target: string, roots: string[]): boolean {
  if (!target.toLowerCase().endsWith('.md') || !isAllowedMemoryPath(target, roots) || !existsSync(target)) return false
  try {
    if (!statSync(target).isFile()) return false
    const real = realpathSync(target)
    return isAllowedMemoryPath(real, roots.filter((r) => existsSync(r)).map((r) => realpathSync(r)))
  } catch {
    return false
  }
}

/** shell.openExternal hands a URL to the OS, which will happily launch file:// apps or
 *  other handlers; only web and mail links may leave the app that way. */
export function isSafeExternalUrl(url: string): boolean {
  try {
    return ['http:', 'https:', 'mailto:'].includes(new URL(url).protocol)
  } catch {
    return false
  }
}
