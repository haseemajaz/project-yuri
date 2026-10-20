# Agents: agy replaces Gemini CLI; one shared OpenCode server — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:**
- Yuri runs background tasks on the user's Antigravity CLI (`agy`), in place of Gemini CLI.
- Yuri uses one shared, long-lived OpenCode server that the user can attach to from their
  terminal, instead of a private server per daemon run (which leaked).

**Architecture:**
- **agy** becomes the third CLI job agent next to Claude Code and OpenCode. It is declared once
  in `KNOWN_AGENTS`, with a `job-manager` runner and a stream-json progress formatter.
- **The shared OpenCode server.** A new `opencode-server.ts` module owns its lifecycle:
  detached spawn, a state and password file, an authenticated health check with a version
  match, reuse across daemon runs, and a one-off sweep of leaked servers. `opencode-brain`
  asks it for a client instead of calling `createOpencodeServer`.
- **Yuri's tools** are registered per directory at runtime (`POST /mcp`).
- **Permission events** are acted on only for sessions Yuri created.

**Tech Stack:** TypeScript, `@opencode-ai/sdk` (already a dependency), Node `child_process`,
vitest. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-20-yuri-notch-design.md` §12 (addendum). **Order:**
run this plan **before** the Notch Phase 2 plan, which is amended to match.

## Global Constraints

- **No commits or pushes.** Every task ends in a **Checkpoint** with passing output. Rebuild
  changed packages before their consumers typecheck (CLAUDE.md §1).
- **Verified agy 1.4.3 facts (2026-10-20):**
  - `agy -p "<prompt>" --output-format stream-json [--model <id>] [--effort <lvl>] [--conversation <id>]`.
  - The workspace is the process cwd; extra roots go through `--add-dir`.
  - Plain mode (no `--mode`, no `--dangerously-skip-permissions`) auto-allows reads and writes
    inside the workspace and **soft-denies** shell, MCP and URLs: the run continues and exits
    0, and stderr names the denied tool. This is the required mode for unattended runs.
  - Stream events are NDJSON with an `event` field:
    - `init` `{cwd, model?, permission_mode}`;
    - `step_update` `{conversation_id, step_index, state, step_type, tool_name?, text_delta?, usage?}`;
    - `result` `{conversation_id, status, response, error?, duration_seconds, num_turns, usage}`.
  - Exit codes: 1 is an error (including an unknown model), 2 is a usage error.
  - Unauthenticated `-p` exits with "authentication required".
  - There is no per-run MCP flag or env var. Config files: global `~/.gemini/config/mcp_config.json`,
    workspace `.agents/mcp_config.json`, schema `{mcpServers:{name:{serverUrl, headers}}}`.
- **Verified OpenCode 1.18.34 facts (2026-10-20):**
  - `opencode serve --hostname --port`. Auth is `OPENCODE_SERVER_PASSWORD` (user
    `OPENCODE_SERVER_USERNAME`, default `opencode`), HTTP Basic. Without a password it only
    warns.
  - `GET /global/health` → `{healthy:true, version}` (needs auth when a password is set).
  - `POST /global/dispose`, then SIGTERM, shuts it down cleanly.
  - One server serves many directories, chosen per request (`?directory=` /
    `x-opencode-directory`, else the server's cwd).
  - `POST /mcp {name, config}` adds or replaces an MCP for that directory instance, in memory
    only.
  - `opencode attach <url> --dir <d> -p <password>`.
  - Discovery: none (no state file), so Yuri keeps her own.
  - Never call `PATCH /global/config`; it rewrites the user's config.
- **Never kill a server the user started.** Kill only on an exact match of the recorded pid,
  the `YURI_OPENCODE_OWNER=yuri` env marker (`ps eww -o command= -p <pid>`), and the recorded
  port listening. The one-off leak sweep uses the stricter heuristic in Task 3.
- **Never log `ps eww` output.** It contains the server password.
- **Defaults:**
  - shared port `4196` (config `opencode.port` overrides it; 4096 is the user's own default
    and is avoided);
  - state `~/.yuri/opencode-server.json` (0600) and password
    `~/.yuri/opencode-server.password` (0600);
  - server log `~/.yuri/logs/opencode-server.log`;
  - the server is started with cwd `os.homedir()`.

## Review Focus

1. **The port is taken by something that isn't Yuri's server** (the user's own `opencode serve
   --port 4196`, or another app): Yuri must not attach to it or kill it. She falls back to a
   free port, records it, and says so in the activity log. → Task 2 (`ensureSharedServer` with
   a foreign listener).
2. **A daemon restart while a job is running on the shared server:** the server survives, the
   new daemon reuses it, and the job is still listed. → Task 2 (reuse on a matching version)
   and the Task 6 manual check.
3. **`opencode` upgraded while the server runs** (version mismatch): the old server is stopped,
   only after the marker is verified, and a new one starts. Jobs in flight are reported failed
   with a clear reason, not silently lost. → Task 2.
4. **The user's attached session hits a permission:** Yuri must not announce it, auto-approve
   it under a routine grant, or show it as "her thinking". → Task 4 (the session-ownership
   filter).
5. **agy not signed in, not installed, or given an unknown model:** the job fails at once with
   a plain message ("agy isn't signed in — run `agy` once to log in"), and is not left
   "running". → Task 5 (formatter and exit handling).

---

### Task 0: Spike — the unverified agy behaviours (throwaway, ledgered)

Work in scratch dirs only. Record each outcome as a `Spike:` line.

- [ ] **Step 1: Per-run MCP.** In a temp dir `T`, write `.agents/mcp_config.json` with an HTTP
  MCP pointing at a throwaway local server. Run `agy -p "list your tools" --output-format json`
  with cwd `T` and `--add-dir <a scratch repo>`. Answer three questions:
  - Is the MCP loaded?
  - Can agy edit files in the `--add-dir` root in plain mode?
  - Is MCP use soft-denied in plain mode anyway (which would make per-run MCP moot)?

  If it is soft-denied, or not loaded, the runner (Task 5) gives agy no Yuri tools. Record
  this as a limitation; Gemini CLI never saw them either (see `consumers.ts`).
- [ ] **Step 2: Untrusted workspace.** Run `agy -p "say hi"` in a fresh dir not in
  `trustedWorkspaces`. Does it run, stall, or error?
- [ ] **Step 3: Hook env** (for Notch Phase 2). Use a scratch `.agents/hooks.json` whose
  `SessionStart` hook writes the env var *names* (not values: `env | cut -d= -f1`) to a file.
  Run `AGENT_WATCH_SKIP=1 agy -p hi` there, then confirm whether `AGENT_WATCH_SKIP` and
  `ITERM_SESSION_ID` (run from iTerm2) are visible.
- [ ] **Step 4: Checkpoint.**

### Task 1: `KNOWN_AGENTS`: `antigravity` replaces `gemini`, with config migration

**Files:**
- Modify: `packages/shared-types/src/config.ts`
- Test: `packages/shared-types/src/config.test.ts` (create it if absent)
- Modify: `apps/daemon/src/agents/tool-agent.ts` (the `dispatch_subagent` description and
  parameter text are derived from `KNOWN_AGENTS` where they aren't already)
- Modify: `apps/daemon/src/projects/agent-brief.ts`, and every remaining reference to the
  `'gemini'` agent id. Find them with `grep -rn "'gemini'" apps/daemon/src apps/desktop-ui/src`,
  excluding the Gemini **API** (voice, text, embeddings).

**Interfaces:**
- `KNOWN_AGENTS` entry, replacing the `gemini` one:
  ```ts
  { id: 'antigravity', label: 'Antigravity CLI',
    description: 'Your Antigravity CLI (`agy -p`), with its own Google login and settings. Edits stay inside the project; it cannot run shell commands unattended. Uses your Antigravity quota, not Yuri\'s keys.',
    takesModel: true }   // passed as --model; ids from `agy models`; no default
  ```
- `export function migrateAgentsConfig(cfg: unknown): AgentsConfig`: when `gemini` is present
  and `antigravity` is absent, copy `enabled` to `antigravity` (the model is not copied,
  because Gemini CLI model ids don't apply). Drop the `gemini` key. Idempotent. `resolveAgents`
  and `enabledAgentIds` call it.
- [ ] **Step 1: Write the failing tests:**
  - `migrateAgentsConfig({gemini:{enabled:false, model:'x'}})` → `{antigravity:{enabled:false}}`;
  - applying it twice changes nothing;
  - `{gemini:{…}, antigravity:{enabled:true}}` keeps `antigravity` and drops `gemini`;
  - `enabledAgentIds(undefined)` → `['opencode','claude','antigravity']`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. Update the references; the daemon must not
  compile while anything still names `'gemini'` as an agent. **Step 4:**
  `pnpm --filter @yuri/shared-types build && pnpm --filter @yuri/shared-types test && pnpm --filter @yuri/daemon typecheck` → pass.
  **Step 5: Checkpoint.**

### Task 2: The shared OpenCode server manager

**Files:**
- Create: `apps/daemon/src/brain/opencode-server.ts` + `opencode-server.test.ts`

**Interfaces:**
```ts
export interface SharedServerState { pid: number; port: number; url: string; version: string; instanceId: string; startedAt: number }
export interface SharedServerDeps {
  home: string                                     // ~/.yuri lives under it
  opencodeVersion(): Promise<string | null>        // `opencode --version`
  spawnServer(port: number, env: Record<string, string>, logFile: string): number   // detached + unref; returns pid
  health(url: string, password: string): Promise<{ ok: boolean; version?: string; foreign?: boolean }>  // foreign: 401 or not OpenCode
  isOurs(pid: number, instanceId: string): boolean // env marker via `ps eww`, never logged
  isListening(pid: number, port: number): boolean
  stop(url: string, password: string, pid: number): Promise<void>   // POST /global/dispose → SIGTERM → SIGKILL after 3 s
  freePort(): Promise<number>
  now(): number
}
export const SHARED_PORT_DEFAULT = 4196
export function readState(home: string): SharedServerState | null
export async function ensureSharedServer(deps: SharedServerDeps, wantPort?: number): Promise<{ url: string; password: string; reused: boolean; note?: string }>
export function attachCommand(state: SharedServerState, home: string): string
// → `opencode attach http://127.0.0.1:<port> --dir "$PWD" -p "$(cat ~/.yuri/opencode-server.password)"`
```
- **`ensureSharedServer`:**
  1. Load or create the password (32 random bytes hex, file 0600).
  2. If a state exists and `health(url)` is ok with a matching version, **reuse** it.
  3. If the version mismatches and `isOurs(pid)` and `isListening(pid, port)`, call `stop`
     (Review Focus 3), then start a new one.
  4. Start: `port = wantPort ?? SHARED_PORT_DEFAULT`. If something already listens there and
     is foreign, use `freePort()` and set `note` (Review Focus 1).
  5. `spawnServer` with env `{...process.env, OPENCODE_SERVER_PASSWORD, YURI_OPENCODE_OWNER:'yuri',
     YURI_OPENCODE_INSTANCE: instanceId}`, cwd = home.
  6. Poll `health` (every 200 ms, 15 s cap), then write the state atomically (0600).
- [ ] **Step 1: Write the failing tests** (fake `deps`, temp home):
  - first run → spawns, then writes state and password with mode 0600;
  - second run with a healthy, matching version → `reused:true`, no spawn;
  - version mismatch + `isOurs` → `stop` called, then a respawn;
  - version mismatch but **not** ours → no `stop`; a free port is used and noted;
  - port taken by a foreign listener → free port + `note`;
  - health never ok → rejects with a message naming the log file;
  - `attachCommand` text is exact.
- [ ] **Steps 2–4:** FAIL → implement → `pnpm --filter @yuri/daemon test` PASS.
  **Step 5: Checkpoint.**

### Task 3: One-off sweep of leaked servers

**Files:** Create `apps/daemon/src/brain/opencode-leaks.ts` + test

**Interfaces:**
```ts
export interface ProcInfo { pid: number; ppid: number; argv: string; cwd: string | null; hasConfigContentEnv: boolean; hasYuriMarker: boolean }
export function isLeakedYuriServer(p: ProcInfo, roots: string[], keepPid: number | null): boolean
export async function sweepLeakedServers(list: () => Promise<ProcInfo[]>, kill: (pid: number) => Promise<void>, roots: string[], keepPid: number | null): Promise<number>
```
- **Match rule:** all of these must hold:
  - `argv` matches `/^\S*opencode serve --hostname=127\.0\.0\.1 --port=\d+$/`;
  - `ppid === 1`;
  - `hasConfigContentEnv || hasYuriMarker`;
  - `cwd` is under one of `roots` (the repo root, the app bundle's `Resources`, `os.tmpdir()`,
    `/private/tmp`);
  - `pid !== keepPid` (the current shared server is never swept).
- Run once per daemon start, after `ensureSharedServer` resolves. Log only the count:
  `activityLog.record({kind:'system', status:'ok', title:'opencode · stopped N leftover servers'})`
  when N > 0.
- [ ] **Step 1: Write the failing tests:**
  - the six real leak shapes from 2026-10-20 (argv, ppid 1, env flag, cwd in the repo or temp)
    → `true`;
  - `opencode serve --port 4096` started by the user (no `--hostname=`, ppid ≠ 1) → `false`;
  - the same SDK argv but cwd `~/work/site` → `false`;
  - `pid === keepPid` → `false`.
- [ ] **Steps 2–5.**

### Task 4: `opencode-brain` uses the shared server, adds tools per directory, and only handles its own sessions

**Files:**
- Modify: `apps/daemon/src/brain/opencode-brain.ts` (`ensureServer` ~L213-282, the event
  handling ~L341-363, `runJob`, `consultViaCli`)
- Modify: `apps/daemon/src/connectors/consumers.ts` (keep `opencodeMcpConfig` for the
  `POST /mcp` body: `{type:'remote', url, enabled:true, headers}`)
- Test: `apps/daemon/src/brain/opencode-brain.test.ts` (add to it or create it)

**Interfaces:**
- `ensureServer()` → `ensureSharedServer(realDeps, cfg.opencode?.port)`, then
  `createOpencodeClient({ baseUrl: url, headers: { Authorization: Basic opencode:<password> } })`.
  The `OPENCODE_SERVER_PASSWORD` mutation of `process.env` is removed (the password goes only
  to the spawned server's env).
- `private ensureYuriMcp(directory: string): Promise<void>`: once per directory per daemon run,
  `POST /mcp {name:'yuri', config: opencodeMcpConfig(endpoint)}` with `x-opencode-directory`.
  It is re-sent after a `GET /mcp` that shows `yuri` failed. It is called before creating a
  session or sending a prompt in that directory.
- `private ownSessions = new Set<string>()`: every session id Yuri creates (thinker and jobs)
  is added to it.
- `export function isOwnPermission(sessionId: string, own: ReadonlySet<string>): boolean`
  (pure).
- **The event handler:**
  - `permission.asked` / `permission.replied` for a session that is not in `ownSessions` is
    **not** passed to `onPermission` / `onPermissionResolved`, and not auto-approved (Review
    Focus 4).
  - An `onForeignPermission?: (req) => void` hook is exposed, left `null` for now; Notch
    Phase 2 wires it.
- **Shutdown:** the daemon no longer closes the server on exit (it is shared). It only
  disconnects the event stream.
- Also update the `opencode-brain.ts` comment and CLAUDE.md "The thinker (opencode)" bullets.
  1.18.34 only warns without a password; the shared server and `attach` are new. Show the
  maintainer the CLAUDE.md diff, since it is their document.
- [ ] **Step 1: Write the failing tests:**
  - `isOwnPermission` truth table;
  - with a fake event stream, a `permission.asked` for a foreign session id does not call
    `onPermission` but does call `onForeignPermission`, and one for an own session calls
    `onPermission`;
  - `ensureYuriMcp` posts once per directory and re-posts after a failed status.
- [ ] **Steps 2–3:** FAIL → implement. **Step 4:** daemon test + typecheck + build → pass.
  **Step 5: Checkpoint.**

### Task 5: The agy job runner

**Files:**
- Modify: `apps/daemon/src/job-manager.ts`: replace the `gemini` branch with `antigravity`;
  the `dispatch` agent union becomes `'opencode' | 'claude' | 'antigravity'`.
- Modify: `apps/daemon/src/job-progress.ts`: replace `GeminiEventFormatter` with
  `AgyEventFormatter`, and keep its tests' style.
- Modify: `apps/daemon/src/connectors/consumers.ts`: remove `geminiMcpEnv` and
  `gemini-settings.json`. Add `agyWorkspaceMcp(dir)` only if Task 0 Step 1 proved per-run MCP
  works.

**Interfaces:**
```ts
export class AgyEventFormatter {
  sessionId: string | null                 // conversation_id
  failure: string | null                   // a plain reason when the run failed
  push(evt: unknown): string[]             // readable progress lines
  flush(): string[]
}
export function agyArgs(prompt: string, opts: { model?: string; resume?: string; addDirs?: string[] }): string[]
// → ['-p', prompt, '--output-format', 'stream-json', ...(model ? ['--model', model] : []), ...(resume ? ['--conversation', resume] : []), ...addDirs.flatMap(d => ['--add-dir', d])]
export function agyFailureMessage(stderr: string, exitCode: number | null): string | null
```
- **The spawn:** `cmd = 'agy'`, cwd as today (or the Task 0 temp workspace + `--add-dir`, if
  that is what made MCP work). Never pass `--mode` or `--dangerously-skip-permissions`.
- **Formatter output:**
  - `step_update` with `step_type:'tool'` → `→ <tool_name>`;
  - `agent_response` `text_delta` is accumulated;
  - `result` → the final response;
  - `status !== 'SUCCESS'` → `failure`.
- **`agyFailureMessage`** (Review Focus 5):
  - `/authentication required/i` → "agy isn't signed in — run `agy` once in Terminal to log
    in.";
  - exit 1 with `/unknown model/i` → "agy doesn't know that model — pick one from `agy
    models` in Settings → Agents.";
  - `ENOENT` → "agy isn't installed (or not on PATH).";
  - else `null`.
- **Soft-denied tools.** stderr lines naming a soft-denied tool are appended to the job output
  as "agy wasn't allowed to: <tool>". This is not a failure.
- [ ] **Step 1: Write the failing tests:**
  - `agyArgs` exact arrays;
  - the formatter on a fixture NDJSON (`init`, two `step_update`s, `result SUCCESS`) → lines
    and `sessionId`; a `result` with `ERROR` → `failure` set;
  - `agyFailureMessage` table.
- [ ] **Steps 2–3:** FAIL → implement. **Step 4:** daemon test + typecheck + build → pass.
  **Step 5: Checkpoint.**

### Task 6: UI + verification

**Files:**
- Modify: the dashboard agents settings (wherever `KNOWN_AGENTS` is rendered; it should need
  no change beyond the label).
- Modify: `apps/desktop-ui/src/renderer/components/views/ToolsView.tsx` (or the thinker status
  area). Add an "Open in your terminal" row with `attachCommand` and a Copy button. The daemon
  sends it in `thinker_status` as `attach?: string`.
- Modify: `packages/agent-watch/src/types.ts` (`AgentKind`: `'gemini'` → `'antigravity'`),
  `apps/desktop-ui/src/renderer/notch/yuri-sessions.ts` (`AGENTS`), and `NotchPanel.tsx`
  (letter `A`, name "Antigravity").
- [ ] **Step 1:** Update the affected tests first: yuri-sessions maps an `antigravity` job; the
  notch agent letter. They fail, then pass after the change.
- [ ] **Step 2:** `pnpm build && pnpm typecheck` plus all package tests → pass.
- [ ] **Step 3: Supervised run with the user:**
  1. Start Yuri. Exactly one `opencode serve --hostname=127.0.0.1 --port=4196` runs, owned by
     the marker, and the old leaked servers are gone (`ps` shows none with ppid 1 from earlier
     runs).
  2. Copy the attach command from the app and run it in iTerm in a project. The TUI opens;
     start a Yuri opencode job in that project by voice, and it appears in the TUI's sessions.
  3. Trigger a permission in your attached TUI session. Yuri does not speak about it or
     auto-approve it, and it appears only in the TUI.
  4. Restart the daemon (`pnpm dev` restart). The same server pid is reused, and a running job
     survives.
  5. Ask Yuri to "use Antigravity to …" in a project. The job runs with agy and shows progress
     and its result. Shell steps are reported as not allowed, not hung.
  6. Sign out of agy (or rename `agy` temporarily) and dispatch again. The job fails at once
     with the plain message.
- [ ] **Step 4: Checkpoint.**
