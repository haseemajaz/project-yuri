import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Claude Code's OS sandbox for a specialist run's Bash (plan 2, Task 1; findings in
 * docs/superpowers/specs/2026-10-30-specialists-sandbox-spike.md). Any process running as the user
 * could otherwise read ~/.yuri/daemon-token or reach her loopback ports and answer her own cards, so
 * Yuri may approve a command only when it runs in here.
 *
 * `autoAllowBashIfSandboxed` defaults to TRUE in Claude Code: left on, every sandboxed command runs
 * without asking, which would bypass Yuri's judgment and the hard lines. It is always false here: the
 * sandbox is the second wall, never the only one.
 */
export function specialistSandboxSettings(i: { writeAllow: string[]; runDir: string; home?: string }): Record<string, unknown> {
  const home = i.home ?? os.homedir();
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: false,
      allowUnsandboxedCommands: false,
      filesystem: {
        allowWrite: [...i.writeAllow.map((p) => path.resolve(p)), path.resolve(i.runDir)],
        denyRead: [path.join(home, '.yuri'), path.join(home, '.ssh'), path.join(home, '.aws')],
      },
      // An empty strict allowlist blocks the internet AND loopback (her daemon and opencode ports).
      network: { allowedDomains: [], strictAllowlist: true, allowLocalBinding: false, allowAllUnixSockets: false },
    },
  };
}

/** Live-verified on Claude Code 2.1.310 (2026-10-30): denied read of ~/.yuri, loopback, internet and
 *  writes outside the allow list; allowed writes inside it. Re-run the spike before trusting a new CLI. */
export const CLAUDE_SHELL_JUDGEABLE = true;
