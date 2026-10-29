/**
 * The macOS permissions Yuri needs, shared by Electron main (which reads them), the renderer
 * (which draws them) and the daemon (which raises a card when a feature hits a missing one).
 */
export type MacPermissionKind = 'microphone' | 'screen' | 'accessibility' | 'automation' | 'full_disk';

/** `unknown`: cannot be read without using it (Automation before a test) — never shown as a guess. */
export type MacPermissionStatus = 'granted' | 'missing' | 'unknown' | 'not_needed';

export type MacPermissionStatuses = Record<MacPermissionKind, MacPermissionStatus>;

/** Automation is granted per target app; the row shows these two. */
export interface AutomationTargets {
  systemEvents: MacPermissionStatus;
  iterm: MacPermissionStatus;
}

/** Payload of the daemon's `mac_permission_needed` card. */
export interface MacPermissionNeed {
  kind: MacPermissionKind;
  reason: string;
  feature: string;
}

export const MAC_PERMISSION_KINDS: readonly MacPermissionKind[] = ['microphone', 'screen', 'accessibility', 'automation', 'full_disk'];
