# agy shell commands through Yuri's approval — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Yuri's agy jobs run in the right project folder. When agy needs a shell command,
Yuri asks the user (a click on the approval card) instead of agy silently giving up.

**Architecture:**
- A pure resolver picks a job's folder.
- A named `yuri-approvals` entry in `~/.gemini/config/hooks.json` runs a small `sh` bridge
  only for Yuri's runs.
- The bridge POSTs to a new `/agy/approve` route on the daemon's existing loopback connector
  endpoint. The route asks through the existing `ApprovalBroker` (`yuri-` ids, click-only)
  and answers `auto_approve` or `deny`.

**Tech Stack:** TypeScript, Node `http` (the existing endpoint), POSIX `sh` + `/usr/bin/curl`,
React, vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-20-yuri-notch-design.md` §13. Builds on the agents
plan (`2026-10-20-yuri-agents-agy-shared-opencode.md`), which is done.

## Global Constraints

- **No commits.** Tests use fakes only. **No real `agy` runs in tests.** Rebuild changed
  packages before their consumers typecheck (CLAUDE.md §1).
- **Verified agy 1.4.3 hook facts:**
  - hooks.json is keyed by name: `{"yuri-approvals": {"enabled": true, "PreToolUse":
    [{"matcher": "run_command", "hooks": [{"type": "command", "command": "<bridge>", "timeout": <s>}]}]}}`;
  - the hook runs via `sh -c`;
  - stdin includes `conversationId`, `toolCall.name`, `toolCall.args.CommandLine`, `workspacePaths`;
  - `{"decision":"auto_approve"}` runs the command; `{"decision":"deny","reason":"…"}` blocks
    it and agy sees the reason; `allow` does **not** approve;
  - env vars set when agy is launched reach the hook.
- **Paths:** the hook file is `~/.gemini/config/hooks.json`. Back it up to
  `~/.yuri/backups/agy-hooks-<ISO>.json` and keep the install record in
  `~/.yuri/agy-hooks-installed.json`. The bridge lives at `~/.yuri/bin/yuri-agy-approve`
  (0755).
- **Env given to Yuri's agy runs:** `YURI_AGY_JOB=<jobId>`,
  `YURI_AGY_URL=<loopback endpoint base url>`, `YURI_AGY_TOKEN=<endpoint bearer>`. The
  bridge exits 0 with no output when `YURI_AGY_JOB` is empty, so the user's own sessions are
  untouched.
- **Approval:** click-only, through the existing `approvals` broker (prefix `yuri-`). The
  need is `kind: 'agent_shell'`, `action: 'Antigravity wants to run a command'`,
  `target: <CommandLine>`, `who: 'Antigravity'`, and it is `once` per request.
  - **"Always"** is scoped to the job: it auto-approves the identical `CommandLine` for the
    same `YURI_AGY_JOB` until the job ends, held in a per-job set in the daemon, not the
    broker's global `allowed`.
  - It **times out** after `APPROVAL_TIMEOUT_MS` (2 min) → deny.
  - The hook `timeout` is **150** s (covers the 2-minute approval wait). If the Task 0 check
    shows agy caps hook timeouts lower, use that cap and shorten the approval wait to fit.
- **Deny reasons** (exact):
  - "Denied from Yuri."
  - "Yuri didn't get an answer in time."
  - "Yuri isn't running." (bridge fallback when curl fails while `YURI_AGY_JOB` is set)
- **Never log** the bearer or the command's env.

## Review Focus

1. **The user's own agy session** (no `YURI_AGY_JOB`): the bridge prints nothing and exits
   at once, so agy behaves exactly as before. → Task 2 bridge test.
2. **The daemon is down or restarting while a Yuri agy job asks:** deny with "Yuri isn't
   running.", never a hang past the hook timeout. → Task 2 bridge test (no server).
3. **Concurrent requests from two jobs, or two calls in one job:** each gets its own card,
   and "always" in job A doesn't approve the command in job B. → Task 3 test.
4. **A task that names a project that isn't a known project dir** ("analyze foo"): fall back
   to `~/.yuri/workspace`, never a wrong or guessed folder. Paths outside the home folder are
   never used. → Task 1 test.
5. **Remove after install,** with the user's other named hooks present (Phase 2's
   `agent-notch` entry included): every other key is untouched, and a file we created is
   deleted when it ends up `{}`. → Task 2 test.

---

### Task 0: Hook-timeout check (throwaway, ≤2 agy runs, scratch only)
- [ ] In a scratch workspace with a `.agents/hooks.json` PreToolUse `run_command` hook that
  sleeps 45 s and then prints `{"decision":"auto_approve"}` (hook `timeout: 150`): does agy
  wait for it and run the command? Record whether agy honours timeouts over 30 s. If it
  doesn't, test `timeout: 30` with a 35 s sleep to see what happens on expiry (deny? run?).
- [ ] Ledger `Spike:` lines; Task 2 and Task 3 use the result.

### Task 1: Resolve a job's folder from the task
**Files:** Create `apps/daemon/src/agents/job-cwd.ts` + test. Modify the `dispatch_subagent`
handler in `apps/daemon/src/agents/tool-agent.ts` (or the job-manager call site) to use it
when no `cwd` is given. This applies to all agents, not just agy.
```ts
export function resolveJobCwd(input: { cwd?: string; task: string; projectDirs: string[]; home: string; exists: (p: string) => boolean; listDir: (p: string) => string[] }): { cwd: string | null; reason: 'given' | 'path_in_task' | 'project_named' | 'none' }
```
- **Order:**
  1. A given `cwd` that exists is used.
  2. An absolute path in the task (the longest existing directory prefix, under `home`) is
     used.
  3. A child directory of any `projectDirs` entry whose name appears in the task as a whole
     word (case-insensitive; `-`/`_` count as word characters) is used. If several match, the
     longest name wins, then the first projectDir.
  4. Otherwise `null` (the caller keeps today's `~/.yuri/workspace`).
- Tests:
  - "Scan … the creamy-heaven project in /Users/ankur/Projects/" with projectDirs
    `['/Users/ankur/Projects']` → `/Users/ankur/Projects/creamy-heaven` (`project_named`
    beats the parent path because it is deeper).
  - Given cwd → `given`.
  - An unknown name → `none` (Review Focus 4).
  - `/etc/hosts` in the task → ignored (outside `home`).
  - Ties.

### Task 2: The bridge script and the hook-entry installer
**Files:** Create `apps/daemon/src/agy/approval-hook.ts` + test.
```ts
export const AGY_HOOK_NAME = 'yuri-approvals'
export function bridgeScript(): string          // POSIX sh, see below
export function hookEntry(bridgePath: string, timeoutS: number): Record<string, unknown>
export function planInstall(current: unknown): { summary: string[]; alreadyInstalled: boolean }
export function applyInstall(current: unknown, bridgePath: string, timeoutS: number): { next: Record<string, unknown>; createdFile: boolean }
export function applyRemove(current: unknown, record: { createdFile: boolean } | null): Record<string, unknown> | null   // null = delete the file
export function status(current: unknown, bridgePath: string): 'installed' | 'not_installed' | 'outdated'
export function install(home: string): void     // write bridge 0755, backup, merge, record
export function remove(home: string): void
```
- **Bridge:**
  1. `[ -n "$YURI_AGY_JOB" ] || exit 0`.
  2. `/usr/bin/curl -sf --max-time 145 -H "Authorization: Bearer $YURI_AGY_TOKEN" -H 'Content-Type: application/json' --data-binary @- "$YURI_AGY_URL/agy/approve?job=$YURI_AGY_JOB"`.
  3. If curl fails, print `{"decision":"deny","reason":"Yuri isn't running."}`.
  4. `exit 0`.

  (`--max-time` follows the Task 0 result.)
- Tests:
  - Run the bridge with `spawnSync('sh', …)`. With no `YURI_AGY_JOB` → empty stdout, exit 0,
    < 200 ms (Review Focus 1). With the job set and an unreachable URL → the deny JSON
    (Review Focus 2). With a stub HTTP server returning `{"decision":"auto_approve"}` →
    exactly that on stdout.
  - Install, then remove, round-trips deep-equal on a fixture holding another named hook
    (`agent-notch`) and on a missing file (deleted again) (Review Focus 5).
  - A reinstall is idempotent.

### Task 3: The `/agy/approve` route and per-job "always"
**Files:** Modify `apps/daemon/src/connectors/endpoint.ts` (add the route, gated by the
existing bearer). Create `apps/daemon/src/agy/agy-approvals.ts` + test (the pure decision
plus the per-job always-set). Wire it in `server.ts` with the existing `approvals` broker and
the `permission_request` / `permission_resolved` broadcast pattern (as in `approveToolCall`).
```ts
export function decisionFor(reply: 'once' | 'always' | 'reject' | 'timeout' | 'unavailable'): { decision: 'auto_approve' } | { decision: 'deny'; reason: string }
export class AgyAlways { allow(job: string, cmd: string): void; has(job: string, cmd: string): boolean; endJob(job: string): void }
```
- **The route:**
  - parse the body (`toolCall.name` must be `run_command`; anything else → `{}`);
  - if `AgyAlways.has(job, CommandLine)` → `auto_approve` without asking;
  - otherwise `approvals.request(need, onOpen, 'Antigravity')` → `decisionFor`.
  - On `always`, call `AgyAlways.allow`. With no client window, the same `noWindowReply`
    applies → `reject`.
- job-manager calls `AgyAlways.endJob(jobId)` when an agy job ends.
- Tests:
  - `decisionFor` table with the exact reasons.
  - Two jobs: "always" in job A doesn't approve job B (Review Focus 3); `endJob` clears it.
  - Route-level with a fake broker: a non-`run_command` tool → `{}`; a bad bearer → 401.

### Task 4: Wire agy runs + a clear failure without the hook
**Files:** `apps/daemon/src/job-manager.ts`, `apps/daemon/src/job-progress.ts` (+ tests).
- **The agy spawn env:** add `YURI_AGY_JOB=<job id>`, `YURI_AGY_URL`, `YURI_AGY_TOKEN` (from
  `currentAgentMcp()?.endpoint`). With no endpoint (connectors failed), set none of them, so
  the bridge no-ops.
- **When an agy job ends with a denied shell command and no result** (or a result saying no
  output): fail it with
  - "Antigravity needed to run a shell command and wasn't allowed. Turn on 'Ask me before
    Antigravity runs commands' in Settings → Agents, or ask me to use Claude Code or opencode
    instead." when the hook is **not installed**;
  - "…you denied (or didn't answer) its shell command." when it is installed.

  The function is a pure `agyBlockedMessage(installed: boolean): string`, with a test.
- Test that the env contains the three vars only when the endpoint exists (factor
  `agyEnv(jobId, endpoint)` as pure).

### Task 5: Settings → Agents row + WS messages
**Files:** daemon `server.ts` (handleMessage: `agy_hook_get`, `agy_hook_install`,
`agy_hook_remove` → broadcast `agy_hook_status {status, plan}`; add it to the join snapshot)
and renderer: `useDaemonSocket.ts`, the agents settings UI (under the Antigravity agent),
and a small store.
- **The row:** "Ask me before Antigravity runs commands", showing the status, an
  **Install…** button with an inline confirm listing the `planInstall` summary, and
  **Remove**. Existing CSS tokens and classes only.
- Tests: a reducer/store test for the renderer; the daemon message parsing (pure).

### Task 6: Verification (supervised, with the user)
- [ ] `pnpm build && pnpm typecheck` plus all package tests.
- [ ] Settings → Agents → Install. `~/.gemini/config/hooks.json` gains only `yuri-approvals`,
  and a backup exists.
- [ ] "Use Antigravity to analyze the creamy-heaven project" → the job runs in
  `/Users/ankur/Projects/creamy-heaven`. When agy asks for a shell command, a card appears;
  Yes runs it and the job completes with an analysis.
- [ ] Repeat, and click No → agy is told "Denied from Yuri." and the job reports it plainly.
- [ ] Your own `agy` in iTerm runs a shell command → no Yuri card, and agy behaves as before.
- [ ] Remove → the file is deep-equal to the backup.
