import { readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

/**
 * Whether this machine is already set up, read from ~/.yuri/config.json.
 *
 * Read from the FILE so the answer is there before the daemon is even up (the
 * packaged app forks it as the windows load). Connecting is free now — the
 * daemon starts a Gemini Live session only on `start_session`, and its link
 * snapshot also carries `setup_status` — but this needs no daemon at all. This
 * is the same file the daemon loads from, so the two cannot disagree.
 *
 * Derived every launch rather than remembered with a "setup completed" flag: a
 * flag goes on claiming everything is fine after the user removes their last
 * key, which is precisely when they need the setup flow back.
 */
export interface SetupState {
  hasKey: boolean
  keyCount: number
}

export function readSetupState(home = homedir()): SetupState {
  try {
    const raw = readFileSync(join(home, '.yuri', 'config.json'), 'utf-8')
    const keys = JSON.parse(raw)?.ai?.gemini?.keys
    // Blank entries are not keys. An array of empty strings has a length but
    // configures nothing, and treating it as set up would send the user
    // straight back to the failure setup exists to prevent.
    const keyCount = Array.isArray(keys)
      ? keys.filter((k: unknown) => typeof k === 'string' && k.trim().length > 0).length
      : 0
    return { hasKey: keyCount > 0, keyCount }
  } catch {
    // No file yet is the ordinary first-run case, not an error. Malformed JSON
    // lands here too, and "not set up" is the safe reading of it — setup can fix
    // a broken config, whereas assuming it is fine cannot.
    return { hasKey: false, keyCount: 0 }
  }
}

/**
 * The daemon's port, from the same file the daemon reads it from (Settings →
 * Advanced). Both main (to wait for the daemon) and the windows (to connect to it)
 * need it before any socket exists, so it cannot be asked over the socket.
 */
export function readDaemonPort(home = homedir()): number {
  try {
    const port = JSON.parse(readFileSync(join(home, '.yuri', 'config.json'), 'utf-8'))?.server?.port
    if (Number.isInteger(port) && port >= 1024 && port <= 65535) return port
  } catch {
    // No file yet, or a broken one: the default is what the daemon falls back to too.
  }
  return 9600
}

/**
 * The token a window must present to open the daemon socket (the daemon's
 * socket-auth.ts). Main generates it and hands it to the daemon it forks; when
 * main did not fork the daemon (dev: turbo starts it; or one was already up), the
 * daemon's own token is in ~/.yuri/daemon-token, written 0600 once it listens.
 * Read fresh on every ask: a dev daemon restarting under tsx watch makes a new one.
 */
export function readDaemonToken(forked: string | null, home = homedir()): string {
  if (forked) return forked
  try {
    return readFileSync(join(home, '.yuri', 'daemon-token'), 'utf-8').trim()
  } catch {
    // Not listening yet: the link's retry asks again.
    return ''
  }
}
