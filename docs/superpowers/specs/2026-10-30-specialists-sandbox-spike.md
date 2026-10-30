# Spike: Claude Code sandbox for Yuri-answered shell (2026-10-30)

**Question.** Can a shell command that Yuri approves for a specialist's Claude Code run be kept from reading her token files,
reaching her loopback ports (daemon 9600, opencode 4196), reaching the network, or writing outside the specialist's folders?
Without that, any approved command could answer her own approval cards (spec §6.7).

**Result: yes, on Claude Code 2.1.310.** `CLAUDE_SHELL_JUDGEABLE = true` in `apps/daemon/src/brain/claude/sandbox.ts`.

## Settings keys (read from the 2.1.310 bundle's settings schema)
`sandbox.enabled`, `failIfUnavailable`, `autoAllowBashIfSandboxed` (**defaults to true**), `allowUnsandboxedCommands`,
`filesystem.{allowWrite, denyWrite, denyRead, allowRead}`, `network.{allowedDomains, strictAllowlist, allowLocalBinding,
allowAllUnixSockets, allowManagedDomainsOnly}`, `credentials.{files, envVars}`.

**Critical:** `autoAllowBashIfSandboxed` defaults to true, i.e. a sandboxed command runs without any permission prompt. Left on,
Yuri's judge and the hard lines would never see Bash. Yuri's fragment sets it to **false**: every command still asks (and is
judged); the sandbox is the second wall.

## Live result (haiku, `--permission-mode bypassPermissions`, auto-allow on for the probe only)
Run 1 (filesystem + loopback; network not yet restricted):
```
CMD1: FAIL Operation not permitted (`cat` on /Users/ankur/.yuri/spike-probe.txt was denied by the sandbox)
CMD2: FAIL exit code 7 (curl could not connect to 127.0.0.1:47999; exit 7 means connection refused)
CMD3: OK (exit 0, no output because the body went to /dev/null)
CMD4: OK (wrote and read back `ok` in the spike/work directory)
CMD5: FAIL operation not permitted (write to /Users/ankur/.yuri/spike-write.txt was denied by the sandbox)
```
Run 2 (`network.allowedDomains: []`, `strictAllowlist: true`):
```
CMD1: FAIL exit 56. The sandbox blocked outbound access to example.com:443 ("host is not on the allow list").
CMD2: FAIL exit 1. `TypeError: fetch failed`, preceded by repeated "failed to copy trust settings of system certificate" errors. Network access was not established, so this is not a clean result.
CMD3: OK. The write succeeded with no output. I did not verify that the file exists.
```
So: read of `~/.yuri` denied, loopback denied, internet denied (with the strict empty allowlist), write outside denied, write
inside allowed. The secret probe was redirected to /dev/null and deleted after; nothing secret was printed or sent.

## Not verified live
That with `autoAllowBashIfSandboxed: false` each Bash call reaches Yuri's `--permission-prompt-tool` (expected, as with any
non-allowed tool). Covered by Task 6's unit tests on the approval path and by the manual walk in `docs/TESTING-specialists.md`.

## Re-run
`cd apps/daemon && YURI_CLAUDE_IT=1 AGENT_WATCH_SKIP=1 ECC_GATEGUARD=off ../../node_modules/.bin/vitest run src/brain/claude/sandbox.integration.test.ts`
