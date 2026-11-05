import { isReady, type Permission } from '../stores/setup'

export const SETUP_OPTIONAL_SEEN_KEY = 'yuri_setup_optional_seen'

export function isOptionalSeen(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(SETUP_OPTIONAL_SEEN_KEY) === '1'
  } catch {
    return false
  }
}

export function markOptionalSeen(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SETUP_OPTIONAL_SEEN_KEY, '1')
    }
  } catch {
    // storage can throw, ignore
  }
}

export interface SetupDecisionInput {
  hasKey: boolean | null
  micPermission: Permission
  wasEverShownThisLaunch: boolean
  optionalSeen: boolean
}

/**
 * Pure decision for whether the SetupGate should be rendered.
 *
 * Rules:
 * 1. If the app is NOT ready (missing key or undetermined/denied mic), setup is needed and must be shown.
 * 2. If the app is ready:
 *    - If optional was already seen in a prior run (or just marked seen), setup is NOT needed.
 *    - If setup was NOT shown during this launch (the app started up already ready), setup is NOT needed.
 *    - If setup WAS shown during this launch (the user walked through blocking setup), keep the gate open
 *      on the optional permissions step until the user clicks Skip or Continue.
 */
export function shouldShowSetupGate(input: SetupDecisionInput): boolean {
  const ready = isReady({ hasKey: input.hasKey, micPermission: input.micPermission })
  if (!ready) {
    return true
  }
  // Once ready:
  if (input.optionalSeen) {
    return false
  }
  return input.wasEverShownThisLaunch
}
