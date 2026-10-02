/**
 * Whether a window that looks frozen should be cycled (hidden then shown) to
 * wake its renderer — see unfreezeIfStuck in index.ts for the Electron bug.
 *
 * Pure, because getting this wrong is loud: the check reads "the page says it
 * is hidden", and macOS ALSO reports a window as hidden when another window
 * fully covers it. With the opencode window open, one of the two was always
 * covered, so every focus change "found" a frozen window, cycling it focused it,
 * which covered the other — and the two ping-ponged without end.
 */
export interface UnfreezeCheck {
  /** One of Yuri's own windows. Never cycle a third-party page (the opencode window). */
  own: boolean
  visible: boolean
  minimized: boolean
  /** The focused window cannot be covered, so a 'hidden' reading there is real. */
  focused: boolean
  /** The renderer's document.visibilityState is 'hidden'. */
  pageHidden: boolean
  /** Since this window was last cycled, or null if never. */
  msSinceLastCycle: number | null
}

/** One repair per window per this long — a cycle triggers focus, which triggers
 *  the check; without a floor a wrong reading becomes a loop. */
export const UNFREEZE_COOLDOWN_MS = 15_000

export function shouldCycle(c: UnfreezeCheck): boolean {
  if (!c.own || !c.visible || c.minimized || !c.focused || !c.pageHidden) return false
  return c.msSinceLastCycle === null || c.msSinceLastCycle >= UNFREEZE_COOLDOWN_MS
}
