import { attachCommand, type SharedServerState } from './opencode-server'
import type { ThinkerStatus } from './opencode-brain'

// A type alias, not an interface: broadcast() takes Record<string, unknown>, which interfaces don't satisfy.
export type ThinkerStatusMessage = {
  type: 'thinker_status'
  status: ThinkerStatus
  /** Shell command that joins Yuri's shared opencode server; the password is read by the user's shell. */
  attach?: string
}

/** `attach` only exists while the shared server does, so the key is left off rather than sent empty. */
export function thinkerStatusMessage(
  status: ThinkerStatus,
  state: SharedServerState | null,
  home: string,
): ThinkerStatusMessage {
  return state ? { type: 'thinker_status', status, attach: attachCommand(state, home) } : { type: 'thinker_status', status }
}
