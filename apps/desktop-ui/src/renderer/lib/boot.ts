/**
 * What the boot screen shows while the dashboard starts. Pure, so the rules are tested.
 *
 * The window used to appear as an empty dark rectangle for seconds: Electron shows it
 * at its first paint, while the dashboard bundle is still loading and the daemon link
 * is not up yet. The boot screen (static markup in index.html, then BootScreen.tsx)
 * covers that until Yuri can actually show something real.
 *
 * Ready = the dashboard has mounted, its link is up and the daemon's join snapshot has
 * arrived (`setup_status` is part of it). It never waits on voice: connecting the link
 * costs nothing, while starting a voice session is the user's choice.
 */
import type { LinkStatus } from '../stores/connection'

export interface BootInputs {
  /** The lazy dashboard bundle has loaded and mounted. */
  dashboardMounted: boolean
  link: LinkStatus
  /** The daemon's join snapshot has reached this window. */
  daemonReported: boolean
  /** Since the window started loading. */
  elapsedMs: number
  /** An earlier view was stalled. A daemon that is down makes the link cycle
   *  down → connecting → down on every retry; without this the message and its
   *  button would flicker in and out with it. */
  stalledBefore?: boolean
}

export interface BootView {
  /** Index into BOOT_STEPS of the step in progress (BOOT_STEPS.length when done). */
  step: number
  done: boolean
  /** Taking too long or the daemon is unreachable: say so, offer to go on. */
  stalled: boolean
  detail: string
}

export const BOOT_STEPS = ['Waking up', 'Connecting to her engine', 'Loading her memory'] as const

/** Past this, the screen stops pretending it is about to finish. */
export const BOOT_STALL_MS = 20_000

export function bootView(s: BootInputs): BootView {
  const step = !s.dashboardMounted ? 0 : s.link !== 'up' ? 1 : 2
  const done = s.dashboardMounted && s.link === 'up' && s.daemonReported
  if (done) return { step: BOOT_STEPS.length, done: true, stalled: false, detail: 'Ready' }
  // `down` is only reported after several failed attempts (lib/link.ts), so it is a real
  // problem, not the first second of a daemon still starting.
  if (s.dashboardMounted && (s.link === 'down' || (s.stalledBefore && s.link !== 'up'))) {
    return { step, done: false, stalled: true, detail: "Her engine isn't answering yet. Still trying…" }
  }
  if (s.elapsedMs >= BOOT_STALL_MS || s.stalledBefore) {
    return { step, done: false, stalled: true, detail: 'This is taking longer than usual. Still trying…' }
  }
  return { step, done: false, stalled: false, detail: `${BOOT_STEPS[step]}…` }
}

/** Only the dashboard boots this way: the notch and tray windows are small and come up hidden. */
export function showsBootScreen(hash: string): boolean {
  return hash !== '#/notch' && hash !== '#/mini'
}
