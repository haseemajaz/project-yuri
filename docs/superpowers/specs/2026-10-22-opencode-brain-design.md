# opencode as Yuri's brain — design

Date: 2026-10-22 · Status: **draft for review.** Decisions the user made are marked **(user)**;
decisions I made for the builder are marked **(my call)** and are for the user to check.

**Supersedes** the server choice in `2026-10-22-opencode-v2-migration-design.md` (which had Yuri
join the user's shared v2 service). That draft's verified v2 facts (§2 there) still hold and are
reused here; its §4.3 call-mapping table, §4.4 permission profiles and §4.5 notch-without-plugin
are carried over and adapted below.

## 1. Intent

Yuri is a voice-first companion. Today she has two brains glued together: the Gemini Live voice
model, and opencode (v1) used as a "thinker", plus a lot of Yuri-built machinery that opencode
now does natively — an MCP client and connector hub, two approval brokers, a job manager with
grant tokens, per-run agent configs, own-session bookkeeping.

The user wants **opencode v2 to be Yuri's engine for real work** — coding, life & work admin
(email, calendar, docs, chat), research & reports, and scheduled routines **(user)** — while
Yuri stays the voice, the presence and the memory of the user. Doing the v1→v2 port at the same
time, the goal is a smaller Yuri sitting on a solid, maintained engine.

**Why now:** opencode v1 is gone from the user's machine (v2.1.2 installed 2026-10-22), so
Yuri's thinker, jobs and routines are broken until the port lands. Porting onto v2 *as the brain*
costs little more than porting the v1 glue, and removes most of that glue.

### Success looks like **(user)**
1. **Works like today first.** Every current Yuri capability that touches opencode works on v2
   with no regression (think, jobs, routines incl. allow mode, approvals, connectors, the notch on
   the user's own opencode sessions, Recent/transcripts).
2. **Less Yuri code.** The duplicate machinery in §7 is deleted.
3. **New opencode features for free.** A skill, agent, MCP server or provider login the user adds
   to their opencode setup is usable by Yuri with no Yuri change.

### Anti-goals — a failure even if it technically works **(user)**
- **Voice gets slower.** A simple spoken reply must not wait on opencode. Time-to-first-word for
  turns that do not call a tool is unchanged; `think` still answers "on it" immediately.
- **More approval nagging.** No more on-screen approvals than today for the same work.
- **Yuri feels less like Yuri.** Her personality, her memory of the user and her proactivity stay
  hers; opencode is the hands, not the face.

### Non-goals
- Local voice models and the Gemini free-tier quota (deferred by the user).
- Supporting opencode v1 alongside v2.
- Making opencode the conversational layer. The Live model keeps the conversation **(user)**.
- Scheduling inside opencode: v2 has none (verified: no scheduler/cron in docs or config).

## 2. Decisions the user made
| Topic | Decision |
|---|---|
| Who talks | Gemini Live keeps the conversation and hands real work to opencode, which reports back. |
| Which opencode | **Yuri pins her own exact version**, separate from the user's install, so the user's upgrades cannot break her. |
| Which server | **Yuri runs her own private opencode server.** The user's terminal sessions stay on their own v2 background service. |
| Which setup | Yuri's server **shares the user's opencode setup**: `~/.config/opencode` providers, accounts, skills, agents, MCP. One place to set things up. |
| Connectors | First answer was "move into opencode, manage from Yuri". After the follow-ups below, the user chose: **opencode reaches every connector through Yuri's hub** as one MCP server. Each connector is signed in and connected once, and managed from Integrations. |
| Voice connector reads | **Keep a fast direct path**: the voice model calls the hub directly, as fast as today. |
| Claude Code and connectors | **Keep**: Claude Code jobs keep connector access through Yuri, with today's write approvals. |
| Logins | **Share one database**: Yuri's server uses the user's opencode DB (`OPENCODE_DB`), provided spike S1 shows it is safe. Yuri's sessions then appear in the user's opencode session list. |
| Stopgap | **None**: build v2 directly. The thinker, jobs and routines stay down until the switch lands. |
| Workers | Claude Code / agy / Hermes are used **only when the user names one** ("use Claude Code for this"). Otherwise opencode does the work itself. |
| Routines | **Yuri keeps scheduling** (catch-up, delivery, allow mode); each run is an opencode session. |
| Memory | opencode gets **memory tools** (search/save memories, people, notes) through Yuri's plugin, plus a short brief per task. |
| Visibility | Progress in Yuri's app (dashboard/notch), **open in the user's terminal**, and spoken updates (started / needs you / done). |
| Rollout | **One big switch** on a branch; Yuri stays on old code until it's done. |

## 3. The shape

```
 ┌───────────────────────────── Yuri (Electron + daemon) ─────────────────────────────┐
 │  Gemini Live voice · engagement · speaker ID · screen · UI · notch · Mochi          │
 │  Memory (SQLite, vault, people, projects) · Routines scheduler · Integrations UI    │
 │  Keychain secrets + sign-in · Approval cards · Job/progress view                    │
 │                                                                                     │
 │        BrainClient (@opencode/client, pinned)        WatchClient (@opencode/client) │
 └──────────────┬───────────────────────────────────────────────────┬─────────────────┘
                │ Basic auth, loopback                              │ Service.discover (never starts)
                ▼                                                   ▼
 ┌──────────── Yuri's private opencode server ────────┐   ┌── user's v2 background service ──┐
 │ pinned binary · own data/state dir                 │   │ the user's TUI/desktop sessions   │
 │ reads ~/.config/opencode (shared setup)            │   │ (notch watches + answers them)    │
 │ shares the user's opencode.db (OPENCODE_DB)        │   └───────────────────────────────────┘
 │ MCP "yuri" → Yuri's loopback endpoint → hub        │
 │ + yuri plugin (only here):                         │
 │   memory/notes tools · notify/ask · delegate tools │
 │   execute.before hook (stamps session on yuri MCP) │
 │   permission evaluate hook (routine grants)        │
 │   context hook (Yuri brief)                        │
 └────────────────────────────────────────────────────┘
   Voice model and Claude Code jobs reach the hub directly, as today.
        │ delegate tools (only when named)
        ▼
   Claude Code `claude --print …` · agy `agy -p …`   (run by Yuri's job manager)
```

Two seams only: **BrainClient** (Yuri → her server) and the **`yuri` opencode plugin** (her
server → Yuri, over loopback). Everything Yuri-specific that opencode needs goes through the
plugin; everything opencode-specific Yuri needs goes through BrainClient.

## 4. Parts

### 4.1 The pinned binary and the private server (`brain/opencode-runtime.ts`, new; replaces `opencode-server.ts`, `opencode-leaks.ts`)
- **Version.** One constant, `OPENCODE_VERSION = '2.1.2'`, used for both the binary and
  `@opencode/client` (pinned exactly; the API is labelled experimental, so client and server must
  match). At startup Yuri checks `GET /api/info` `version` equals it; a mismatch is a hard error
  surfaced in the activity log.
- **Getting the binary (my call).** Downloaded on first use into
  `~/.yuri/opencode/<version>/opencode` from the official release artifact, checksum-verified,
  like the speaker model is fetched into `~/.yuri/models` — not bundled in the DMG. The user's own
  `opencode` on PATH is never used for the brain. `OPENCODE_DISABLE_AUTOUPDATE=1` in its env.
  This reverses CLAUDE.md's "Yuri never bundles or auto-installs opencode" (the user chose a
  pinned copy); CLAUDE.md is updated in the same change.
- **Spawning.** `opencode serve --hostname 127.0.0.1 --port <port>` with a persistent random
  `OPENCODE_PASSWORD` (given to the child env only, as today), and isolated runtime dirs:
  `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` → under `~/.yuri/opencode-home/`. The
  config dir is **not** isolated, so it reads the user's `~/.config/opencode` (verified: an
  isolated-data server still watches the user's config dir).
- **Lifecycle.** Started by the daemon; reused across daemon restarts when its recorded pid is
  alive, ours (instance marker, as today) and answering `/api/info` with the pinned version;
  otherwise stopped and restarted. Unlike today it is **stopped on daemon shutdown** (my call: it
  is private now, nobody else uses it). Port 4196 by default as today, moving to a free port when
  taken.
- **Health** is `/api/info` (there is no health route; v1 routes answer 200 HTML, so never test
  for status alone).
- **Events.** `event.subscribe()` has no replay and no reconnect. Keep `superviseEvents`
  (resubscribe with 2 s → 30 s backoff) and on every resubscribe reconcile: pending
  `permission.request.list`, pending forms, and the state of running sessions.

### 4.2 Sharing the user's setup — one database (user; spike S1 must prove it safe)
Config files are shared automatically, but **v2 keeps provider/integration credentials in the
`credential` table of its database**, not in config. A server with its own data dir sees none of
the user's logins (verified: `connections: []`). Antigravity accounts are a config-dir file and are
shared already.
- **Decision (user):** Yuri's server sets `OPENCODE_DB` to the user's database
  (`~/.local/share/opencode/opencode.db`). State and cache dirs stay isolated (§4.1). Logins,
  saved project permissions ("always") and sessions are shared with the user's service.
- **Consequences, accepted:**
  - Yuri's sessions appear in the user's opencode session list. Titles get a `Yuri · ` prefix, and
    finished **think** sessions are archived (my call: they are short and noisy). Jobs and routine
    runs stay unarchived so the user can open them.
  - The user's saved "always" permissions apply to Yuri's work too. That means fewer prompts, which
    fits the anti-goal. Session profiles (§4.4) still deny what must be denied: a saved allow
    never overrides a configured deny.
- **Version risk this reintroduces.** If the user upgrades opencode, the newer binary may migrate
  the shared database schema past what Yuri's pinned binary understands. The pin then protects the
  API but not the data. S1 must check what an older binary does with a newer schema. On a schema
  mismatch, Yuri's server will not start. Yuri shows `version_mismatch` ("your opencode is newer
  than Yuri's; Yuri needs an update"), and the fix is bumping `OPENCODE_VERSION` (§4.1).
- **If S1 shows sharing is unsafe** (corruption, locking, migrations fighting), stop and bring it
  back to the user. The fallbacks they were offered were copying logins over (secrets in two
  plaintext DBs) or logging in separately.

### 4.3 BrainClient — thinking and jobs (`brain/opencode-brain.ts`, rewritten against v2)
Use the call mapping from the migration draft §4.3 (`session.create({location, title, agent,
model, metadata, permissions})`, `session.prompt` + `session.wait`, `session.interrupt`,
`session.message.list`, `model.list`, `event.subscribe`, `permission.request.list`,
`session.permission.reply`, `session.form.reply`).
- **Ownership.** Every session Yuri creates carries `metadata.yuri = {owner:'yuri', kind:
  'think'|'job'|'routine'|'bootstrap', jobId?, routineRunId?, workers?}`. The database is shared,
  so "on Yuri's server" no longer means "hers". `isOwnSession` checks the in-memory set, then
  `metadata.yuri.owner`, then a parent that is hers (subagents). The WatchClient (§4.10) uses the
  same test to leave Yuri's sessions out of the notch. `own-sessions.ts` and
  `opencode-own-sessions.json` are deleted, and the 104 v1 ids are dropped.
- **think** keeps today's contract: immediate `{thinking:true}` to the voice, background run,
  result through the speech gate. The blocking `session.prompt` + idle-cap + model fallback
  logic is kept on top of `prompt`+`wait`. The `opencode run` CLI fallback is deleted (the server
  is ours; if it is down, think fails with the existing canned line).
- **Latency (anti-goal).** The server is warmed at daemon start (as today). Each think still gets
  a fresh session (my call: keeps context clean; revisit if the trial shows session creation is
  slow). Measure in the spike: create+prompt+first token for a trivial think.
- **Jobs** (`dispatch_subagent` with agent `opencode`) keep the job manager, the git snapshot,
  `~/.yuri/jobs` logs, progress streaming (`job-progress.ts` rewritten for v2 message types;
  driven by `session.text.*` / `session.tool.*` events with `message.list` as backstop) and
  `finishJob` (changed files, work log, project log, spoken announcement, notification).
- **Questions from Yuri's own sessions** (v2 "forms") are new: today they are silently dropped
  for her own sessions. They become an on-screen card and a spoken "it needs you" (visibility
  decision), answered with `session.form.reply`.
- **Open in terminal.** Each job/think row offers "Open in terminal": `OPENCODE_PASSWORD=… opencode
  --server <url> -s <id>` run with the **pinned** binary in an iTerm tab (through the existing
  `iterm.ts openTab`; the password through a 0600 file read into env, never argv). This replaces
  `attachCommand`.

### 4.4 Permissions and approvals
**One approval path.** Every approval for Yuri's opencode work is an opencode `permission.asked`
on her server, shown as Yuri's existing `permission_request` card, answered with
`session.permission.reply`. Approvals never appear in opencode's own UI.
- **Profiles** (from the migration draft §4.4, kept): every session Yuri creates carries explicit
  session rules (`readonly`, `default`, `routine-allow`), so safety never rests on v2's defaults or
  the user's config. **`plan` is not read-only in v2** (shell allowed); `readonly` denies `edit`,
  asks `shell`. `external_directory * ask` is always added (v2 allows it by default; v1 asked).
- **Connector writes** keep today's policy and broker. The hub decides `free` / `ask` (tool modes,
  manifest globs, `readOnlyHint`). An `ask` raises a `yuri-conn-` card through `connectorApprovals`,
  and "Always" persists as `toolModes[tool]='free'`. That is the one connector approval path for
  every consumer: voice, Claude Code and opencode. opencode is configured to **allow** the `yuri`
  MCP's tools without asking (spike S3 names the permission action and resource). Otherwise every
  connector call would ask twice.
- **Routine allow mode** keeps every rule in CLAUDE.md "Routines": once only, never always, logged
  `auto-approved` with the run id, recorded on the grant, and "## Changes Yuri approved
  automatically" appended. What changes is the mechanism: the grant is bound to the **session
  id**, which Yuri knows because she created the session.
  - **opencode permissions** (edit, shell): the plugin's evaluate hook asks the daemon whether the
    session is under a live grant. If so, it sets `allow`, and the daemon logs and records the
    approval.
  - **Connector writes:** the plugin's `tool.hook('execute.before')` stamps the calling session id
    into every `yuri` MCP call's arguments as `yuri_session`. It overwrites anything the model
    wrote there, so the model cannot forge it (spike S8). The endpoint takes it out, as `takeGrant`
    does today, and the hub checks the grant by session.
  - **The `yuri_grant` token in prompts is deleted**, so no secret appears in transcripts any more.
- **Nagging (anti-goal).** Per kind of work, the number of on-screen approvals must not exceed
  today's. Covered by the parity checklist (§8).
- `handlePermissionReply` routing order stays `aw-` → `yuri-` (both brokers, including
  `yuri-conn-`) → opencode. The opencode branch replies on Yuri's server with
  `session.permission.reply`.

### 4.5 The `yuri` opencode plugin (`packages/opencode-plugin`, new)
A v2 server plugin (`export default {id:'yuri', setup(ctx)}`), loaded **only by Yuri's server**
(spike S2: `OPENCODE_CONFIG_CONTENT` adding `plugins:[<path>]` for her server alone; fallback: a
file in the user's plugins dir that no-ops unless `YURI_BRAIN=1` is in its env, the same idea as
`AGENT_WATCH_SKIP`). It talks to the daemon over the existing loopback endpoint with its bearer
token (endpoint slimmed to the plugin's needs, §4.7). Contents:
- **Context hook** (`session.hook('context')`): a short Yuri brief — who the user is, the
  preferences recall already gathers, the active project brief, "you work for Yuri; report
  results plainly so she can say them". This is how opencode work stays "Yuri's" (anti-goal 3).
- **Memory tools** (decision: memory tools): `yuri_recall` (semantic memory + preferences),
  `yuri_remember` (through `saveMemoryFor`, keeping the schedule-request refusal), `yuri_person`
  (look up a person), `yuri_notes_search` / `yuri_note_read` / `yuri_note_update` (vault and
  project notes). Exact list is the builder's, from the stores surveyed (persistent store, recall,
  VaultService, ProjectMemory).
- **Reach tools** moved from the endpoint: `yuri_notify`, `yuri_ask_user` (keeping `ReachLimiter`
  caps and the untrusted-quoted-data rules).
- **Delegate tools** (§4.8).
- **Permission evaluate hook** (routine grants, §4.4).
- **`execute.before` hook** (stamps `yuri_session` on `yuri` MCP calls, §4.4).

The `yuri` MCP server entry itself (loopback URL plus bearer) goes into Yuri's server config only,
by the same mechanism as the plugin (S2). It does not go in the user's `opencode.json`.

### 4.6 Connectors: one hub, three consumers (user)
**Yuri's connector hub stays the single owner of connections, sign-in, Keychain tokens, tool
modes and write approvals.** opencode, the voice model and Claude Code jobs all reach it.
- **opencode** gets one MCP server, `yuri`, pointing at the loopback endpoint with the `opencode`
  consumer bearer. It is in Yuri's server config only (S2) and set once, not per directory: v1's
  `ensureYuriMcp` / `client.mcp.add` is deleted. opencode sees `find_connected_tools`,
  `use_connected_tool` and the hub's tools directly, as the endpoint serves them today.
- **Voice** keeps calling `findConnectedTools` / `useConnectedTool` directly (user: fast path).
- **Claude Code jobs** keep their per-run `--mcp-config` (`consumers.ts claudeMcpArgs`) (user).
- **Each connector is connected once**, by the hub. Tokens stay in the Keychain and never reach
  opencode's database.
- **Unchanged:** the catalog and manifests (`@yuri/connectors`), `packages/mcp-client`, the
  Keychain secret store, OAuth/PKCE sign-in and refresh, the logo cache, the Integrations page and
  its WS messages.
- **Deleted:** `ensureYuriMcp` and the opencode per-run consumer config. The legacy Settings
  `mcp/server-manager.ts` (`mcp:<server>` tools) and `migrate-mcp.ts` are deleted too if the
  builder confirms every Settings server was already migrated to a custom connector. Otherwise
  they stay (builder's call).
- **The user's own MCP servers** in `~/.config/opencode` are available to Yuri's opencode work
  automatically (success criterion 3). They are not shown as connectors (my call).
- **Why not let opencode own MCP and its auth (considered, rejected 2026-10-22).** In v2.1.2,
  nothing outside a session can call an MCP tool (`McpApi` has only list, add, remove, connect,
  disconnect and resource), and plugins can only edit MCP config. MCP OAuth also has no API route.
  That would break the fast voice path and Claude Code's connectors, move sign-in out of
  Integrations, and put tokens as plain text in the shared DB. **Revisit when** opencode exposes
  calling a tool from a client or plugin, and starting MCP sign-in over the API.

### 4.7 The loopback endpoint (`connectors/endpoint.ts`, slimmed)
This is the one door into the daemon from opencode and from the agents. It serves:
- the `yuri` MCP for opencode and Claude Code (connector tools, as today);
- the `yuri` plugin's calls: memory, reach, the grant check, delegate;
- the agy approval bridge (`/agy/approve`);
- "Reach Yuri" for the user's own agents, unchanged.

**The grant check** reads `yuri_session` (stamped by the plugin) in place of `yuri_grant`. The
`yuri_grant` path is kept only if a non-opencode consumer still needs it (builder checks Claude
Code jobs; routines run only on opencode today).

### 4.8 Workers: Claude Code and agy (only when named)
- **From voice:** "use Claude Code to …" keeps today's path: `dispatch_subagent` with agent
  `claude` / `antigravity` → job manager (headless `claude --print … --output-format stream-json`,
  `agy -p … --output-format stream-json`), snapshots, logs, progress, announcements.
- **From inside opencode work:** the plugin offers `yuri_delegate` (worker, task, directory),
  which calls the job manager through the endpoint and waits for the result. It is **refused
  unless the session's `metadata.yuri.workers` includes that worker**, set only when the user named
  it for this task. Tool description says the same.
- **Hermes is not a worker**: it has no headless mode (only one-shot `-z`/`chat -q`). It stays a
  notch-managed agent.
- **ACP is not used**: `opencode acp` only makes opencode an ACP agent; it cannot drive other
  agents.

### 4.9 Routines
Scheduler, catch-up, queueing (2 at once), 10-min cap, delivery, memory guard, WS contract are
unchanged. A run creates an opencode session with `metadata.yuri.kind='routine'` and the
`readonly` or `routine-allow` profile; the grant is the session id (§4.4). `output.ts` loses the
`yuri_grant` instructions.

### 4.10 The notch on the user's own opencode sessions (from migration draft §4.5, adapted)
- A second client, **WatchClient**, connects to the **user's** background service with
  `Service.discover({version: v => major(v) >= 2})` — it **never starts** the user's service. When
  it is not running, the notch's OpenCode row says so.
- It subscribes to that service's events and feeds `DaemonAgentWatch`: `session.*` rows,
  `permission.asked` → `aw-` approval cards answered with `session.permission.reply`, `form.*` →
  agent questions answered with `session.form.reply`.
- **Version policy (my call).** The user upgrades their own service freely, so it may be newer
  than the pinned client. The WatchClient accepts any 2.x. If a call or event fails to parse,
  it falls back for that feature, and the notch's OpenCode row says "OpenCode <version> isn't
  fully supported yet — update Yuri". It never breaks the rest of the notch. Bumping
  `OPENCODE_VERSION` moves both clients and Yuri's binary together.
- **Yuri's own sessions are left out.** The database is shared, so Yuri's sessions are filtered
  out by `metadata.yuri.owner` (§4.3) and do not show up as "the user's" in the notch or Recent.
- **No plugin needed.** The OpenCode watch install becomes "Remove old plugin" (deletes our v1
  `agent-notch.js`, now parked in `~/.config/opencode/plugins-v1-disabled/`). Sessions started with
  `--standalone` are invisible; the row says so.
- Recent and transcripts read the user's v2 sessions through WatchClient (`session.list`,
  `message.list`); `openReadonlyDb` and the OpenCode SQL are deleted.
- Owner-only voice approval, single-use confirmations, `typeIntoITerm` gating: unchanged.
- Sending into a user session (`agent_action send` for opencode) uses `session.prompt` on the
  user's service instead of `promptForeignSession`.

### 4.11 Visibility (user)
- **Progress in the app:** job rows and the notch show live steps from `session.text.*` /
  `session.tool.*` events (same `job_output` messages).
- **Open in terminal:** §4.3.
- **Spoken updates:** started (existing job start announcement), needs you (new: a permission or
  form on her own session — today only permissions speak), done (existing). Through the speech gate,
  never mid-turn.

### 4.12 Desktop UI
- Thinker status gets `downloading` (first fetch of the pinned binary) and `version_mismatch`;
  `not_installed` for opencode no longer applies to the brain (Yuri fetches it).
- Tools view: "Open in terminal" replaces the attach command; port field kept only if the default
  port is taken; the model list comes from `model.list()`.
- Integrations page: unchanged layout; status now reflects opencode's MCP status.
- The opencode web window opens Yuri's server URL; auth via `server.pair()` → `/auth/connect/{code}`
  cookie (spike S5), Basic-auth login handler as fallback.

## 5. Errors and states
Activity-log errors (`{kind:'error', status:'failed'}`, de-duped): binary download/checksum
failure, version mismatch (including a shared-DB schema newer than the pin, §4.2), server failing
to start, the `yuri` MCP not connected in opencode, plugin failing to load (read from `GET /api/plugin`
after start — a failed `yuri` plugin is a hard error: no memory tools, no approvals policy).

## 6. Spikes (before building; each on the real 2.1.2 binary, throwaway)
- **S1 Shared database:**
  - Can Yuri's pinned server and the user's service both use one `opencode.db` at the same time,
    with no locking errors and no lost writes?
  - What does the pinned binary do when the schema is newer than it knows? Simulate this with a
    copy of the DB migrated by a newer build, if one is available; otherwise read the migration code
    or behaviour.
  - Do logins made in one server show up in the other?
  - **Never run this against the user's real DB.** Use a copy.
- **S2 Config only on Yuri's server:** does `OPENCODE_CONFIG_CONTENT` (undocumented) add a plugin
  and an MCP entry for one server without touching the user's? If not, use the env-gated fallback.
  The MCP entry then needs a no-op equivalent, such as a `disabled` entry that Yuri's server
  `mcp.connect`s at runtime.
- **S3 MCP permissions:** how a `yuri` MCP tool call appears in v2 permissions (action and
  resource names), so Yuri's server can allow them without asking.
- **S4 Think latency:** session create + prompt + first `session.text.delta` for a trivial task,
  versus today's v1 numbers.
- **S5 Forms and web auth:** form shape and `session.form.reply` body; web window pairing cookie
  and session deep link.
- **S6 Evaluate hook:** can it reach the daemon (async fetch) within the hook without stalling the
  agent loop; does it see MCP tool calls.
- **S7 Pinned download:** exact release artifact URL and checksum source for 2.1.2 on darwin-arm64.
- **S8 Session stamp:** does `tool.hook('execute.before')` see MCP tool calls with the session id,
  and can it rewrite their arguments before they reach the MCP server?

### Spike results (2026-10-22): amendments to this design
Full findings are in `2026-10-22-opencode-brain-spikes.md`.
- **§4.2 shared DB.** Concurrent use of the shared DB is safe, with two exceptions:
  - 2.1.2 runs **silently** on a newer schema, so Yuri checks the `migration` table herself before
    starting.
  - The user's `serve --service` resumes suspended top-level sessions, so it would run a Yuri job a
    second time. To avoid that, every Yuri session is a **child of one never-prompted Yuri root
    session**.
- **§4.3 think.** v2 sends no events for 20–40 s before a free model's first chunk. So the v1 idle
  cap counts only after the first step starts. Completion comes from `session.execution.*`
  events, not `wait`.
- **§4.4 MCP calls.** An MCP call shows up as permission action `yuri_<tool>`, and the rule
  `yuri_*` allows it. opencode stamps `_meta["ai.opencode/sessionID"]` on every MCP call, and the
  endpoint reads that first. A plain `reject` ends the whole run.
- **§4.1 pinned download.** The artifact is the npm tarball `@opencode/cli-darwin-<arch>@2.1.2`.
  v2 has no GitHub release.
- **§4.6 connectors.** The user's `yuri-notch` entry is disabled inside Yuri's server.

## 7. What gets deleted (success criterion 2)
Approximate, from the survey (non-test lines):
The connector hub, `mcp-client` and `connectorApprovals` **stay** (user: one hub, three
consumers). What goes:
- `ensureYuriMcp` and the opencode per-run consumer config. `mcp/server-manager.ts` (299) and
  `migrate-mcp.ts` (249) go too if the migration of Settings servers is complete.
- The `yuri_grant` prompt token and its instructions in `output.ts`. The grant moves to the
  session id.
- Yuri's own opencode auto-approval plumbing on the event stream (`handlePermissionAsked`'s grant
  branch moves into the plugin's evaluate hook).
- `opencode-server.ts` spawning/proof/leak sweep (`opencode-leaks.ts` 147 after one release),
  `own-sessions.ts`, the think CLI fallback, v1 raw routes.
- agent-watch: the opencode plugin writer (`opencode-plugin.ts`), OpenCode SQL readers.

## 8. Testing and the switch
- **Unit tests** (vitest, next to source): permission profiles, v2 event → `PermissionRequest`
  mapping, form mapping, version check, binary path/checksum logic, grant-by-session evaluation,
  tool-mode evaluation, v2 message → job progress, plugin tool handlers against a fake endpoint.
  The ~50 test files mocking v1 shapes are updated with the code they cover.
- **Integration test** against the real pinned binary in a temp home (like the research probe):
  start server, plugin loads, create session, run a prompt with a mocked/free model, permission
  round-trip, form round-trip.
- **Parity checklist** (manual, in the running app, before the switch): think; a job; open in
  terminal; a routine read-only and with allow mode (count approvals vs today); a connector read
  (no prompt) and write (one prompt); "always" on a connector; a memory save from opencode; a
  question from Yuri's own session spoken and answered; Claude Code named by voice; delegate
  refused when not named; the notch approving a user TUI session; Recent; daemon restart mid-job.
- **The switch (user: one big switch):** all of it lands on one branch; `typecheck → test →
  build` for every package, the packaged app tested from outside the repo (CLAUDE.md §5), the
  parity checklist passed, then merged. CLAUDE.md sections "The thinker (opencode)", "Routines",
  "Integrations", "Agent watch", the file map and §4 contract are rewritten in the same branch.

## 9. Open questions
- **If S1 shows the shared database is unsafe**, go back to the user (§4.2).
- Fresh session per think vs reuse (builder): decided by S4.

## 10. Calls I made (for the user to check)
- Pinned binary downloaded on first use, not bundled. Yuri's server is stopped on daemon shutdown.
- Think sessions get a `Yuri · ` title prefix and are archived when done. Jobs and routines stay
  visible.
- The grant becomes the session id: the plugin stamps it on `yuri` MCP calls and checks it in the
  evaluate hook. No secrets in prompts.
- opencode allows the `yuri` MCP's tools without its own prompt. The hub's approval is the only
  one.
- The WatchClient accepts any 2.x of the user's service and degrades per feature with a notch
  message.
- Questions from Yuri's own sessions become cards plus speech (new behaviour).
- Hermes is not a worker. ACP is not used.
- The user's own MCP servers are not listed on the Integrations page.
