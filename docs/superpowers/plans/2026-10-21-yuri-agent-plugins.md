# Yuri Agent Plugins (first version) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the notch's per-agent adapters into plugins with declared capabilities, and let the
user talk to their own Claude Code / OpenCode / agy sessions, start / resume / hand off sessions in
new iTerm2 tabs, and let those agents reach Yuri — every action confirmed first.

**Architecture:** `@yuri/agent-watch/node` gains the agent-neutral pieces: capabilities, an iTerm2
AppleScript driver, transcript readers and agent launch commands. The daemon gains an action broker
(pending confirms, gating, execution), voice tools, and "reach Yuri" MCP tools on a stable,
per-agent-token endpoint. The notch gets the approved two-pane session view (layout B).

**Tech Stack:** TypeScript (strict), Node 22, `osascript` (AppleScript) via `child_process.execFile`,
better-sqlite3 (read-only), Electron + React 19 renderer, vitest 3.2.6. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-21-yuri-agent-plugins-design.md` (approved 2026-10-21).
Background: `docs/superpowers/specs/2026-10-20-yuri-notch-design.md`; Phase 2 ledger
`.superpowers/sdd/2026-10-20-yuri-notch-phase-2/progress.md` (its Spike:/Ruling: lines are facts).

## Global Constraints

- **No `git commit` / `git push`** by implementers; the maintainer commits (CLAUDE.md §1.2). Each task ends in a checkpoint with passing output.
- Rebuild `@yuri/agent-watch` before daemon / desktop-ui typecheck (CLAUDE.md §1.3). desktop-ui typecheck = its `typecheck` script.
- No new third-party dependencies. No new Gemini `generateContent` calls; voice runs in the existing Live session (CLAUDE.md §6).
- Every new WS message handled on both sides (CLAUDE.md §4); every new Live tool added to both the registry and the category map in `tool-agent.ts`.
- `@yuri/agent-watch` stays free of Yuri imports; its browser entry (`src/index.ts`) imports nothing from `node:*`.
- Tests never run real `claude` / `opencode` / `agy`, never run real `osascript`, never touch the user's real `~/.claude`, `~/.claude.json`, `~/.config/opencode`, `~/.gemini`, `~/.yuri` (inject runners; temp HOME). Sockets in tests under `fs.mkdtempSync('/tmp/aw-')`.
- **Confirm always** (spec §6.1): send / start / resume / hand-off happen only after a yes for that exact pending action; a pending confirm expires after **60 s**.
- **Voice yes** counts only from the owner's freshly matched voice (`speakerIsFresh`, ≤ 20 s) and only for the confirm just read back.
- **One consent gate:** setting `typeIntoITerm` (default off) gates every send (including OpenCode's server route) and start / resume / hand-off.
- **Mid-typing:** unsure counts as typing → refuse with "You seem to be typing in that tab — I didn't send it." and offer **Send anyway** (an explicit click, or the owner saying "send anyway").
- **Target by id:** iTerm sessions are addressed by the UUID part of `ITERM_SESSION_ID` (`w0t0p0:<UUID>` → `<UUID>`), never "frontmost". Unknown / gone → refuse with a reason.
- New sessions / resume / hand-off open a **new iTerm2 tab** running the agent's command in the user's login shell; a hand-off task goes through a temp file (0600, removed after), never typed.
- Agent voice questions: one at a time, oldest first, only when Yuri isn't mid-conversation (`speechGate.isResponding` false); no voice session → notch card with a text reply; **5 min** timeout → "no answer".
- Connected-tool use by the user's own agents asks on screen **every** time (reads included); never "always".
- Per-agent endpoint tokens minted at Install, revoked on Remove; agy declares `reachYuri: false`.

## Review Focus

1. **A stale or duplicate confirm** (a "yes" 61 s later, or a second "yes" after the first sent): nothing is sent; the expired / used id answers "That one has expired" / "That one was already sent." → Task 5.
2. **The target tab closed or the session moved** between confirm and send: refuse with "That iTerm tab is gone", never type into another tab. → Tasks 2 + 5.
3. **A "yes" while both a send confirm and an agent question are pending**: impossible by construction — only one voice-answerable item is open; the other waits. → Task 7.
4. **Hand-off text with quotes, `$()`, backticks, newlines, or 50 KB**: passed via file, never interpreted by the shell; the receiving agent gets it byte-for-byte. → Task 4.
5. **The daemon restarts / endpoint port changes**: user agents' MCP config keeps working (stable port); a token from a removed install is rejected. → Task 8.

---

### Task 0: Spike — verify the iTerm2 and CLI facts (throwaway, ledgered)

**Files:** scratch only. Each outcome → a `Spike:` ledger line; later tasks use them verbatim.

- [ ] **Step 1 (headless, safe):** `claude --help`, `opencode --help`, `agy --help` only (no prompts, no model calls). Record how each takes an initial prompt (positional / flag) and the resume form (seen live: `opencode -s <id>`, `agy --conversation=<id>`; confirm `claude --resume <id>`).
- [ ] **Step 2 (supervised, user present):** in a NEW scratch iTerm2 tab the spike opens itself (never an existing tab), via `osascript`: (a) find the session whose `unique id` equals that tab's `ITERM_SESSION_ID` UUID; (b) read its `contents`; (c) `write text "echo spike"`; (d) `select` it + `activate`; (e) `create tab with default profile` in the current window and check it runs a login shell (`$PATH` has `/opt/homebrew/bin`). Record the first-run Automation prompt and the error number when denied.
- [ ] **Step 3 (headless):** `claude mcp add --help` / `claude mcp remove --help` (scope and header flags); OpenCode config `mcp` remote entry shape (from its docs / existing `opencodeMcpConfig`).
- [ ] **Step 4:** ledger the `Spike:` lines.

### Task 1: Plugin shape — capabilities and richer session rows

**Files:** Modify `packages/agent-watch/src/types.ts`, `src/node/adapters/types.ts`, `src/node/registry.ts`, `src/node/engine.ts` (+ tests); Create `src/node/capabilities.ts` (+ test).

**Interfaces:**
- Produces (`src/types.ts`, browser-safe): `export interface AgentCapabilities { watch: boolean; approve: boolean; send: 'iterm' | 'server' | false; launch: boolean; reachYuri: boolean }`. `NotchSession` gains optional `sessionId?: string`, `cwd?: string` (raw path), `term?: string` (raw `ITERM_SESSION_ID`), `viaServer?: boolean` (attached to Yuri's shared OpenCode server).
- Produces (`src/node/capabilities.ts`): `capabilitiesFor(agent: WatchedAgent, s?: Pick<NotchSession, 'viaServer'>): AgentCapabilities` — claude `{watch:true, approve:true, send:'iterm', launch:true, reachYuri:true}`; opencode same but `send: s?.viaServer ? 'server' : 'iterm'`; antigravity `{…, send:'iterm', launch:true, reachYuri:false}`.
- `AgentAdapter` gains `readonly capabilities: AgentCapabilities` (static defaults).

- [ ] **Step 1:** failing tests: the `capabilitiesFor` table (3 agents × viaServer); registry `list()` exposes `sessionId`, `cwd`, `term`; sessions from engine `external()` carry `viaServer: true`.
- [ ] **Step 2:** FAIL. **Step 3:** implement (the registry already stores `term`/`cwd`). **Step 4:** `pnpm --filter @yuri/agent-watch test && pnpm --filter @yuri/agent-watch build && pnpm --filter @yuri/agent-watch typecheck`; desktop-ui typecheck still passes.

### Task 2: iTerm2 driver (agent-neutral)

**Files:** Create `packages/agent-watch/src/node/iterm.ts` + test.

**Interfaces (Produces):**
```ts
export type Osa = (script: string, timeoutMs: number) => Promise<{ stdout: string; stderr: string; code: number | null }>
export function itermUuid(term: string | undefined): string | null        // 'w0t0p0:ABC' → 'ABC'; anything else → null
export function asAppleScriptString(s: string): string                   // a safe AppleScript string literal
export function createITerm(deps?: { osa?: Osa }): {
  contents(uuid: string): Promise<string | null>                          // null = gone
  writeText(uuid: string, text: string): Promise<'ok' | 'gone' | 'denied'>
  focus(uuid: string): Promise<'ok' | 'gone' | 'denied'>
  openTab(cwd: string, command: string): Promise<'ok' | 'denied' | 'failed'>
  permission(): Promise<'granted' | 'denied' | 'unknown'>
}
export function looksMidTyping(contents: string, agent: WatchedAgent): boolean   // fail-safe: true when unsure
```
- Every AppleScript is built only here, every value through `asAppleScriptString`; run with `execFile('/usr/bin/osascript', ['-e', script])`, 5 s timeout. The "not authorized" error (number per Spike, expected `-1743`) → `'denied'`.
- `openTab` writes `cd '<cwd>' && <command>` into a new tab of the current window (iTerm's default profile is the login shell — per Spike); cwd in POSIX single quotes.
- `looksMidTyping`: from the last non-empty lines, locate the agent's input prompt (Claude Code `>` input box, OpenCode input bar, agy `>` line — use real screens captured in the Spike as fixtures); text after the prompt marker → true; marker not found → true.

- [ ] **Step 1:** failing tests with a fake `Osa`: `itermUuid` cases; a payload with `"`, `\`, a newline and `$(rm -rf ~)` stays an inert string inside the generated script; denied error → `denied`; non-zero / timeout → `gone` / `failed`; `looksMidTyping` on fixture screens (empty prompt → false, half-typed → true, no prompt visible → true).
- [ ] **Steps 2–4:** FAIL → implement → agent-watch test / build / typecheck.

### Task 3: Transcript readers

**Files:** Create `packages/agent-watch/src/node/transcripts.ts` + test.

**Interfaces (Produces):**
```ts
export interface TranscriptEntry { role: 'user' | 'assistant' | 'tool'; text: string; tool?: string; diff?: { file: string; before?: string; after?: string }; at?: number }
export function readTranscript(agent: WatchedAgent, sessionId: string, opts: { cwd?: string; home?: string; limit?: number; openDb?: (p: string) => unknown }): TranscriptEntry[]   // newest `limit` (default 200), oldest first; never throws ([] on error)
export function lastAssistantReply(entries: TranscriptEntry[]): string | null
```
- Sources (spec §7): Claude `~/.claude/projects/<slug(cwd)>/<id>.jsonl` (same slug as the Claude adapter); agy `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`; OpenCode `~/.local/share/opencode/opencode.db` read-only via `openDb` (message/part tables — find columns with `PRAGMA table_info`). Edit / write tool calls → `diff`.
- [ ] **Step 1:** failing tests on small fixtures per agent in a temp HOME: roles, tool entries, an edit → diff, `limit`, missing file → `[]`, malformed line skipped, `lastAssistantReply`.
- [ ] **Steps 2–4:** FAIL → implement → agent-watch test / build / typecheck.

### Task 4: Launch commands (start / resume / hand-off)

**Files:** Create `packages/agent-watch/src/node/launch.ts` + test.

**Interfaces (Produces):**
```ts
export type LaunchKind = { kind: 'start' } | { kind: 'resume'; sessionId: string } | { kind: 'handoff'; taskFile: string }
export function launchCommand(agent: WatchedAgent, k: LaunchKind): string   // one POSIX shell command line
export function writeTaskFile(text: string, dir?: string): string           // 0600 temp file path
```
- Flags exactly per the Task 0 Spike. Resume ids validated `^[A-Za-z0-9_-]+$` (throw otherwise) and single-quoted. Hand-off passes `"$(cat '<taskFile>')"` as the agent's initial prompt, then `; rm -f '<taskFile>'`.
- [ ] **Step 1:** failing tests: each agent × kind → exact command; an id with `'` or a space → throws; **Review Focus 4**: `writeTaskFile` with quotes / `$()` / backticks / newlines / 50 KB, then `sh -c 'printf %s "$(cat <file>)"'` (no agent) reproduces it byte-for-byte; mode 0600.
- [ ] **Steps 2–4:** FAIL → implement → agent-watch test / build / typecheck.

### Task 5: Action broker (daemon) — confirm, gate, execute

**Files:** Create `apps/daemon/src/notch/actions.ts` + test.

**Interfaces (Produces):**
```ts
export type AgentAction =
  | { type: 'send'; sessionKey: string; text: string; anyway?: boolean }      // sessionKey = NotchSession.id
  | { type: 'start'; agent: WatchedAgent; cwd: string }
  | { type: 'resume'; sessionKey: string }
  | { type: 'handoff'; fromKey: string; toAgent: WatchedAgent; cwd?: string }
export interface PendingAction { id: string /* 'act-…' */; action: AgentAction; summary: string; text?: string; createdAt: number; expiresAt: number }
export type ActionFail = 'expired' | 'used' | 'unknown' | 'disabled' | 'gone' | 'typing' | 'denied' | 'not_supported' | 'failed'
export type ActionResult = { ok: true; message: string } | { ok: false; reason: ActionFail; message: string }
export class ActionBroker {
  constructor(deps: { iterm: ReturnType<typeof createITerm>; sessions(): NotchSession[]; settings(): NotchSettings | null; promptServer(sessionId: string, directory: string, text: string): Promise<boolean>; transcript(s: NotchSession): TranscriptEntry[]; exists(path: string): boolean; now?: () => number; broadcast(m: Record<string, unknown>): void })
  propose(a: AgentAction): { ok: true; pending: PendingAction } | Extract<ActionResult, { ok: false }>   // broadcasts agent_action_pending
  confirm(id: string): Promise<ActionResult>                                                           // executes at most once; broadcasts agent_action_resolved
  cancel(id: string): boolean
  focus(sessionKey: string): Promise<ActionResult>                                                     // "Open in iTerm" — no confirm (sends no input)
  pending(): PendingAction[]
}
```
- Rules: `typeIntoITerm` false → `disabled` ("Turn on 'Type into iTerm2 sessions' in notch settings."); capability false → `not_supported`; past `expiresAt` → `expired`; already confirmed → `used`; unknown → `unknown` — none executes. `send`: route `server` → `promptServer(sessionId, cwd, text)`; route `iterm` → no uuid / `contents` null → `gone` ("That iTerm tab is gone."); `!anyway && looksMidTyping` → `typing` (message per Global Constraints); else `writeText`. `start` / `resume` / `handoff` → `exists(cwd)` false → `gone` ("That folder no longer exists."); `openTab(cwd, launchCommand(...))`; hand-off text = `lastAssistantReply(transcript(from))` (none → `failed` "That session has no reply to hand off yet.") and it appears in `summary` / `text` before confirm. iTerm `denied` → `denied` with the Automation fix sentence.
- [ ] **Step 1:** failing tests (fake iTerm, fake clock): every reason path; **Review Focus 1** (confirm at 60 001 ms → expired; second confirm → used; `writeText` called once); **Review Focus 2** (tab gone between propose and confirm → `gone`, `writeText` never called); server route for `viaServer` OpenCode; `anyway` skips only the typing check.
- [ ] **Steps 2–4:** FAIL → implement → `pnpm --filter @yuri/daemon test && pnpm --filter @yuri/daemon typecheck`.

### Task 6: OpenCode server send route

**Files:** Modify `apps/daemon/src/brain/opencode-brain.ts` (+ test).

**Interfaces (Produces):** `promptForeignSession(sessionId: string, directory: string, text: string): Promise<boolean>` — `client.session.promptAsync({ path: { id: sessionId }, query: { directory }, body: { parts: [{ type: 'text', text }] } })`; false with no call when `isOwnSession(sessionId)`; false on error.
- [ ] **Step 1:** failing tests with the fake client: call shape; own session → false, no call; error → false.
- [ ] **Steps 2–4:** FAIL → implement → `pnpm --filter @yuri/daemon exec vitest run src/brain` + daemon typecheck.

### Task 7: Voice — act and answer, owner only, one at a time

**Files:** Create `apps/daemon/src/notch/voice-actions.ts` + test; Modify `apps/daemon/src/agents/tool-agent.ts` (interface + impl setters, registry, category map), `apps/daemon/src/system-instruction.ts` (one guidance line per tool), `apps/daemon/src/server.ts` (inject).

**Interfaces (Produces):**
- Live tools (tier Safe, category `developer`):
  - `agent_action {action: enum['send','start','resume','handoff'], session?: string, agent?: enum['claude','opencode','antigravity'], message?: string, folder?: string}` — resolves `session` (spoken name or folder) among the user's sessions (ambiguous / none → asks which); calls `broker.propose`; returns the read-back sentence ("Send to Claude in project-yuri: '…' — okay?").
  - `confirm_agent_action {decision: enum['yes','no','send anyway']}` — owner check with the same inputs as `voiceApprovalCheck` plus `speakerIsFresh` (refusals reuse `REFUSAL_SPEECH`); `yes` → `broker.confirm`, `no` → `cancel`, `send anyway` → re-propose with `anyway` and confirm; nothing open → "Nothing is waiting for a yes."; returns the spoken result.
  - `answer_agent_question {answer: string}` — resolves the one open agent voice question (Task 8).
- `export class VoiceFloor { open(kind: 'action' | 'question', id: string): boolean; close(id: string): void; current(): { kind: 'action' | 'question'; id: string } | null }` — one voice-answerable item at a time; a second `open` returns false and the caller waits (**Review Focus 3**).
- [ ] **Step 1:** failing tests: owner rules table (not owner / stale / continuous / no owner → refused, pending stays); "Nothing is waiting"; VoiceFloor exclusivity; session resolution by spoken name / folder (exact, case-insensitive, ambiguous).
- [ ] **Steps 2–4:** FAIL → implement → daemon test + typecheck + build.

### Task 8: Reach Yuri — stable endpoint, per-agent tokens, MCP tools, Install

**Files:** Modify `apps/daemon/src/connectors/{endpoint,hub,consumers}.ts` (+ tests); Create `apps/daemon/src/notch/{agent-tokens,agent-asks}.ts` (+ tests); Modify `packages/agent-watch/src/node/adapters/{claude,opencode}.ts` (+ tests).

**Interfaces (Produces):**
- The endpoint binds a **stable port**: config `connectors.agentPort` (default **4198**, 127.0.0.1); busy → next free port, logged + one activity record; the plugin's `reachYuri` status reads `outdated` when the installed URL differs.
- `agent-tokens.ts`: `mintAgentToken(agent: 'claude' | 'opencode'): string`, `revokeAgentToken(agent)`, `agentForToken(token): 'claude' | 'opencode' | null` — `~/.yuri/agent-tokens.json` (0600, sha-256 hashes only). The endpoint accepts the existing shared bearer (Yuri's own jobs, unchanged) OR an agent token, which **fixes the consumer** (`X-Yuri-Consumer` ignored for agent tokens). New consumers `'Claude Code (yours)'` and `'OpenCode (yours)'` added to `Consumer` (hub.ts) and `CONSUMERS` (endpoint.ts).
- New MCP tools, listed only for agent tokens: `yuri_notify {message}`; `yuri_ask_user {question}` (blocks ≤ 5 min → `{answer}` or `{answer: null, reason: 'no answer'}`); `yuri_remember {content, type: 'fact' | 'preference' | 'task'}` (same path and guard as `save_memory`: `isScheduledRequest` refusal for preference/task, `embedText` + `persistentMemory.addMemory`). For agent tokens every connected-tool call goes through `hub.deps.approve(...)` with `once` forced, even in `free` mode.
- `agent-asks.ts`: `AgentAskQueue` (FIFO) — delivers the head when `!speechGate.isResponding` and `VoiceFloor.open('question')` succeeds, via `speechGate.submit("[System] <agent> asks: <q> — ask the user and call answer_agent_question with their reply.")`; no voice session → broadcasts `agent_ask` for a notch card (reply via WS `agent_ask_reply {id, text}`); 5-min timeout → null.
- Adapters: `install(home, opts?: { mcp?: { url: string; token: string } })` adds the "Reach Yuri" part and lists it in `plan().summary`; `remove` undoes it; `reachYuriStatus(home, url): 'installed' | 'not_installed' | 'outdated'`. Claude: `claude mcp add --scope user --transport http yuri-notch <url> --header "Authorization: Bearer <token>"` via the injected runner (flags per Spike); Remove = `claude mcp remove --scope user yuri-notch`. OpenCode: an `mcp["yuri-notch"]` remote entry in `~/.config/opencode/opencode.json` via `writeWithBackup` (Remove deletes only that key). The package stays Yuri-free: the daemon mints the token and passes it in.
- [ ] **Step 1:** failing tests: tokens (hash only on disk, 0600, revoke); endpoint — shared bearer unchanged; agent token fixes the consumer and header spoofing is ignored; revoked → 401; agent-only tools hidden from the shared bearer; agent-token connector calls always ask once; ask queue (FIFO, waits while `isResponding`, notch fallback without voice, 5-min timeout via fake clock); **Review Focus 5** (port 4198 kept across restarts; removed install's token rejected); adapter Install / Remove round-trips (fake runner for Claude; `opencode.json` deep-equal after Remove).
- [ ] **Steps 2–4:** FAIL → implement → agent-watch build / test / typecheck; daemon test / typecheck / build.

### Task 9: Daemon wiring + WS contract

**Files:** Modify `apps/daemon/src/server.ts`, `apps/daemon/src/notch/agent-watch.ts` (+ tests).

| Direction | Message |
|---|---|
| UI → daemon | `agent_action_propose {action}` → asker `agent_action_result {ok, pending?, reason?, message}` |
| UI → daemon | `agent_action_confirm {id}`, `agent_action_cancel {id}`, `agent_focus {sessionKey}` |
| UI → daemon | `agent_transcript_get {sessionKey, limit?}` → asker `agent_transcript {sessionKey, entries}` |
| UI → daemon | `agent_ask_reply {id, text}`; `agent_reach_install {agent}`, `agent_reach_remove {agent}` |
| Daemon → UI | `agent_action_pending {pending}`, `agent_action_resolved {id, result}` (broadcast) |
| Daemon → UI | `agent_ask {id, agent, question}`, `agent_ask_resolved {id}` (broadcast) |
| Daemon → UI | `agent_watch_status` gains per agent `capabilities`, `reachYuri`, and top-level `iterm: 'granted' \| 'denied' \| 'unknown'` |

- Join snapshot adds pending actions and open asks. Not reset in `closeSession()`; stopped on shutdown.
- [ ] **Step 1:** failing tests on extracted handlers: propose → pending broadcast; confirm executes once; transcript / result go to the asker only; join snapshot contents.
- [ ] **Steps 2–4:** FAIL → implement → daemon test + typecheck + build.

### Task 10: Notch UI — layout B, confirm strip, asks, settings

**Files:** Modify `packages/agent-watch/src/geometry.ts` (+ test); `apps/desktop-ui/src/renderer/notch/{NotchViews.tsx,NotchPanel.tsx,host.ts,useYuriNotchHost.tsx,NotchSettingsView.tsx,notch-ui-state.ts}`, `stores/agent-watch.ts`, `hooks/useDaemonSocket.ts`, `styles/notch.css` (+ tests).

- **Layout B** (spec §7; mockup `session-view.html` option B): `OPEN_WIDTH` 640 → **880**, `NOTCH_WINDOW.width` 720 → **960**. Left: the user's sessions (state dot, name, agent) + **＋ New session…**. Right: header (name · agent · where · model · state), **Transcript | Changes** tabs (from `agent_transcript`), message box, **confirm strip** ("Send this to <agent> · <name>?" + the exact text; **Send ↵ / Edit / Cancel**), a refusal line with **Send anyway** only for `typing`, **Open in iTerm ↗** (`agent_focus`), **Hand off to… ▾** (agents with `capabilities.launch`).
- Controls hidden when a capability is false (spec §5). Yuri's own job rows keep their Phase 1/2 view (no composer).
- **New session…**: agent + folder (from `project_dirs`) → `agent_action_propose {type:'start'}`.
- **Agent asks**: a card with the question, a text box and Send (→ `agent_ask_reply`).
- **Settings**: per agent a "Reach Yuri" Install / Remove line with the plan confirm (as hooks); the **Type into iTerm2 sessions** switch shows `iterm` status (`denied` → "Allow Yuri in System Settings › Privacy & Security › Automation").
- notch.css: no class names reused from other stylesheets (the guard test stays green).
- [ ] **Step 1:** failing tests: pure helper `sessionPanelModel(session, status)` → which controls show; confirm-strip text; Send anyway only for `typing`; store reducers for the new messages; geometry width.
- [ ] **Steps 2–4:** FAIL → implement → agent-watch build; desktop-ui test + typecheck + build.

### Task 11: Verification (supervised, with the user)

- [ ] **Step 1:** `pnpm build && pnpm typecheck` + every package's tests → pass.
- [ ] **Step 2 (user at the keyboard, `pnpm dev`):**
  1. Turn on **Type into iTerm2 sessions**; allow the one-time Automation prompt.
  2. Claude in iTerm: send "also print the date" from the session view → confirm strip → Send → it appears in that Claude tab only.
  3. Half-type in that tab and send again → "You seem to be typing…" → **Send anyway** works.
  4. Voice: "tell Claude in <folder> to …" → read-back → owner "yes" → sent; someone else's "yes" → refused.
  5. Wait 61 s after a read-back, then "yes" → expired, nothing sent.
  6. **＋ New session…** (OpenCode, a project) → a new iTerm tab runs it; resume an ended row → new tab with the resume command; **Open in iTerm ↗** focuses the tab.
  7. Hand off agy's last reply to Claude → new tab, Claude starts with that text.
  8. Reach Yuri for Claude: Install; in a Claude session ask it to notify you via Yuri, ask you via Yuri, remember via Yuri, and use a connected tool → each works; the tool use asks on screen.
  9. Remove "Reach Yuri" → `claude mcp list` no longer shows `yuri-notch`; the old token gets 401.
- [ ] **Step 3:** CLAUDE.md §3 / §4 rows for the new files and messages (maintainer reviews the diff).
