# opencode v2 migration — design

Date: 2026-10-22 · Status: **draft for review.** The user chose the direction: Yuri joins
opencode v2's **shared background service** instead of running her own server. Every decision
below marked "(my call)" is for the user to check.

Replaces the server half of `2026-10-20-yuri-agents-agy-shared-opencode` (Yuri's private shared
server on 4196) and the OpenCode half of the notch plugin from `2026-10-20-yuri-notch-design.md`.

## 1. Why now

The user installed **opencode v2.1.2** on 2026-10-22 (curl installer; `~/.opencode/bin/opencode`).
Yuri still speaks v1 (`@opencode-ai/sdk` 1.18.29). Today she works only because her old v1
server (1.18.34) survived the upgrade. The next daemon restart breaks the thinker, jobs and
routines (§2.1). The notch has already lost OpenCode, because v2 refuses the v1 plugin.

## 2. Facts (verified on the installed v2.1.2 unless marked)

Sources: the migration guide (`opencode.ai/v2/docs/migrate-v1`), the plugin and API pages, and
the type declarations of `@opencode/client@2.1.2` and `@opencode/plugin@2.1.2`. Then probes
against the real binary: `--help` output, the server log, the database, and a throwaway session
(created and deleted).

### 2.1 The server and the API
- **v1 routes are gone but do not 404.** `/global/health`, `/permission`, `/session`,
  `/config/providers` and `/question` all answer **200 `text/html`**, the web app's fallback. Today's
  `probeHealth` would read that as "not healthy", and on restart it would time out after 45 s
  without a thinker. The real API is under `/api/*`.
- **Each user has one shared service.** It is registered in `~/.local/state/opencode/service.json`
  as `{id, version, url, pid, password}`, on a random port (49374 at the time of writing). Basic
  auth with username `opencode` and that password; a wrong username returns 401. `GET /api/info`
  returns `{version, pid, urls, paths}`. `opencode service status|start|stop|restart` manage it.
- **The client package can find and start the service.** `@opencode/client/service`:
  - `Service.discover({version})` finds a healthy service and never starts one.
  - `Service.ensure({version, env, onStart})` spawns `opencode serve --service` if none is running.
  - `Service.headers(endpoint)` builds the auth header.
  - The package is ESM-only, with dependencies `@opencode/schema` and `@opencode/protocol`.
- `serve --hostname --port` and `OPENCODE_SERVER_PASSWORD` still work for a private server (I
  started one and stopped it). That is the fallback if the shared service proves unworkable.
- **CLI changes.** There is no `attach` subcommand; clients use `--server <url>` (or the shared
  service by default). `--session/-s <id>` (which now "creates if it does not exist") and
  `--prompt` remain. `opencode --version` prints `opencode v2.1.2`, with a `v`.

### 2.2 Sessions, events and permissions
- **Session `metadata` and `permissions` work.** `session.create({location:{directory}, title,
  agent, model:{id, providerID}, metadata, permissions})` stores both, and `session.get` returns
  them (probed). The `session.created` event carries `metadata` and `parentID`.
- **Permission rules are last-match-wins.** Session rules combine with the agent's. Probe with
  `[shell * ask, shell "ls *" allow, edit * deny]`:
  - `ls -la` → allow
  - `rm x` → ask (pending request)
  - edit → deny
  - read → allow (from the agent)
  - `external_directory /etc/*` → **allow**
- **Built-in agents:**
  - `build`: everything allowed except reading `.env` (ask).
  - **`plan`**: `edit` denied but **`shell` allowed**, so it is not read-only.
  - `general` and `explore` are subagents.
- **Replying to a permission** is `session.permission.reply({sessionID, requestID, decision:
  'once'|'always'|'reject', message?})`, probed. Pending requests come from
  `session.permission.list` (per session) or `permission.request.list` (all).
- **Events** arrive on `GET /api/event` as SSE (`event.subscribe`). Each event is `{id, created,
  type, location?, data}`. Names Yuri needs:
  - `session.created`
  - `session.status` (`data.status`)
  - `session.idle`
  - `session.execution.started|succeeded|failed|interrupted`
  - `permission.asked` (`data: {id, sessionID, action, resources[], save?, metadata?, source?, message?}`)
  - `permission.replied` (`data: {sessionID, requestID, reply}`)
  - `form.created|replied|cancelled` (v1 "questions")
  - `session.text.*` and `session.tool.*` (streaming)
- **Action names:** `shell` (was `bash`), `edit` (was `write`/`patch`), `subagent` (was `task`),
  plus `read`, `external_directory`, `question`, `browser`, and so on.
- **Prompting:** `session.prompt({sessionID, text, files?, agents?, delivery: 'steer'|'queue'})`
  queues the input and returns an inbox entry. Completion is the execution events or
  `session.wait`.
- **Interrupting** is `session.interrupt`. `session.active()` lists sessions that are running.
  `session.message.list` returns typed messages (`SessionMessageAssistant`, `…User`, `…Shell`,
  `…Compaction*`, …).
- **`session.list` spans every directory**: 200 rows across 24 folders, with filters `search`,
  `directory`, `parentID`, `archived` and a cursor. Recent can use it.

### 2.3 What is broken or different
- **All v1 plugins fail to load**, including Yuri's `agent-notch.js`: "Plugin must export a
  default definition with an id and an effect or setup function". The user's `status-bar.ts`,
  `superpowers.js` and `opencode-antigravity-auth` fail the same way; those are theirs to update.
- **`mcp.add` is not exposed by the 2.1.2 server.** The client declares it, but the CLI reports
  "Operation not found" and `PUT /api/mcp/<name>` returns 404.
- v1-style `mcp.<name>` entries in `~/.config/opencode/opencode.json` still load (`yuri-notch`
  connected).
- **The database is still `~/.local/share/opencode/opencode.db`, but new sessions go to
  `session_v2` / `session_message`.** The old `session`/`message`/`part` tables stopped updating
  at the upgrade. Only part of the v1 history was copied (729 of 1257 sessions), and **none of the
  104 ids in `~/.yuri/opencode-own-sessions.json`**.
- **Plugins:** the v2 shape is `Plugin.define({id, setup(ctx)})`, and hooks may be async. Not
  needed by this design (§4.5).
- **Unverified:** whether v2 reads `CLAUDE.md`. The docs say only `AGENTS.md`, but the binary has
  `OPENCODE_DISABLE_CLAUDE_CODE`. Also unverified: how the web UI authenticates a browser window
  (`server.pair`, then `/auth/connect/{code}` sets a cookie).

## 3. Goals and non-goals

**Goals**
1. The thinker, jobs and routines run on the user's shared v2 service, with no private server.
2. Approvals and safety are at least as strict as with v1, explicitly including routines on `plan`.
3. The notch sees the user's OpenCode sessions again, through the same event stream with no plugin.
4. Recent and transcripts read v2 sessions through the API, not SQL.
5. A v1 CLI shows a clear "update opencode" state instead of failing late.

**Non-goals**
- Supporting v1 and v2 side by side. After this, Yuri requires opencode ≥ 2.0 (my call: one code
  path; v1 is out of support upstream).
- Fixing the user's own v1 plugins.
- Rewriting the user's `opencode.json` into native v2 format. v2 reads v1 fields; we only touch
  our own `mcp` entries.
- No new Gemini calls (§6 of CLAUDE.md is unaffected).

## 4. Design

### 4.1 Connection (`brain/opencode-service.ts`, new; replaces most of `opencode-server.ts`)
- `connect()`:
  1. `findExecutable('opencode')`.
  2. `opencode --version`, with the leading `v` stripped. Below 2.0 → state `outdated` (§4.8).
  3. `Service.ensure({ version: v => major(v) >= 2 })` returns `{url, auth}`, then
     `OpenCode.make({ baseUrl: url, headers: Service.headers(endpoint) })`.
- **Re-discover on failure.** On 401, connection refused, or a `location.shutdown` event, call
  `ensure()` again: the service may have restarted on a new port with a new password. The
  `superviseEvents` backoff (2 s → 30 s) stays.
- **Yuri never stops the shared service.** It belongs to the user, as their own server did before.
- **Removed:**
  - spawning the server, the password file, `YURI_OPENCODE_INSTANCE`, the `lsof`/`ps` listener
    proof, and `/global/health` / `/global/dispose`;
  - the `opencode.port` config, `YURI_OPENCODE_PORT`, and the Settings port field. A port left in
    `config.json` is ignored and logged once.
- **One-off cleanup on the first v2 start:** stop the leftover v1 server recorded in
  `~/.yuri/opencode-server.json`. Only if it is proven ours (instance marker in its env, as
  today), then delete that file and the password file. Keep `opencode-leaks.ts` for exactly this
  sweep for one release, then delete it (my call).

### 4.2 Whose session is it?
- On a shared service `AGENT_WATCH_SKIP` cannot mark Yuri's sessions: the service may already be
  running without it. Instead every session Yuri creates gets
  `metadata: { yuri: { owner: 'yuri', kind: 'think'|'job'|'routine'|'bootstrap', jobId?, routineRunId? } }`.
- `isOwnSession(id)` checks, in order:
  1. the in-memory set;
  2. `metadata.yuri.owner === 'yuri'` from `session.created` or `session.get` (cached);
  3. an ancestor that is hers (subagent children, through `parentID`, as today).
- `opencode-own-sessions.json` stays as a cache (cap and 7 days unchanged). The 104 v1 ids are
  dropped, since they do not exist in v2.
- Everything else on the service is the user's ("foreign"), and that machinery already exists:
  `onForeignPermission`, `onForeignEvent`, `replyForeignPermission`, `promptForeignSession`.

### 4.3 Thinking and jobs (`opencode-brain.ts`)
| v1 call | v2 replacement |
|---|---|
| `session.create({query:{directory}})` | `session.create({location:{directory}, title, agent, model, metadata, permissions})` (§4.4) |
| `session.prompt` (blocking think) | `session.prompt({sessionID, text})`, then `session.wait({sessionID})` with the abort signal, then the last `SessionMessageAssistant` from `session.message.list` |
| `session.promptAsync` (jobs) | `session.prompt`; completion from `session.execution.succeeded|failed|interrupted` (polling `session.active()` as a backstop) |
| `session.abort` | `session.interrupt` |
| `session.status()` | `session.active()` plus `session.status` events |
| `session.messages` | `session.message.list` (cursor) |
| `session.diff` | `session.diff` (check its shape) |
| `config.providers()` | `model.list()` (`{providerID, id\|modelID, name, status, enabled}`) |
| `global.event` | `event.subscribe({signal})` |
| `GET /permission` catch-up | `permission.request.list()` |
| `POST /question/{id}/reply` | `session.form.reply` (shape to confirm, §5) |

- **Model ids.** `ai.thinker {providerID, modelID}` maps to `model:{providerID, id: modelID}`. The
  user's `opencode/nemotron-3.5-super-vl-free` exists in v2's list.
- **Provider renames.** `azure-cognitive-services` → `azure` and `google-vertex-anthropic` →
  `google-vertex` are rewritten once on load (my call: in `settings.ts`, logged).
- **Job progress** (`job-progress.ts`) is rewritten against the v2 message types. It keeps the
  same output (summary, tool lines, compaction detection, the grant-token redaction).
- **"Open in opencode"**: shown as `opencode -s <id>` in the session's folder. That works on the
  shared service with no attach and no password (replaces `attachCommand`).

### 4.4 Permission profiles (new, `brain/permission-profiles.ts`; pure and tested)
Every session Yuri creates carries explicit rules, last-match-wins, so safety never depends on
v2's defaults or on the user's config:

| profile | used for | rules (in order) |
|---|---|---|
| `readonly` | routines without allow mode, project bootstrap, think | `* * ask` · `read * allow` · `websearch * allow` · `webfetch * allow` · `edit * deny` · `shell * ask` · `external_directory * ask` · `read *.env* ask` |
| `default` | jobs (`dispatch_subagent`), think when it may act | `external_directory * ask` · `read *.env* ask` (everything else inherits the agent: v1-equivalent) |
| `routine-allow` | routines with `allowChanges` | `readonly`, but `edit`/`shell` stay **ask** (auto-approved `once` by the grant, as today) |

- `readonly` replaces relying on the `plan` agent. Routines and bootstrap still pass
  `agent: 'plan'`, but the rules carry the safety.
- **Always add `external_directory * ask`.** v2 allows it by default and v1 asked.
- **Mapping the new events.** `permissions.ts` maps v2 `permission.asked` into the existing
  `PermissionRequest`:
  - `action` → `kind`, mapped `shell→bash`, `edit→edit`, `subagent→task`, so the toast labels and
    the voice readback stay the same;
  - `resources` → `patterns`, `save` → `always`, `metadata` → `target`.
- **Replies.** `once|always|reject` → `decision`. The `aw-` / `yuri-` / opencode id routing in
  `handlePermissionReply` is unchanged.

### 4.5 The notch watches OpenCode with no plugin
- Every OpenCode session the user starts (TUI, `run`, desktop, web) lives on the same shared
  service. Yuri's one event subscription already sees them.
- `DaemonAgentWatch` takes foreign `session.*`, `permission.*` and `form.*` events and feeds the
  OpenCode adapter. Approval cards reply with `session.permission.reply`; questions with
  `session.form.reply`.
- This mirrors the v1 "foreign sessions on Yuri's shared server" path, now covering all of the
  user's sessions.
- **The plugin is retired.**
  - The OpenCode "Install watch" action becomes "Remove old plugin": it deletes
    `~/.config/opencode/plugins/agent-notch.js` (ours only, by marker; anything else is backed up
    as today).
  - The status reads `built-in` when a v2 service is connected.
- **Limit:** sessions started with `--standalone`, or with the shared service disabled
  (`opencode service set disabled true`), are invisible. The notch says so in its OpenCode row
  (my call: honest absence, not a plugin fallback).
- **Session details from the API.**
  - `agent-watch.ts`'s `parent_id`, the adapter's `model`/`time_updated`, transcripts and Recent
    all come from the API (`session.get`, `session.message.list`, `session.list({parentID:
    null})`).
  - `openReadonlyDb` and the OpenCode SQL are deleted.
  - Recent covers v2 sessions plus whatever v2 migrated. Unmigrated v1 history is not shown (my
    call: no SQL against the frozen v1 tables).
- **Voice-approval and notch rules are unchanged:** owner-only voice approval, single-use
  confirmations, `typeIntoITerm` gating.

### 4.6 Connectors (MCP) on a shared service
Without `mcp.add`, and with a server shared with the user, a per-directory `yuri` server would
leak Yuri's own consumer token into the user's sessions. My call:
- **Use one MCP entry, `yuri-notch`**, written by Reach into `~/.config/opencode/opencode.json` as
  today. It uses the per-agent `OpenCode (yours)` token, so every connected-tool write asks on
  screen and none is "Always".
- **Yuri's own jobs use the same entry.** **This is a deliberate small regression:** Yuri's
  non-routine jobs can no longer get "Always" for a connector write.
- **Conflict with routine allow mode (needs the user's decision).** Today a grant never applies to
  a "(yours)" consumer (`hub.ts` `runTool`: "Never for (yours)"). With one shared entry, allow
  mode would therefore ask on every write. Proposed: let a live grant stand in for the click for
  `OpenCode (yours)` too, still `once` and never `always`, and keep refusing it for
  `Claude Code (yours)`. This is safe enough because a grant is an unguessable per-run secret:
  - it appears only in that run's prompt;
  - it is redacted from Yuri's transcripts;
  - it is revoked on every terminal state.

  The cost: an agent in the user's own session that somehow learned a live grant could use it
  until the run ends.
- **Installing the entry becomes automatic.** Reach-for-OpenCode is installed when the thinker
  first connects (it is the only way Yuri's jobs get connectors). It is written in v1 field form,
  which v2 reads; `opencode.jsonc` is still refused as today.
- `consumers.ts` drops the opencode per-run config and `ensureYuriMcp`.
- If a later v2 exposes `mcp.add` with per-session scope, revisit (§7).

### 4.7 Desktop UI
- **The opencode web window** opens the service URL. Auth (verify, §5):
  - `server.pair()` → `/auth/connect/{code}` sets the cookie in the window's session;
  - the Basic-auth `login` handler stays only as a fallback;
  - the deep link `/<base64(dir)>/session/<id>` must be re-checked against the v2 web app.
- **Tools view:** the attach command is replaced by "Open in terminal: `opencode -s <id>`" and the
  service URL. The port setting is removed. The install link points to v2 docs.
- **Settings:** the model list comes from `model.list()` (~576 models); `SearchSelect` already
  handles that size.

### 4.8 States and errors
- **New `ThinkerStatus` state `outdated`:** "opencode 1.x found; Yuri needs opencode 2". It is
  shown like `not_installed`, with an "Update opencode" link, and is checked before each connect,
  so updating needs no restart.
- **Activity-log errors** (`{kind:'error', status:'failed'}`, de-duped):
  - the service failing to start (from `ensure`);
  - a 401 that persists after re-discovery;
  - the v1 server cleanup failing.

## 5. Spike before building (each is a few minutes on the real binary)
1. `session.form.*`: the form shape and its reply body (v1 `question.asked` with `answers[][]`).
2. `session.wait` behaviour with an abort signal, and the shape of `SessionMessageAssistant`
   (text, tool calls, error).
3. The web window: pairing flow, cookie, the session deep link.
4. Does v2 read `CLAUDE.md`? If not, `bootstrap.ts` and job prompts should say "read CLAUDE.md
   and AGENTS.md if present" (already partly true), and `session.instructions.entry.put` is the
   fallback.
5. `Service.ensure` with an existing service started by the user: does it reuse it untouched
   (version predicate satisfied, no `env` applied)?
6. The iTerm screen-state markers (`Ask anything…`, `· OpenCode`) against the v2 TUI.

## 6. Build order
1. **Connection + thinker** (§4.1–4.4): `@opencode/client@2.1.2` pinned exactly (bundled by
   esbuild, not external); permission profiles; the event mapping. Unblocks think, jobs and
   routines.
2. **Notch** (§4.5): foreign events into agent-watch, plugin retirement, API-based
   Recent/transcripts.
3. **Connectors** (§4.6) and **desktop UI** (§4.7–4.8).
4. **Cleanup:** delete v1 server code after one release; update CLAUDE.md ("The thinker
   (opencode)", the file map, Agent watch), README and TESTING docs.

## 7. Risks and open questions
- **Yuri's sessions appear in the user's opencode session list** (TUI, desktop app). Titles get a
  `Yuri · ` prefix (my call). The user can archive them; Yuri never deletes the user's sessions.
- **The user's config and plugins now apply to Yuri's runs** (their providers, MCP servers,
  agents, and v2 plugins once fixed). That was already true of v1's shared design except for
  plugins; `AGENT_WATCH_SKIP` no longer protects anything here.
- **A restart of the shared service** (an opencode update, or `service restart`) interrupts
  Yuri's running jobs. Jobs fail with "opencode restarted" as today; routines record a failed run.
- **The connector regression and the grant change in §4.6.** Alternative: Yuri's jobs prepend a
  session-bound token in their prompt. Rejected, because it puts a secret in the user-visible
  opencode transcript, which Yuri cannot redact.
- **Testing:**
  - unit tests for `permission-profiles`, the event mapping, the `--version` parse, the
    ownership predicate, and the v2 message → progress mapping;
  - the existing ~50 test files that mock v1 shapes are updated alongside the code they cover;
  - **a manual end-to-end check in the app**: think, a job, a routine with and without allow
    mode, an approval toast, and a user TUI session's approval in the notch.
