# Yuri Notch — Phase 2 (watching the user's own agents + approvals) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The notch watches the Claude Code, OpenCode and Gemini CLI sessions the user starts
in their own terminal: their state, model and activity. It answers their approvals from the
notch (click, keyboard, or voice from the owner):
- **Claude Code and OpenCode** approvals can be answered from the notch.
- **Gemini CLI** sessions are watch-and-alert only (see Global Constraints).

**Architecture:** `@yuri/agent-watch` gains a Node-only `./node` entry, which is the engine:
- a Unix-socket HTTP hook server;
- a POSIX `sh` hook bridge;
- one adapter per agent (install/remove, event parsing, decision encoding, transcript reading);
- a session registry;
- a `WatchEngine` that ties these together.

The daemon hosts the engine and puts the user's approvals (`aw-` ids) on the existing
`permission_*` channel. It publishes the sessions as `agent_sessions_state`. Every
Yuri-spawned agent is tagged `AGENT_WATCH_SKIP=1`, so the hooks ignore it. The notch renders
user sessions next to Yuri's.

**Tech Stack:** TypeScript (strict), Node 22 `node:http` + `node:net` (no new dependencies),
`better-sqlite3` (already in the daemon; OpenCode's DB is read-only), POSIX `sh` + `/usr/bin/curl`,
a Bun-run OpenCode plugin (plain JS), React 19, vitest 3.2.6.

**Spec:** `docs/superpowers/specs/2026-10-20-yuri-notch-design.md` (§5.1–5.2, §5.5, §7 phase 2).
Phase 1 plan + ledger: `docs/superpowers/plans/2026-10-20-yuri-notch-phase-1.md`,
`.superpowers/sdd/2026-10-20-yuri-notch-phase-1/progress.md` (its `Ruling:` lines still bind).

## Amendments (2026-10-20): agy replaces Gemini CLI; one shared OpenCode server

These **supersede** the tasks below wherever they conflict. Spec §12 is the authority.
Run `docs/superpowers/plans/2026-10-20-yuri-agents-agy-shared-opencode.md` **first**.

- **A1. agy replaces Gemini CLI.** Every `gemini` in this plan becomes `antigravity`:
  `WatchedAgent = 'claude' | 'opencode' | 'antigravity'`, `who: 'Antigravity'`, and so on.
  - In `packages/agent-watch/src/settings.ts`, `NotchSettings.watch` becomes
    `{claude, opencode, antigravity}`.
  - `parseNotchSettings` reads a legacy `watch.gemini` boolean as `watch.antigravity` when
    `antigravity` is absent. Test: `{watch:{gemini:true}}` → `watch.antigravity === true`, with
    no `gemini` key in the output.
- **A2. Task 5 is replaced by the agy adapter (`adapters/antigravity.ts`), state only.**
  - **Hooks.** agy 1.4.3 hooks have no permission, question or session-end event, and
    `PreToolUse` fires for every tool.
    - **Installed in** `~/.gemini/config/hooks.json`. Hooks are keyed by **name**, so add one
      top-level key `"agent-notch": {"enabled": true, "SessionStart": [...], "PreInvocation":
      [...], "Stop": [...]}`. Each event gets a flat list of
      `{type:'command', command:'<bridge> antigravity 5', timeout:5}`; the timeout is in
      **seconds**.
    - Install, remove and status own only that key, with a backup and an install record
      (create the file if absent; delete it on remove only if we created it and it is now `{}`).
  - **Parsing:** `SessionStart` → `idle`. `PreInvocation` → `working`. `Stop` → `idle`, or
    `waiting` when `fullyIdle === false`. The session id is `conversationId`, the cwd is
    `workspacePaths[0]`, and the model is `modelName`, stored with `setInfo`. It never produces
    `approval`/`question` events, and `encode` always returns `null`.
  - **`readSessionInfo`:** the injected `openDb` on
    `~/.gemini/antigravity-cli/conversation_summaries.db`
    (`SELECT last_modified_time FROM conversation_summaries WHERE conversation_id = ?`).
  - **Ended sessions** drop by `SILENT_DROP_MS`, because agy has no end event.
  - **Tests:**
    - install/remove round-trip on a hooks.json that already has another named hook, and on a
      missing file;
    - each event mapped correctly;
    - `encode` returns `null`;
    - Spike results from the agents plan Task 0 Step 3 decide whether `AGENT_WATCH_SKIP`
      reaches agy hooks. If it does not, the adapter drops events whose `conversationId`
      belongs to a running Yuri agy job (the daemon passes the job conversation ids).
  - **The notch** shows agy rows with state but **no approval cards**. Remove "Gemini
    ToolPermission" from Tasks 8, 10, 11 and 12. `approvalChoices`'s `!canAnswer` shape stays
    for future use.
- **A3. OpenCode on the shared server.**
  - Yuri's shared server inherits `AGENT_WATCH_SKIP=1` from the daemon, so the Task 6 plugin is
    silent inside it. The plugin still covers OpenCode instances the user runs on their own
    (not attached).
  - **Sessions the user attaches to the shared server** are surfaced by the daemon itself:
    - `DaemonAgentWatch` subscribes to `opencodeBrain.onForeignPermission` (added by the agents
      plan Task 4), along with foreign `session.status` / `permission.replied` events, which
      the brain also exposes as `onForeignEvent`.
    - It feeds them into a new engine entry point:
      `WatchEngine.external(agent: 'opencode', e: AgentEvent, answer: (d: Decision) => Promise<boolean>): void`.
      This creates the `aw-` request and calls `answer` when the user replies. Here `answer`
      calls `opencodeBrain.replyPermission(nativeId, reply)`.
  - Task 8 test: an external OpenCode approval → a `request` event; `answer(id,{reply:'once'})`
    → the injected `answer` called with `{reply:'once'}`, and `resolved` `once`.
- **A4. Task 9 Step 3:** wire `opencodeBrain.onForeignPermission` and `onForeignEvent` into
  `DaemonAgentWatch`.
- **A5. Task 12 Step 2, check 5** becomes: "agy: Install. Run `agy` in iTerm2. The notch row
  shows working while it thinks and idle when done, with no approval card." Add: "OpenCode
  attached to Yuri's shared server (`opencode attach …`): a permission there appears in the
  notch, and answering it in the notch clears the TUI prompt."

## Global Constraints

- **No `git commit` / `git push` / PRs.** The maintainer commits. Every task ends in a
  **Checkpoint** with passing output shown (CLAUDE.md §1.1–1.2).
- **Builds:** rebuild `@yuri/agent-watch` before the daemon or desktop-ui typecheck. The
  daemon's esbuild bundle must include the package; it is not external.
- **No new third-party dependencies.** Pin exactly if one becomes unavoidable.
- **No new Gemini `generateContent` calls.** The voice tool runs inside the Live session.
- **Learn, don't copy.** Notch Crew was studied for architecture only. No Notch Crew script,
  plugin or code is copied (spec §1). Write every bridge, plugin and adapter from the CLIs'
  own docs.
- **Verified CLI facts (2026-10-20).** Installed: Claude Code 2.1.287, Gemini CLI 0.64.0,
  OpenCode 1.18.34.
  - **Claude Code.** Hooks live in `~/.claude/settings.json` `hooks.<Event>` as arrays of
    matcher groups, and all matching groups run in parallel.
    - `PermissionRequest` answers a permission dialog with
      `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"|"deny", ...}}}`.
      `updatedPermissions` (echoing `permission_suggestions`) means "always". `deny` takes a
      `message`. Exit 0 with no output falls through to the terminal prompt.
    - Default command-hook timeout is 600 s.
    - Questions use `PreToolUse` with matcher `AskUserQuestion`. Answer with
      `permissionDecision:"allow"` plus `updatedInput:{...tool_input, answers:{"<question>":"<label>"}}`.
    - Hooks inherit the parent env (so `AGENT_WATCH_SKIP` and `ITERM_SESSION_ID` are visible).
      Hooks have no controlling tty.
    - Transcripts: `~/.claude/projects/<cwd with non-alphanumerics → '->/<session_id>.jsonl`.
      Assistant records carry `message.model` and `message.usage`.
  - **Gemini CLI 0.64.0 — a hook CANNOT approve a tool.**
    - `BeforeTool` can only deny, ask or rewrite, and it runs for every tool before the policy
      check.
    - `Notification` with `notification_type:"ToolPermission"` is awaited before the terminal
      dialog renders, and its output is ignored.
    - Hooks live in `~/.gemini/settings.json` `hooks`. Timeouts are in **milliseconds**.
    - Events: `BeforeAgent` (working), `AfterAgent` (turn done), `SessionStart`, `SessionEnd`,
      `Notification`.
    - Env: the full parent env, plus `GEMINI_SESSION_ID` and `GEMINI_CWD`.
  - **OpenCode 1.18.34.**
    - Plugins are files in `~/.config/opencode/plugins/`; the user already has
      `status-bar.ts` and `superpowers.js`.
    - The `permission.ask` hook is declared but **never called**. Listen for the
      `permission.asked` event (`{id, sessionID, permission, patterns, metadata, always, tool?}`)
      and answer through the API: SDK v2 `client.permission.reply({requestID, reply})`, or
      `POST /session/:sessionID/permissions/:permissionID {response}`.
    - The TUI prompt shows at the same time, and the first reply wins (a later reply gets
      `PermissionNotFoundError`). A `reject` also rejects the session's other pending requests.
    - Questions: the `question.asked` event, answered with `client.question.reply({requestID, answers})`.
    - DB: `~/.local/share/opencode/opencode.db`, table `session(id, directory, title, model,
      tokens_*, time_updated)`.
- **Gemini is watch-and-alert only (forced by the CLI, not chosen).** A Gemini permission
  becomes an `asks` card with a single "Answer in iTerm ↗" choice, and nothing is held.
  Answering it from the notch needs Phase 3's iTerm typing.
- **The user's existing hooks must survive untouched.** `~/.claude/settings.json` already has
  an iTerm2 `cc-status` hook on 10 events (including `PermissionRequest`) and an inline
  `statusLine`. Install appends tagged groups and never rewrites, reorders or removes anything
  it did not add. This phase does not install a status line.
- **Paths (neutral, stable, no "yuri"; spec §5.1):**
  - `AGENT_NOTCH_DIR = ~/Library/Application Support/AgentNotch` (0700)
  - socket `AGENT_NOTCH_DIR/hook.sock` (0600)
  - bridge `AGENT_NOTCH_DIR/bin/agent-notch-hook` (0755)
  - backups `AGENT_NOTCH_DIR/backups/<agent>-<ISO time>.json`
  - install records `AGENT_NOTCH_DIR/installed/<agent>.json`
  - OpenCode plugin `~/.config/opencode/plugins/agent-notch.js`
  - the tag that marks an installed hook entry is the bridge's absolute path in its `command`
- **Ids and channel:**
  - Watched requests have ids `aw-<uuid>`.
  - Approvals use `permission_request` / `permission_resolved` with
    `who: 'Claude Code' | 'OpenCode' | 'Gemini CLI'` and `sessionId` = the agent's session id.
  - `handlePermissionReply` routes `aw-` → engine, `yuri-` → brokers, anything else → opencode.
  - Questions use `agent_question` / `agent_question_reply` and never `permission_*`.
- **Holding:**
  - A Claude approval or question is held for `settings.holdSeconds` (default 30, range 10–300).
    On timeout the hook returns empty and the terminal asks.
  - "Answer in terminal ↗" releases it immediately.
  - The bridge's own cap is 310 s, and the hook `timeout` is 320 s.
  - OpenCode is not held (its TUI shows at the same time). Its request lives until either
    side answers.
- **Voice approval rules (spec §5.2, user decisions):**
  - It applies only to `aw-` requests, and only the newest pending one.
  - The speaker must be the **owner** (`persons.is_owner`). It is refused when no owner is set,
    speaker ID is unavailable, the gate is continuous, there is no current person, the current
    person is new, or the current person isn't the owner.
  - **Never `always` by voice.**
- **Settings ownership.**
  - `~/.yuri/notch.json` stays owned by Electron main (writes).
  - The daemon only reads it, and re-reads it on change (`fs.watchFile`, 1 s), because main
    replaces the file atomically.
- **Failure model.**
  - A failed engine start or install never throws out of the daemon. It is recorded as
    `activityLog.record({kind:'error', status:'failed', title:'agent watch · unavailable', detail})`.
  - If the daemon is down, every bridge prints nothing and exits 0 within ~10 ms
    (no socket → exit).

## Review Focus

1. **The user's real `~/.claude/settings.json`** (iTerm `cc-status` on 10 events, an inline
   `statusLine`, unrelated keys): install then remove must give back a file deep-equal to the
   original. A second install must change nothing. → Task 3/4 fixture test built from that
   exact shape.
2. **The daemon down, crashed, or its socket file stale** (left after a crash): the bridge must
   exit 0 with no output immediately. A stale socket must be unlinked and rebound on the next
   start, not fail with `EADDRINUSE`. → Task 2 (stale socket) and Task 3 (bridge with no
   socket, timed).
3. **Answered in the terminal while held in the notch** (Claude: the hook times out or the
   session moves on; OpenCode: `permission.replied` arrives): the card disappears, the request
   is resolved `expired`, and a late notch click is a no-op rather than an error. → Task 8.
4. **A Yuri-spawned job** (env `AGENT_WATCH_SKIP=1`) must produce no `aw-` request, no user
   session, and no hold. → Task 3 (bridge skips) and Task 6 (plugin skips), plus Task 9
   (daemon sets the marker before anything spawns).
5. **Voice "approve" from someone who is not the owner**, or with speaker ID still loading, or
   in continuous mode, or saying "always": refused with a spoken reason, and the card stays. →
   Task 10 (`voiceApprovalCheck` table test).

---

### Task 0: Spike — settle the unverified CLI behaviours (throwaway, ledgered)

**Files:** scratch only (`$SCRATCH/spike/…`); nothing in the repo. Each outcome goes in the
ledger as a `Spike:` line, and later tasks branch on it.

- [ ] **Step 1: Claude dialog vs held hook.** Use an isolated `--settings` file whose
  `PermissionRequest` hook runs `sleep 20`. Run `claude` in iTerm2 and ask for a command that
  needs approval. Record whether the "Do you want to proceed?" dialog appears **while** the
  hook sleeps.
  - **No dialog** (blocking): keep hold-then-release as written.
  - **Dialog appears:** the terminal answer wins anyway. Keep the design, and also release a
    held request when Claude kills the hook (Task 2 already ends a held request on client
    disconnect).
- [ ] **Step 2: Hook env.** Use a throwaway hook `env > $SCRATCH/spike/env-<agent>.txt` for
  Claude and Gemini, both run inside iTerm2. Confirm that `ITERM_SESSION_ID` and an exported
  `AGENT_WATCH_SKIP` are present.
- [ ] **Step 3: OpenCode plugin.** Use a throwaway plugin under a temp `XDG_CONFIG_HOME`.
  Confirm three things:
  - `fetch('http://localhost/x', { unix: path })` works under OpenCode's Bun;
  - `permission.asked` fires;
  - which of `client.permission?.reply` and `client.postSessionIdPermissionsPermissionId`
    exists, and which one answers. Do the same for questions.
- [ ] **Step 4: Bundling.** After Task 1, confirm `out/main/index.js` contains no
  `require("@yuri/agent-watch` (the `/node` subpath is bundled too).
- [ ] **Step 5: Checkpoint.** Report the outcomes as `Spike:` ledger lines.

### Task 1: `./node` entry; shared pure helpers move into the package

**Files:**
- Modify: `packages/agent-watch/package.json`. Exports become
  `{ ".": "./dist/index.js", "./node": "./dist/node/index.js" }`.
- Create: `packages/agent-watch/src/node/index.ts`, `src/node/paths.ts`, `src/node/settings-file.ts`
- Move: `apps/desktop-ui/src/main/notch-settings.ts` + its test → `src/node/settings-file.ts`
  + test. Delete the desktop-ui copies. `main/index.ts` imports `loadNotchSettings` /
  `saveNotchSettings` from `@yuri/agent-watch/node`.
- Move: `apps/desktop-ui/src/main/notch-geometry.ts` and `notch-shortcut.ts` (both pure)
  + their tests → `packages/agent-watch/src/{geometry,shortcut}.ts`, exported from `.`.
  `notch-window.ts` imports them from `@yuri/agent-watch`. (This is the shared-package move,
  so a future `apps/notch` reuses them.)
- Modify: `apps/daemon/package.json`. Add dependency `"@yuri/agent-watch": "workspace:*"`.

**Interfaces:**
- Produces (`node/paths.ts`): `agentNotchDir(home = os.homedir()): string`,
  `hookSocketPath(home?)`, `bridgePath(home?)`, `backupsDir(home?)`, `installedDir(home?)`,
  `opencodePluginPath(home?)`, `NOTCH_SETTINGS_PATH`.
- Produces: `loadNotchSettings(path?)` / `saveNotchSettings(s, path?)` (unchanged behaviour),
  plus `watchNotchSettings(onChange: (s: NotchSettings) => void, path?): () => void`
  (`fs.watchFile`, 1000 ms, re-parse, call only when the parsed value changed).

- [ ] **Step 1:** Move the tests first, retargeting their imports. Add `watchNotchSettings`
  tests: a rewrite → one callback with the parsed value; an identical rewrite → none; stop →
  no more calls. Add a paths test: `hookSocketPath('/h')` is
  `/h/Library/Application Support/AgentNotch/hook.sock`, and the socket path stays under 104
  bytes with a 32-character home folder name.
- [ ] **Step 2:** `pnpm --filter @yuri/agent-watch test` → FAIL (modules missing).
- [ ] **Step 3:** Implement and move. `src/index.ts` still imports nothing from `node:*`.
- [ ] **Step 4:** `pnpm --filter @yuri/agent-watch test && pnpm --filter @yuri/agent-watch build && pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui build` → pass. Then do Task 0 Step 4.
- [ ] **Step 5: Checkpoint.**

### Task 2: Hook server (Unix-socket HTTP, holds, first answer wins)

**Files:** Create `packages/agent-watch/src/node/hook-server.ts` + `hook-server.test.ts`

**Interfaces:**
```ts
export interface HookCall { agent: 'claude' | 'gemini' | 'opencode'; wait: number; term?: string; body: unknown }
/** Return a JSON value to print, or null for "print nothing" (the agent asks in its terminal). */
export type HookHandler = (call: HookCall, signal: AbortSignal) => Promise<unknown | null>
export interface HookServer { readonly path: string; close(): Promise<void> }
export class AgentNotchBusy extends Error {}
export async function startHookServer(path: string, handler: HookHandler): Promise<HookServer>
export const MAX_BODY_BYTES = 1_000_000
```
- **Behaviour:**
  - `POST /hook` only; anything else gets 404. An unknown `X-Agent` gets `200` with an empty
    body.
  - Bodies over the cap get 413. Bad JSON gets `200` with an empty body, because a broken
    payload must never block an agent.
  - `X-Wait` is clamped to 1–310 s. The handler is raced against `wait` seconds, and on
    timeout the reply is `200 ''`.
  - `signal` aborts when the client disconnects.
  - Startup:
    - mkdir the parent `0700`;
    - if `path` exists and nothing accepts a connection on it, `unlink` it (stale);
    - if something live answers, throw `AgentNotchBusy`;
    - listen, then `chmod 0600`.

- [ ] **Step 1: Write the failing tests.** Use a real socket in an `os.tmpdir()` dir, and a
  client built from `http.request({ socketPath })`:
  - a handler returning `{a:1}` → 200 with body `{"a":1}`;
  - a handler returning `null` → 200 with an empty body;
  - `X-Wait: 1` with a never-resolving handler → empty in < 1.5 s;
  - client aborts mid-hold → the handler sees `signal.aborted`;
  - an oversized body → 413, and `GET /hook` → 404;
  - **Review Focus 2:** a stale socket (`net` server closed without unlinking) and a plain
    file at `path` both start successfully;
  - a second start on a live path → rejects `AgentNotchBusy`;
  - the socket mode is `0o600`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS. **Step 5: Checkpoint.**

### Task 3: The bridge script and the JSON-hooks installer core

**Files:** Create `src/node/bridge.ts`, `src/node/json-hooks.ts`, and tests for each.

**Interfaces:**
- `bridgeScript(socketPath: string): string`: the full POSIX `sh` text. In order:
  1. exit 0 if `AGENT_WATCH_SKIP` is non-empty;
  2. exit 0 unless the socket path is a socket (`[ -S ]`);
  3. run `/usr/bin/curl -sf --max-time "$2" --unix-socket '<sock>' -H 'Expect:'
     -H "X-Agent: $1" -H "X-Wait: $2" -H "X-Term: ${ITERM_SESSION_ID:-}" --data-binary @- http://localhost/hook`,
     with stderr discarded;
  4. `exit 0` whatever curl returned.

  The socket path is single-quoted, because it contains a space.
- `installBridge(home?): string` writes the script `0755` and returns its path.
- The JSON-hooks core, shared by Claude and Gemini:
  ```ts
  export interface HookEntry { event: string; matcher?: string; command: string; timeout: number; name?: string }
  export interface InstallPlan { file: string; add: HookEntry[]; alreadyInstalled: boolean; summary: string[] }
  /** What install created, so remove can undo exactly that and nothing else. */
  export interface InstallRecord { createdHooksKey: boolean; createdEvents: string[] }
  export function planJsonHooks(current: unknown, entries: HookEntry[], tag: string, file: string): InstallPlan
  export function applyJsonHooks(current: unknown, entries: HookEntry[], tag: string): { next: Record<string, unknown>; record: InstallRecord }
  export function removeJsonHooks(current: unknown, tag: string, record: InstallRecord | null): Record<string, unknown>
  export function writeWithBackup(file: string, next: Record<string, unknown>, backupsDir: string, agent: string): void
  ```
  - **`apply`:**
    1. Drop any group whose hooks are all ours (`command` includes `tag`), so a reinstall
       rewrites in place.
    2. Append one group per entry: `{matcher?, hooks:[{type:'command', command, timeout, name?}]}`.
    3. Never touch other groups or other keys.

    The returned `record` lists the event arrays and the `hooks` key that did not exist before
    this install. The caller persists it to `installedDir/<agent>.json`, merging with any
    earlier record.
  - **`remove`:** delete only our groups, then delete the `hooks.<Event>` arrays named in
    `record.createdEvents` that are now empty, then `hooks` itself if
    `record.createdHooksKey` and it is now empty. A `null` record (lost) removes only our
    groups and leaves empty containers.
  - **`writeWithBackup`:** copy the current file to `backupsDir/<agent>-<ISO>.json` (0600),
    then write atomically (temp + rename), keeping the original file mode.

- [ ] **Step 1: Write the failing tests.**
  - **Review Focus 1 fixture:** a literal copy of the user's shape. `hooks` has 10 events, each
    `[{hooks:[{type:'command', command:'/Users/x/.config/iterm2/cc-status'}]}]`; there is a
    `statusLine` object and two unrelated keys.
    - apply then remove with the returned record → `toEqual(original)`.
    - Applying twice equals applying once.
    - After apply, the `cc-status` group is still first in `PermissionRequest`.
  - A file with no `hooks` key: apply then remove → `toEqual(original)`.
  - `planJsonHooks` reports `alreadyInstalled` after an apply, and its `summary` names each
    event and command.
  - **Bridge** (`installBridge` into a temp dir, run with
    `spawnSync('sh', [bridge, 'claude', '5'], {input:'{}', env})`):
    - **Review Focus 2:** with no socket → exit 0, empty stdout, < 200 ms;
    - **Review Focus 4:** `AGENT_WATCH_SKIP=1` with a live Task 2 server → exit 0, empty
      stdout, and the handler is never called;
    - a live server returning `{"ok":true}` → stdout is exactly `{"ok":true}`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5: Checkpoint.**

### Task 4: Claude Code adapter

**Files:** Create `src/node/adapters/types.ts`, `src/node/adapters/claude.ts` + test

**Interfaces** (`adapters/types.ts`, the interface all three adapters implement):
```ts
export type WatchedAgent = 'claude' | 'gemini' | 'opencode'
export interface AgentQuestion { question: string; header?: string; options: string[]; multiSelect: boolean }
export type AgentEvent =
  | { kind: 'session'; sessionId: string; cwd?: string; state: 'working' | 'idle' | 'waiting' | 'ended'; at: number; term?: string; model?: string }
  | { kind: 'approval'; sessionId: string; cwd?: string; at: number; term?: string; title: string; detail?: string; canAnswer: boolean; canAlways: boolean; nativeId?: string; raw: unknown }
  | { kind: 'question'; sessionId: string; cwd?: string; at: number; term?: string; questions: AgentQuestion[]; nativeId?: string; raw: unknown }
  | { kind: 'resolved'; nativeId: string }
export type Decision = { reply: 'once' | 'always' | 'reject' } | { answers: Record<string, string> } | { release: true }
export interface AgentAdapter {
  agent: WatchedAgent
  detect(): Promise<{ installed: boolean; version?: string }>
  plan(home?: string): InstallPlan
  install(home?: string): void
  remove(home?: string): void
  status(home?: string): 'installed' | 'not_installed' | 'outdated'
  /** Hook payload → events. A payload naming no session gives []. */
  parse(call: HookCall): AgentEvent[]
  /** What the bridge prints for a decision on a held call (null = nothing). */
  encode(event: AgentEvent, decision: Decision): unknown | null
  /** Model / last activity from the agent's own files. Never throws; null when unknown. */
  readSessionInfo(sessionId: string, cwd?: string, home?: string): { model?: string; updatedAt?: number } | null
}
```
- **Claude specifics:**
  - **Hooks installed** (bridge called as `'<bridge>' claude <wait>`):

    | Event | Matcher | Wait | `timeout` |
    |---|---|---|---|
    | `PermissionRequest` | — | 310 | 320 |
    | `PreToolUse` | `AskUserQuestion` | 310 | 320 |
    | `UserPromptSubmit` | — | 5 | 10 |
    | `Stop` | — | 5 | 10 |
    | `Notification` | — | 5 | 10 |
    | `SessionStart` | — | 5 | 10 |
    | `SessionEnd` | — | 5 | 10 |

    `detect()` runs `claude --version` (5 s cap).
  - **Parsing:**
    - `PermissionRequest` → `approval`. `title` = `tool_name`. `detail` = `tool_input.command
      ?? tool_input.file_path ?? JSON.stringify(tool_input).slice(0, 300)`. `canAnswer: true`.
      `canAlways: permission_suggestions?.length > 0`.
    - `PreToolUse` + `AskUserQuestion` → `question`, from `tool_input.questions`
      (`{question, header, options:[{label}], multiSelect}` → labels).
    - `UserPromptSubmit` → `working`. `Stop` → `idle`.
    - `Notification` with `idle_prompt` → `waiting`.
    - `SessionStart` → `idle` (with `model` when present). `SessionEnd` → `ended`.
    - `term` comes from `X-Term`.
  - **Encoding:**
    - `once` → `{hookSpecificOutput:{hookEventName:'PermissionRequest', decision:{behavior:'allow'}}}`.
    - `always` → the same, plus `updatedPermissions: raw.permission_suggestions`.
    - `reject` → `decision:{behavior:'deny', message:'Denied from the notch.'}`.
    - `answers` → `{hookSpecificOutput:{hookEventName:'PreToolUse', permissionDecision:'allow',
      updatedInput:{...raw.tool_input, answers}}}`.
    - `release` → `null`.
  - **`readSessionInfo`:** the tail (last 64 KB) of
    `~/.claude/projects/<slug(cwd)>/<id>.jsonl`, where `slug` = cwd with
    `/[^a-zA-Z0-9]/g → '-'`. The newest `type:'assistant'` line gives `message.model` and its
    `timestamp` gives `updatedAt`.

- [ ] **Step 1: Write the failing tests** (payload fixtures written from the documented stdin
  fields):
  - parse a PermissionRequest (Bash `pnpm test`, with one suggestion) → one `approval` with
    `canAlways: true`;
  - encode `once` / `always` / `reject` → the exact JSON above;
  - parse AskUserQuestion (1 question, 3 options), then encode
    `answers {"Which DB?":"Postgres"}` → `updatedInput` keeps `questions` and adds `answers`;
  - `release` → `null`;
  - install/remove in a temp `HOME` with the Review Focus 1 fixture → deep-equal round-trip;
    `status` goes `installed` → `not_installed`;
  - `readSessionInfo` on a 3-line fixture → the model; a missing file → `null`;
  - a payload with no `session_id` → `[]`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5: Checkpoint.**

### Task 5: Gemini CLI adapter (watch and alert only)

**Files:** Create `src/node/adapters/gemini.ts` + test

- **Hooks installed** (`timeout` 5000 ms for all; bridge wait `5`): `BeforeAgent`,
  `AfterAgent`, `SessionStart`, `SessionEnd`, and `Notification` (matcher `ToolPermission`).
  **No `BeforeTool` hook**, because it would stall every tool call and still could not
  approve.
- **Parsing:**
  - `BeforeAgent` → `working`. `AfterAgent` → `idle`.
  - `SessionStart` → `idle`. `SessionEnd` → `ended`.
  - `Notification` with `notification_type:'ToolPermission'` → `approval`, with
    `canAnswer:false`, `canAlways:false`, and the title and detail from its details.
  - The session id comes from `session_id`.
- **Encoding:** always `null`.
- **`readSessionInfo`:**
  1. Map cwd to a project name through `~/.gemini/projects.json`.
  2. Take the newest `~/.gemini/tmp/<name>/chats/session-*.jsonl` whose header `sessionId`
     matches.
  3. The last `type:'gemini'` record gives `model`.

  Unknown → `null`.
- [ ] **Step 1: Write the failing tests.**
  - ToolPermission → `approval` with `canAnswer:false`.
  - `encode` → `null`.
  - Install/remove on a fixture shaped like the user's file (`selectedAuthType`, `security`,
    `ide`, no `hooks`) → deep-equal round-trip, with no `hooks` key left behind.
  - `readSessionInfo` on a fixture tree → model; missing → `null`.
- [ ] **Steps 2–5** as in Task 4.

### Task 6: OpenCode adapter (plugin file)

**Files:** Create `src/node/adapters/opencode.ts`, `src/node/adapters/opencode-plugin.ts`
(exports `OPENCODE_PLUGIN_SOURCE: string`, the plugin's JS text), plus tests.

- **The plugin** (our own code, from the OpenCode docs and the Task 0 Step 3 findings).
  Its first line is the marker `// agent-notch plugin v1`.
  - It does nothing when `process.env.AGENT_WATCH_SKIP` is set.
  - On `permission.asked`: POST `{type, properties, directory}` to the socket over Bun
    `fetch(..., {unix})` with `X-Agent: opencode`, `X-Wait: 600`, `X-Term`. If the reply is
    `{reply}`, call the reply API that Task 0 found.
  - On `question.asked`: the same flow, with `{answers}` → the question reply API.
  - On `permission.replied` / `question.replied` / `question.rejected` / `session.status` /
    `session.idle`: a fire-and-forget POST with `X-Wait: 1`.
  - Every POST is wrapped so that an error or an absent socket is silent. It never throws into
    OpenCode.
- **Install** writes the file `0644`, backing up an existing file that isn't ours. **Remove**
  deletes it only if its first line is the marker. **Status:** missing → `not_installed`;
  marker present but different text → `outdated`.
- **Parsing:**
  - `permission.asked` → `approval`, with `canAnswer:true`, `canAlways: always.length > 0`,
    `nativeId: id`, title `permission`, detail `patterns.join(' ')`.
  - `question.asked` → `question`.
  - `permission.replied` / `question.*` → `resolved {nativeId}`.
  - `session.status` busy → `working`; idle → `idle`.
- **Encoding:** `{reply}` / `{answers}` / `null`, which is what the plugin reads.
- **`readSessionInfo`:** takes an injected
  `openDb(path) => { prepare(sql) => { get(...a) } }` (the daemon supplies `better-sqlite3`,
  opened `{readonly:true, fileMustExist:true}`) and runs
  `SELECT model, time_updated FROM session WHERE id = ?` on
  `~/.local/share/opencode/opencode.db`. Never throws.
- [ ] **Step 1: Write the failing tests.**
  - Parse each event type.
  - Encode.
  - Install/remove in a temp `HOME`; refuse to delete a file without the marker.
  - `outdated` detection.
  - `readSessionInfo` with a fake db.
  - **Review Focus 4:** `OPENCODE_PLUGIN_SOURCE` contains the `AGENT_WATCH_SKIP` guard before
    any `fetch`. Assert on the text order, plus a `new Function` smoke check that the source
    parses.
- [ ] **Steps 2–5.**

### Task 7: Session registry

**Files:** Create `src/node/registry.ts` + test

**Interfaces:**
```ts
export const ENDED_LINGER_MS = 30_000, SILENT_DROP_MS = 6 * 3600_000
export class SessionRegistry {
  constructor(home: string, now?: () => number)
  apply(agent: WatchedAgent, e: AgentEvent): void
  setInfo(agent: WatchedAgent, sessionId: string, info: { model?: string; updatedAt?: number }): void
  addRequest(agent: WatchedAgent, sessionId: string, req: PendingRequest): void
  removeRequest(requestId: string): void
  list(): NotchSession[]                 // source:'user'
  onChange(cb: () => void): () => void
  prune(): void                          // 'ended' after ENDED_LINGER_MS, silent after SILENT_DROP_MS
}
```
- **Session key** = `` `${agent}:${sessionId}` `` (also the `NotchSession.id`). Each session has:
  - `name` = basename of cwd;
  - `folder` = cwd with `home` → `~`;
  - `where` = `'iTerm'` when `term` is non-empty (it is `ITERM_SESSION_ID`), else `'Terminal'`;
  - `state` = `asks` while any request is pending, else the last session state, mapped
    `working | idle | waiting | done`. `ended` shows as `done`, then is pruned.
- [ ] **Step 1: Write the failing tests:**
  - working → request added → `asks`;
  - request removed → `working`;
  - `ended` → `done`, then pruned after 30 s (fake clock);
  - silent for 6 h → pruned;
  - `where` derived from `term`;
  - `folder` tilde-ified.
- [ ] **Steps 2–5.**

### Task 8: `WatchEngine`: server + adapters + registry + pending requests

**Files:** Create `src/node/engine.ts` + test. Export everything from `src/node/index.ts`.

**Interfaces:**
```ts
export interface WatchOptions { home?: string; socketPath?: string; adapters?: Partial<Record<WatchedAgent, AgentAdapter>>; openDb?: (path: string) => unknown; now?: () => number }
export interface WatchedRequest { id: string /* 'aw-…' */; agent: WatchedAgent; sessionId: string; cwd?: string; kind: 'approval' | 'question'; title: string; detail?: string; canAnswer: boolean; canAlways: boolean; questions?: AgentQuestion[]; askedAt: number }
export type ResolvedHow = 'once' | 'always' | 'reject' | 'answered' | 'expired'
export class WatchEngine {
  constructor(opts?: WatchOptions)
  start(settings: NotchSettings): Promise<void>     // binds the socket; rejects AgentNotchBusy
  update(settings: NotchSettings): void
  stop(): Promise<void>
  sessions(): NotchSession[]
  pending(): WatchedRequest[]
  answer(id: string, d: Decision): boolean          // false if unknown or already resolved
  plan(agent: WatchedAgent): InstallPlan
  install(agent: WatchedAgent): void
  remove(agent: WatchedAgent): void
  status(): Promise<Record<WatchedAgent, { installed: 'installed' | 'not_installed' | 'outdated'; detected: boolean; version?: string }>>
  on(ev: 'request', cb: (r: WatchedRequest) => void): () => void
  on(ev: 'resolved', cb: (id: string, how: ResolvedHow) => void): () => void
  on(ev: 'sessions', cb: () => void): () => void
}
```
- **The handler for each call:**
  1. If `settings.watch[agent]` is false, return `null` at once.
  2. Parse the payload and apply the events to the registry. Refresh `readSessionInfo` for
     the session, throttled to once per 5 s per session.
  3. **Claude `approval`/`question`:**
     - create an `aw-` request and emit `request`;
     - race an answer against `holdSeconds` and `signal` abort;
     - on an answer → `adapter.encode(...)`, and resolve with its `how`;
     - on timeout or abort → `null`, and resolve `expired`.
  4. **OpenCode `approval`/`question`:** create the request, emit it, and race an answer
     against the abort. There is no `holdSeconds` cap, because the TUI shows in parallel. A
     later `resolved {nativeId}` resolves the matching request `expired` and ends its held
     call with `null`.
  5. **Gemini `approval` (`canAnswer:false`):** create the request, return `null` at once, and
     resolve it `expired` on that session's next `working`/`idle`/`ended` event.
  6. **`answer(id, {release:true})`:** ends the held call with `null` and resolves `expired`.
     An `always` on a request with `canAlways:false` is treated as `once`.
- [ ] **Step 1: Write the failing tests.** Use a real socket in a temp dir, real adapters,
  temp `HOME`, and POSTs from the Task 2 test client:
  - Claude approval with `holdSeconds` 1 and no answer → empty in ~1 s; `resolved` fires
    `expired`.
  - Claude approval + `answer(id,{reply:'once'})` → the POST body is the allow JSON;
    `resolved` fires `once`.
  - **Review Focus 3:** OpenCode approval held, then a `permission.replied` POST with the same
    native id → the first POST ends empty, `resolved` fires `expired`, and a later
    `answer(id, …)` returns `false`.
  - Watch flag off → empty response, no `request` event.
  - Gemini ToolPermission → immediate empty response and one `request` with
    `canAnswer:false`; the next `BeforeAgent` resolves it.
  - Client abort mid-hold → `expired`.
- [ ] **Steps 2–5.**

### Task 9: Daemon glue

**Files:**
- Modify: `apps/daemon/src/index.ts`: `process.env.AGENT_WATCH_SKIP = '1'` as the **first**
  statement after the imports (before `installSystemPath()`), with a comment saying every
  agent Yuri spawns (job-manager claude/gemini, the opencode server via the SDK,
  `consultViaCli`) inherits it.
- Create: `apps/daemon/src/notch/agent-watch.ts` + test.
- Modify: `apps/daemon/src/server.ts`:
  - start/stop alongside the connectors;
  - add `aw-` routing to `handlePermissionReply`;
  - add the new `handleMessage` cases;
  - add the join snapshot.

**Interfaces:**
```ts
export function isWatchedId(id: string): boolean                    // id.startsWith('aw-')
export function watchedToPermissionRequest(r: WatchedRequest): PermissionRequest & { who: string; watched: true }
export class DaemonAgentWatch {
  constructor(deps: { broadcast(m: Record<string, unknown>): void; record: typeof activityLog.record; update: typeof activityLog.update; openDb(path: string): unknown; settingsPath?: string; home?: string })
  start(): Promise<void>
  stop(): Promise<void>
  reply(id: string, reply: 'once' | 'always' | 'reject'): boolean
  answerQuestion(id: string, answers: Record<string, string>): boolean
  release(id: string): boolean
  plan(agent: WatchedAgent): InstallPlan
  install(agent: WatchedAgent): void
  remove(agent: WatchedAgent): void
  snapshot(): Promise<{ sessions: NotchSession[]; requests: Array<PermissionRequest & { who: string; watched: true }>; questions: WatchedRequest[]; status: Awaited<ReturnType<WatchEngine['status']>> }>
  newestPending(): WatchedRequest | null
}
```
- **Mapping a request:** `who` = `'Claude Code' | 'OpenCode' | 'Gemini CLI'`, `kind` = `'agent'`,
  `patterns` = `[detail ?? title]`, `always` = `canAlways ? [detail ?? title] : []`,
  `action` = `` `wants to use ${title}` ``, `target` = `detail`, `directory` = `cwd ?? ''`,
  `sessionId` = the agent's session id.
- **Watching settings:** `start()` reads `notch.json` and calls `watchNotchSettings`. The engine
  runs only while `enabled && (watch.claude || watch.opencode || watch.gemini)`, and stops
  otherwise.
- **Approval events:** each `request` broadcasts `permission_request` (approval) or
  `agent_question` (question), and calls `record({kind:'system', status:'running',
  title:'approval needed', refId:'perm-'+id})`. On resolution it broadcasts
  `permission_resolved {id, reply}` (or `agent_question_resolved {id}`) and updates the record.
- **Sessions:** the `sessions` event broadcasts `agent_sessions_state {sessions}`, debounced to
  150 ms.
- **Failures:** any start failure → `record({kind:'error', status:'failed', title:'agent watch ·
  unavailable', detail})`. `AgentNotchBusy` gets the detail "Another app is already watching
  your agents."
- **New WS messages** (daemon side here, renderer side in Task 11):

  | Direction | Message |
  |---|---|
  | UI → daemon | `agent_watch_install {agent}` |
  | UI → daemon | `agent_watch_remove {agent}` |
  | UI → daemon | `agent_watch_plan {agent}` → reply to the asker `agent_watch_plan {agent, plan}` |
  | UI → daemon | `agent_question_reply {id, answers}` |
  | UI → daemon | `agent_request_release {id}` |
  | Daemon → UI | `agent_watch_status {status}` (broadcast after install/remove and on join) |

  The join snapshot adds `agent_sessions_state`, `agent_watch_status` and the pending
  questions, and merges the `aw-` requests into `permission_snapshot`.
- [ ] **Step 1: Write the failing tests** (`notch/agent-watch.test.ts`: fake broadcast, temp
  `HOME` and settings file):
  - `watchedToPermissionRequest` field mapping (exact object);
  - `isWatchedId`;
  - a Claude approval POSTed to the engine's socket → a broadcast `permission_request` whose
    `request.id` starts with `aw-` and has `who:'Claude Code'`;
  - `reply(id,'once')` → `permission_resolved {id, reply:'once'}`;
  - flipping `watch.claude` false in the settings file → the engine stops within ~1.5 s;
  - the socket path owned by a live foreign server → one `error` activity record, no throw.
- [ ] **Step 2:** FAIL. **Step 3:** implement and wire `server.ts`:
  - **Routing:** `handlePermissionReply` checks `isWatchedId(id)` **first**, then calls
    `this.agentWatch.reply(id, reply)`.
  - **Lifecycle:** start after `startConnectors()` in `index.ts`; stop in `shutdown` beside
    `stopConnectors()`.
  - **No reset on session close:** it is not reset in `closeSession()` (the same reasoning as
    `connectorApprovals`, CLAUDE.md §4).
- [ ] **Step 4:** `pnpm --filter @yuri/agent-watch build && pnpm --filter @yuri/daemon test && pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon build` → pass. Confirm `apps/daemon/dist/index.cjs` contains `agent-notch-hook` (the package is bundled).
- [ ] **Step 5: Checkpoint.**

### Task 10: The owner's voice and the `answer_approval` voice tool

**Files:**
- Modify: `packages/memory-engine/src/db.ts`: `addColumnIfMissing(db, 'persons', 'is_owner',
  'INTEGER NOT NULL DEFAULT 0')`.
- Modify: `packages/memory-engine/src/person-store.ts`: `Person.isOwner: boolean`,
  `getOwner(): Person | null`, `setOwner(id: string | null): void` (one transaction; at most
  one owner).
- Create: `apps/daemon/src/notch/voice-approval.ts` + test.
- Modify: `apps/daemon/src/agents/tool-agent.ts`: register `answer_approval`, with
  `setAnswerApproval(fn)` injected the way `setRememberSpeaker` is.
- Modify: `apps/daemon/src/server.ts`:
  - wire the closure (it reads `this.currentPerson`, `this.speakerId.available`,
    `isContinuousGate(...)`, `personStore.getOwner()`, `agentWatch.newestPending()`, and
    `voiceApprovals` from the settings);
  - add WS `voice_owner_get` / `voice_owner_set {personId | null}`, answered with
    `voice_owner {ownerId, people:[{id, displayName, lastSeen}]}` (named people from
    `personStore.list(20)`).

**Interfaces:**
```ts
export type VoiceRefusal = 'disabled' | 'no_owner' | 'speaker_unavailable' | 'continuous_mode' | 'unknown_speaker' | 'not_owner' | 'nothing_pending' | 'cannot_answer' | 'always_by_voice'
export function voiceApprovalCheck(i: {
  decision: 'approve' | 'deny' | 'always'; voiceApprovals: boolean; ownerId: string | null; speakerAvailable: boolean; continuous: boolean
  currentPerson: { id: string; isNew: boolean } | undefined; pending: { id: string; canAnswer: boolean } | null
}): { ok: true; id: string; reply: 'once' | 'reject' } | { ok: false; reason: VoiceRefusal }
export const REFUSAL_SPEECH: Record<VoiceRefusal, string>
```
- **What Yuri says on a refusal** (examples):
  - `not_owner` → "I'm not sure that's you — tap Approve in the notch."
  - `always_by_voice` → "I can't grant that permanently by voice — tap Always in the notch."
- **The tool:** `answer_approval`, with parameter `decision: string enum['approve','deny']`
  (required) and tier `Safe`.
  - Description: answers the newest approval from the user's own coding agent (Claude Code or
    OpenCode in their terminal). It works only for the owner's voice. It never grants
    "always", and never applies to Yuri's own approvals. On a refusal, say the result aloud.
  - On a refusal the handler returns `REFUSAL_SPEECH[reason]` as `result`.
- [ ] **Step 1: Write the failing tests.**
  - **Review Focus 5:** a table test for `voiceApprovalCheck` covering every `VoiceRefusal`,
    plus the two success rows (approve → `once`, deny → `reject`). `always` →
    `always_by_voice` even for the owner. A Gemini pending item (`canAnswer:false`) →
    `cannot_answer`.
  - PersonStore: `setOwner(a)` then `setOwner(b)` → only `b`; `setOwner(null)` → none; the
    migration runs on an existing DB created without the column.
- [ ] **Step 2:** FAIL. **Step 3:** implement and wire. **Step 4:** memory-engine build + test;
  daemon test + typecheck + build → pass. **Step 5: Checkpoint.**

### Task 11: Notch UI — your sessions, questions, Gemini cards, settings

**Files:**
- Create: `apps/desktop-ui/src/renderer/stores/agent-watch.ts` + test. State: `sessions`,
  `status`, `questions`, `plans`, `owner`.
- Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts`. Add cases
  `agent_sessions_state`, `agent_watch_status`, `agent_watch_plan`, `agent_question`,
  `agent_question_resolved`, `voice_owner`.
- Create: `apps/desktop-ui/src/renderer/notch/user-sessions.ts` + test (pure).
- Modify: `notch/yuri-sessions.ts`. `toYuriSessions` skips approvals whose id starts with `aw-`.
- Modify: `notch/useYuriNotchHost.tsx`:
  - `sessions` = Yuri's + `userSessionsWithRequests(...)`;
  - `answer(id, choice)`: `aw-` approval → `permission_reply`; question → `agent_question_reply`;
    `'release'` → `agent_request_release`;
  - implement `host.agents`.
- Modify: `notch/host.ts`. Add optional
  `agents?: { status; plan(agent); install(agent); remove(agent); owner: { ownerId: string | null; people: Array<{ id: string; displayName: string }> } | null; setOwner(id: string | null): void }`.
- Modify: `notch/NotchPanel.tsx`:
  - questions render each option as a button (single-select sends at once; multi-select gets
    a Send);
  - user approval cards use `approvalChoices`;
  - the voice hint shows only where `canAnswer`.
- Modify: `notch/NotchSettingsView.tsx`, adding the "Watch my own sessions" section from
  mockup 5:
  - **One row per agent:** detected/version, installed state, an **Install…** button that
    first shows `plan.summary` in an inline confirm, then **Remove**, and a `watch.<agent>`
    switch. Turning the switch on while not installed opens the same confirm.
  - **Hold time** (`holdSeconds`, 10–300).
  - **Answer approvals by voice** (`voiceApprovals`).
  - **This is me:** a picker over `owner.people` plus "Not set".

**Interfaces** (`user-sessions.ts`):
```ts
export function userSessionsWithRequests(sessions: NotchSession[], approvals: ApprovalRequest[], questions: WatchedRequestUI[]): NotchSession[]
export function approvalChoices(r: { canAnswer: boolean; canAlways: boolean }): RequestChoice[]
```
- An `aw-` approval attaches to the session whose `id` ends with `:${sessionId}`. One whose
  session is unknown becomes its own row named by `who`.
- `approvalChoices`:
  - `canAnswer` + `canAlways` → `Yes (once, primary) / Always / No / Answer in terminal (release)`;
  - `canAnswer` only → no Always;
  - `!canAnswer` → only `Answer in iTerm ↗ (release)`.
- [ ] **Step 1: Write the failing tests.**
  - The store reducers.
  - `toYuriSessions` ignores an `aw-` approval.
  - `userSessionsWithRequests`: attaching, and the unknown-session row.
  - `approvalChoices`: all three shapes.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** desktop-ui test + typecheck + build
  → pass. **Step 5: Checkpoint.**

### Task 12: Whole-phase verification

- [ ] **Step 1:** `pnpm build && pnpm typecheck && pnpm --filter @yuri/agent-watch test && pnpm --filter @yuri/memory-engine test && pnpm --filter @yuri/daemon test && pnpm --filter @yuri/desktop-ui test` → all pass.
- [ ] **Step 2: Supervised run with the user** (`pnpm dev`, notch on). Each check needs the
  user at the keyboard:
  1. Claude Code: Install… in the notch. The confirm lists 7 entries. After confirming,
     `~/.claude/settings.json` keeps the `cc-status` hooks and the `statusLine`, and a backup
     exists in `AgentNotch/backups/`.
  2. `claude` in iTerm2, with something that needs approval:
     - the notch glows and a card appears under that session;
     - Yes runs it;
     - No denies it ("Denied from the notch.");
     - waiting 30 s hands the prompt back to the terminal.
  3. A Claude AskUserQuestion is answered from the notch.
  4. OpenCode: Install, then trigger a permission. Answer in the notch: the TUI prompt goes
     away. Next time answer in the TUI: the notch card goes away.
  5. Gemini: Install, then trigger a permission. The card shows only "Answer in iTerm ↗", and
     the row follows working/idle.
  6. Voice:
     - set "This is me", say "approve" → it works;
     - someone else, or continuous mode → refused, with the spoken reason;
     - "always" → refused.
  7. A Yuri job started by voice (claude) creates no `aw-` card and no user session.
  8. Quit Yuri, then run `claude` in iTerm: the approval prompt appears immediately.
  9. Remove each agent: every config file is deep-equal to its pre-install backup (show the
     empty diff).
- [ ] **Step 3: Checkpoint.** Report every command's output and each manual check as passed,
  or failed with what was seen. The maintainer commits.
