// The one script every agent's hook runs: `agent-notch-hook <agent> <wait-seconds>`, JSON on stdin.
// It must never block or fail an agent: no daemon (no socket) means print nothing and exit 0.
import fs from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { bridgePath, hookSocketPath } from './paths.js'

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

export function bridgeScript(socketPath: string): string {
  const sock = shQuote(socketPath)
  return `#!/bin/sh
# agent-notch-hook <agent> <wait-seconds>: forwards a hook payload (stdin) to the notch.
[ -n "$AGENT_WATCH_SKIP" ] && exit 0
# Claude SDK / headless runs (entrypoint sdk-*) are background work, not the user's sessions.
[ "$1" = claude ] && case "$CLAUDE_CODE_ENTRYPOINT" in sdk-*) exit 0 ;; esac
[ -S ${sock} ] || exit 0
wait="\${2:-30}"
case "$wait" in ''|*[!0-9]*) wait=30 ;; esac
[ "$wait" -ge 1 ] || wait=1
/usr/bin/curl -sf --max-time "$wait" --unix-socket ${sock} -H 'Expect:' -H "X-Agent: $1" -H "X-Wait: $wait" -H "X-Term: \${ITERM_SESSION_ID:-}" --data-binary @- http://localhost/hook 2>/dev/null
exit 0
`
}

/** Rewrites an installed bridge that differs from the current script (atomic, 0755). Never creates one. */
export function refreshBridge(home = homedir()): boolean {
  const file = bridgePath(home)
  const want = bridgeScript(hookSocketPath(home))
  try {
    if (fs.readFileSync(file, 'utf8') === want) return false
  } catch {
    return false
  }
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, want, { mode: 0o755 })
  fs.chmodSync(tmp, 0o755)
  fs.renameSync(tmp, file)
  return true
}

/** Writes the bridge (0755) and returns its path. */
export function installBridge(home = homedir()): string {
  const file = bridgePath(home)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, bridgeScript(hookSocketPath(home)), { mode: 0o755 })
  fs.chmodSync(file, 0o755)
  return file
}
