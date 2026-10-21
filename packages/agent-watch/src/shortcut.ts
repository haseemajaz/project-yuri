// Moving the notch's global shortcut without ever losing it: if the new one is taken by
// another app (or is not an accelerator Electron accepts), the old one keeps working.

export interface ShortcutApi {
  register(acc: string, cb: () => void): boolean
  unregister(acc: string): void
}

export const SHORTCUT_TAKEN = 'That shortcut is already used by another app.'

function tryRegister(api: ShortcutApi, acc: string, cb: () => void): boolean {
  try {
    return api.register(acc, cb)
  } catch {
    return false
  }
}

export function applyShortcut(
  api: ShortcutApi, prev: string | null, next: string, cb: () => void,
): { active: string | null; error?: string } {
  if (prev === next) return { active: prev }
  if (prev) api.unregister(prev)
  if (tryRegister(api, next, cb)) return { active: next }
  const restored = prev !== null && tryRegister(api, prev, cb)
  return { active: restored ? prev : null, error: SHORTCUT_TAKEN }
}
