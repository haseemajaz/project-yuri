import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Where the notch keeps its runtime files. The folder name is shared with the standalone
 * AgentNotch app so either can host the hook socket. The socket path must stay under
 * macOS's 104-byte sun_path limit, so keep file names short.
 */
export const agentNotchDir = (home = homedir()): string =>
  join(home, 'Library', 'Application Support', 'AgentNotch')
export const hookSocketPath = (home = homedir()): string => join(agentNotchDir(home), 'hook.sock')
export const bridgePath = (home = homedir()): string => join(agentNotchDir(home), 'bin', 'agent-notch-hook')
export const backupsDir = (home = homedir()): string => join(agentNotchDir(home), 'backups')
export const installedDir = (home = homedir()): string => join(agentNotchDir(home), 'installed')
export const opencodePluginPath = (home = homedir()): string =>
  join(home, '.config', 'opencode', 'plugins', 'agent-notch.js')
/** Where the v2 migration parked the v1 plugin (opencode v2 would not load it). */
export const opencodeDisabledPluginPath = (home = homedir()): string =>
  join(home, '.config', 'opencode', 'plugins-v1-disabled', 'agent-notch.js')

/**
 * The notch's settings file. Main owns it (not the daemon) because main decides at
 * launch whether to build the tray or the notch, before the daemon is up.
 */
export const NOTCH_SETTINGS_PATH = join(homedir(), '.yuri', 'notch.json')
