import { readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

/**
 * Whether this machine is already set up, read from ~/.yuri/config.json.
 *
 * Read from the FILE rather than asked over the daemon socket on purpose: the
 * daemon starts a Gemini Live session for any client once a key exists, so
 * connecting merely to ask "am I set up?" would spend voice quota and take the
 * microphone on every launch. This is the same file the daemon loads from, so
 * the two cannot disagree.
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
