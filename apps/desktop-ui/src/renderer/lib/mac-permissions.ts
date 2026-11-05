// Mirrors packages/shared-types/src/mac-permissions.ts (the renderer does not depend on it)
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

export interface PermissionRowDef {
  kind: MacPermissionKind
  group: 'needed' | 'control' | 'optional'
  title: string
  reason: string
}

export const PERMISSION_ROWS: readonly PermissionRowDef[] = [
  {
    kind: 'microphone',
    group: 'needed',
    title: 'Microphone',
    reason: 'So she can hear you.',
  },
  {
    kind: 'screen',
    group: 'needed',
    title: 'Screen Recording',
    reason: "So she can see what's on your screen.",
  },
  {
    kind: 'accessibility',
    group: 'control',
    title: 'Accessibility',
    reason: 'Click, type and press keys for you.',
  },
  {
    kind: 'automation',
    group: 'control',
    title: 'Automation',
    reason: 'Control System Events and iTerm.',
  },
  {
    kind: 'full_disk',
    group: 'optional',
    title: 'Full Disk Access',
    reason: 'Only needed to control your own Chrome.',
  },
]

export const GROUP_TITLES = {
  needed: 'Needed',
  control: 'For controlling your Mac',
  optional: 'Optional',
} as const

export function missingBadgeCount(s: MacPermissionStatuses | null): number {
  if (!s) return 0
  let count = 0
  for (const row of PERMISSION_ROWS) {
    if (row.group === 'needed' || row.group === 'control') {
      if (s[row.kind] === 'missing') {
        count++
      }
    }
  }
  return count
}

export const STATUS_LABEL: Record<MacPermissionStatus, string> = {
  granted: 'Granted',
  missing: 'Missing',
  unknown: 'Checked on first use',
  not_needed: 'Not needed on this system',
}

export const CARD_TITLE: Record<MacPermissionKind, string> = {
  microphone: 'Microphone is off',
  screen: 'Screen Recording is off',
  accessibility: 'Accessibility is off',
  automation: 'Automation is off',
  full_disk: 'Full Disk Access is off',
}

export interface MacPermissionBridge {
  getMacPermissions?: () => Promise<{ statuses: MacPermissionStatuses; automation: AutomationTargets }>
  testAutomation?: () => Promise<AutomationTargets>
  openPrivacySettings?: (kind: MacPermissionKind) => Promise<boolean>
}

export const macBridge = (): MacPermissionBridge =>
  (window as unknown as { yuri?: MacPermissionBridge }).yuri ?? {}
