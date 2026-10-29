// Mirrors packages/shared-types/src/mac-permissions.ts (main + preload do not depend on it)
export type MacPermissionKind = 'microphone' | 'screen' | 'accessibility' | 'automation' | 'full_disk'
export type MacPermissionStatus = 'granted' | 'missing' | 'unknown' | 'not_needed'
export type MacPermissionStatuses = Record<MacPermissionKind, MacPermissionStatus>

export interface AutomationTargets {
  systemEvents: MacPermissionStatus
  iterm: MacPermissionStatus
}

export interface MacPermissionNeed {
  kind: MacPermissionKind
  reason: string
  feature: string
}

export const MAC_PERMISSION_KINDS: readonly MacPermissionKind[] = [
  'microphone',
  'screen',
  'accessibility',
  'automation',
  'full_disk',
]

export function mediaToStatus(s: string): MacPermissionStatus {
  if (s === 'granted') return 'granted'
  if (s === 'denied' || s === 'restricted' || s === 'not-determined') return 'missing'
  return 'unknown'
}

export function fdaFromProbe(err: { code?: string } | null): MacPermissionStatus {
  if (err === null) return 'granted'
  if (err.code === 'EPERM' || err.code === 'EACCES') return 'missing'
  if (err.code === 'ENOENT') return 'unknown'
  return 'unknown'
}

export function automationFromTargets(t: AutomationTargets): MacPermissionStatus {
  if (t.systemEvents === 'missing' || t.iterm === 'missing') return 'missing'
  const nonNotNeeded = [t.systemEvents, t.iterm].filter((s) => s !== 'not_needed')
  if (nonNotNeeded.length === 0) return 'not_needed'
  if (nonNotNeeded.every((s) => s === 'granted')) return 'granted'
  return 'unknown'
}

export function automationFromOsa(code: number | null, stderr: string): MacPermissionStatus {
  if (code === 0) return 'granted'
  if (/-1743|not authori[sz]ed/i.test(stderr)) return 'missing'
  return 'unknown'
}

export const PANES: Record<MacPermissionKind, string> = {
  microphone: 'Privacy_Microphone',
  screen: 'Privacy_ScreenCapture',
  accessibility: 'Privacy_Accessibility',
  automation: 'Privacy_Automation',
  full_disk: 'Privacy_AllFiles',
}
