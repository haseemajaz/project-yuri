import type { ThinkerStatus } from './opencode-brain'

// A type alias, not an interface: broadcast() takes Record<string, unknown>, which interfaces don't satisfy.
// No `attach` any more: the v1 shared server it joined is gone, and "Open in terminal"
// (OpencodeBrain.openInTerminalCommand) replaces it per session.
export type ThinkerStatusMessage = {
  type: 'thinker_status'
  status: ThinkerStatus
}

export function thinkerStatusMessage(status: ThinkerStatus): ThinkerStatusMessage {
  return { type: 'thinker_status', status }
}

/**
 * Whether background work (a project study) should be handed to the brain now. It runs on her
 * own pinned binary, so the user's PATH says nothing: only a brain that is up, or not started
 * yet, is worth a job. A download, a version mismatch or a failed start would only turn the
 * study into a "failed, retry tomorrow".
 */
export function brainCanRun(status: ThinkerStatus): boolean {
  return status.state === 'ready' || status.state === 'idle'
}
