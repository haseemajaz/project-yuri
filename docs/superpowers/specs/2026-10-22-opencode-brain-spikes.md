# opencode brain: spike findings (Task 0, S1–S8)

Date: 2026-10-22. Binary: `/Users/ankur/.opencode/bin/opencode` (`opencode v2.1.2`, sha256
`b6dc81ec…215d0c`, identical to the official npm artifact, see S7). The spikes ran against a
consistent copy of the user's DB (`sqlite3 -readonly … ".backup"`). Every spike server had its own
`XDG_DATA_HOME`/`XDG_STATE_HOME`/`XDG_CACHE_HOME`, a random `OPENCODE_PASSWORD` and
`OPENCODE_DB=<copy>`. The user's service and DB were never written, the servers and stub are
stopped, and the copy is deleted. The model was `opencode/deepseek-v4.1-flash-free`, about 45
prompts in total. The OpenAPI document is served at `GET /openapi.json` (not under `/api`).

Fixtures: `apps/daemon/src/brain/__fixtures__/v2/*.json`. Each is `{_note, _source, value}`.

---

## S1: shared database. Verdict: **safe-with-caveats**

**Concurrency: no problem found.**
- Two plain `serve` processes shared one DB copy.
- Each ran 40× `session.create` → `PATCH` (title) → `message.list` concurrently, plus 5 concurrent
  real prompts each.
- Result: 0 errors, 0 `SQLITE_BUSY`/"locked" in either log, 80/80 rows present with updated titles,
  and `pragma quick_check` = ok.
- Each server read the other's sessions and finished transcripts immediately.
- The binary opens the DB with `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000`.

**Logins are shared immediately.**
- `POST /api/integration/302ai/connect/key {key, label}` on A, with a dummy key, returned 204.
- B then listed the credential at once (`GET /api/credential`, `GET /api/integration/302ai`
  `connections[]`), and its `model.list` gained the 302ai models with no restart.
- Removed with `DELETE /api/credential/{id}`.
- Note: `GET /api/credential` returns **`value` (the secret) in plain text**. Never log that
  response.

**Newer schema: an older binary does NOT refuse it.**
- The migration runner (read from the binary) loads `SELECT id FROM migration` and runs each
  *known* migration that is missing. Ids it does not know are ignored. There is no version or
  "newer than me" check.
- Simulated: I inserted `20270101000000_future_from_newer_binary` and added a NOT NULL column with
  a default to `session_v2`. A fresh 2.1.2 server then started and created and listed sessions
  normally.
- So the spec §4.2 line "On a schema mismatch, Yuri's server will not start" is **false by
  default**. Yuri must enforce it herself:
  - Before spawning, read the `migration` table read-only and refuse with `version_mismatch` if any
    id is not in the pinned binary's known set.
  - 2.1.2 knows 50 ids; the newest is `20261010180456_project_time_archived`.
  - Simplest form: refuse if `max(id) > '20261010180456_project_time_archived'`.
  - The user's DB has exactly these 50 today.
- A server refuses only when the DB "is not empty and has no session table".

**Caveat 1: the user's service resumes Yuri's running sessions (double execution). CONFIRMED.**
- `serve --service` (how the user's background service runs) calls `resumeSuspendedSessions` when
  it starts listening.
- That resumes every **top-level** session (`parent_id IS NULL`) whose `session_v2.time_suspended`
  is set (the execution "claim", set while a run is live) and that is not active *in that process*.
- Plain `serve` (Yuri's) never does this. Tested: a third plain server and a post-crash plain
  server resumed nothing.
- Repro: A (plain) was running `sleep 45` in session X. Starting a `--service` server on the same
  DB → within 1 s it reported X as `running` too. Both loops wrote into X: 13 extra tool calls,
  `synthetic`/`system` messages, a confused transcript.
- After a crash (A was `kill -9`ed), a later `--service` start resumed the orphan (resume_attempts
  0→1).
- When it hits: any start of the user's service (login, upgrade, `opencode service restart`, or a
  CLI auto-starting it) while Yuri has a run in flight, or after Yuri crashed mid-run. A resumed
  Yuri session then runs in the user's service: without Yuri's plugin, grants or approval cards,
  and its approvals show in the user's UI.
- **Mitigation, verified:** create every Yuri session as a **child** of a Yuri root session
  (`session.create({parentID: <root>, …})`, where the root never gets a prompt).
  - A `--service` start during a live child run did not touch it; the run finished cleanly with one
    tool call.
  - `listSuspended` filters `parent_id IS NULL`; child claims are only touched through the parent's
    subagent background records, which a never-prompted root has none of.
  - Costs: Yuri's sessions nest under one root in the user's lists (`session.list` has `parentID`).
    `isOwnSession`'s "parent is hers" rule (spec §4.3) covers it.
  - Alternative: accept the risk. Builder/user call.
- Also: on a crash, the in-progress assistant message is not persisted. Only the user message
  survived.

**Caveat 2: events and activity are per process.**
- B's `/api/event` carried zero events for sessions running on A.
- `GET /api/session/active` lists only the asking process's runs.
- So Yuri's server sees only her own sessions, and the notch (§4.10) must subscribe to the user's
  service to see theirs.

**Caveat 3: saved "always" permissions** are DB rows per `projectID` (`GET /api/permission/saved`),
so they are shared as the spec says. The user has 0 today.

## S2: config only on Yuri's server. Verdict: **works; merges, does not replace**

- Started with the brief's exact value:
  `OPENCODE_CONFIG_CONTENT='{"plugins":[{"package":"<abs dir>","options":{"x":1}}],"mcp":{"servers":{"probe":{"type":"remote","url":"http://127.0.0.1:9/mcp"}}}}'`.
- It is loaded as a virtual config document (`source:"OPENCODE_CONFIG_CONTENT"`) layered on the
  user's files. `~/.config/opencode` is still read and watched.
- `GET /api/plugin`: the hello plugin is `{id:"yuri-spike-hello", source:{type:"local",
  path:"<dir>/index.js"}, features:{server:true}, state:{status:"active"}}`. `ctx.options` =
  `{x:1}`.
- The user's `opencode-antigravity-auth@2.1.0` (from their `plugins` array) and `superpowers`
  (plugins dir) are still loaded. So the `plugins` arrays **concatenate**.
- `GET /api/mcp` = the user's `chrome-devtools`, `composio`, `rea`, `yuri-notch` + `probe`
  (`failed`) and, in the second run, `echo` (`connected`). So `mcp.servers` **merges**.
- The user's service (read-only GET): plugins `[superpowers, opencode-antigravity-auth]`, MCP the
  user's 4 only. Neither hello nor probe appears.
- The plugin package dir is watched (hot reload). A local package dir with `package.json`
  (`"type":"module"`, `exports`) + `index.js` exporting `default {id, setup}` is enough.
- Gotchas:
  - The first request after a fresh start can return **503 `{"_tag":"ServiceUnavailableError",
    "message":"Location plugins did not finish activating","service":"plugin"}`**. Readiness must
    retry this, and plugin/MCP lists can be briefly empty.
  - The default location is the **server process's cwd**. Spawn from a fixed dir (e.g. `~`), or
    always pass `location`.
  - The user's config contains `yuri-notch` (`http://127.0.0.1:4198/mcp`, Yuri's own loopback
    endpoint with the user's bearer). Yuri's server will load it too, next to the new `yuri` entry,
    which duplicates the connector tools. Consider overriding it in the content (e.g. a disabled
    entry of the same name; not tested).
  - The user's `superpowers` plugin and skills load into Yuri's sessions: ~11k input tokens of
    system prompt, and the model sometimes calls the skill tool even for "say ok".

Fixture: `mcp-list.json`.

## S3: MCP permissions. Verdict: **action = `<server>_<tool>`, resources `["*"]`**

- MCP tools are not given to the model directly. The model gets one codemode tool **`execute`**
  (`{code}`), and the code calls `tools.<server>.<tool>(args)`. Model-visible tools seen in
  `session.hook('context')`: edit, glob, grep, question, read, shell, skill, subagent, webfetch,
  websearch, write, execute.
- `execute` itself asked nothing under `*:* ask`. The nested MCP call asked: `permission.asked`
  `data = {id:"per_…", sessionID, action:"echo_echo", resources:["*"], save:["*"],
  metadata:{input:{…args}}, source:{type:"tool", messageID, id}}`.
- The session rule `{action:"echo_*", resource:"*", effect:"allow"}` after `{*:* ask}` let the
  call through with no ask (last match wins, glob on the action works).
- For Yuri: `{action:"yuri_*", resource:"*", effect:"allow"}`. Note this also matches any plugin
  tool named `yuri_*`, which is fine (all hers).

Fixtures: `permission-asked-mcp.json`, `permission-asked-shell.json` (`action:"shell",
resources:["echo hi"], save:["echo *"]`), `permission-asked-edit.json` (`action:"edit",
resources:["note.txt"], metadata.files[{file,patch,status,additions,deletions}]`),
`permission-replied.json` (`data:{sessionID, requestID, reply}`).
- A plain `reject` ends the run: `session.tool.failed` → `session.step.failed` →
  **`session.execution.interrupted`** (`session-execution-interrupted.json`,
  `session-tool-failed.json`).

## S4: think latency. Verdict: **opencode adds ~0.1 s; the free model's first byte dominates**

`"say ok"` on the plugin + MCP server, after warm-up (ms):

| run | create | prompt ack | first `session.text.delta` | `wait` returns |
|---|---|---|---|---|
| fresh ×5 | 7–37 | 6–8 | 31652, 14327, 43306, 32733, 14632 | +5–20 after delta |
| reuse ×5 | 0 | 4–9 | 25388, 4377, 10539, 2035, 1737 | +3–8 |

- Phase breakdown (fresh): `session.created` +20–45 → `inbox.enqueued`/`execution.started`/
  `inbox.delivered` +60–140 → **nothing for 20–39 s** → `session.step.started` (first model chunk)
  → text.
- So the time is the provider's time to first byte with ~11k input tokens. Reuse benefits from
  prompt caching (`cache.read` 10880).
- No v1 numbers could be measured (v1 is no longer installed).
- **Contradicts v1 logic:** v1's `IDLE_CAP_MS = 35_000` "no activity" cap would falsely trip. v2
  emits no events while the model is thinking before its first chunk.
- `POST /api/experimental/session/{id}/wait` returns **204** when idle. It blocks while a
  form/permission is pending; Node `fetch`'s default 300 s headers timeout killed it once. Use
  events or a no-timeout dispatcher.
- **Archive:** `PATCH /api/session/{id} {"archived":true}` → 204, `session.time.archived` set,
  excluded from `GET /api/session?archived=false`. `{"archived":false}` clears it.

## S5: forms and web auth. Verdict: **works; shapes below**

**Forms (questions).**
- `form.created` `data = {form:{id:"frm_…", sessionID, title:"Questions",
  metadata:{kind:"question", tool:{messageID, id}}, fields:[{key:"q0", title, description,
  type:"string", options:[{value, label, description}], custom:true}]}}`.
- **The session id is at `data.form.sessionID`, not `data.sessionID`.**
- `GET /api/session/{s}/form/{f}` adds `state:{status:"pending"|"answered"|"cancelled"}`.
  `GET /api/form` lists every pending form.
- Reply: `POST /api/session/{s}/form/{f}/reply` body `{"answer":{"q0":"Blue"}}` (values: string |
  number | boolean | string[]) → **204**. Then `form.replied` `data:{id, sessionID, answer}`, and
  the run continues. The model answered "Blue".

Fixtures: `form-created.json`, `form-get.json`, `form-reply.json`.

**Web auth.**
- `POST /api/pair` (Basic auth) → `{code (22 chars), expires_in:300}`.
- `GET /auth/connect/{code}`:
  - As a browser navigation (`Accept: text/html`) → **302 `Location: /`** +
    `Set-Cookie: opencode_session_<port>=<expirySecs>.<hmac>; Max-Age=2592000; Path=/; HttpOnly;
    SameSite=Lax`.
  - As JSON → `{token}`.
- Codes are single use (a second hit → 401). The cookie is a stateless HMAC of the server
  password: 30 days, tied to the port, and rotating the password invalidates it.
- The server also accepts `?auth_token=<base64("opencode:"+password)>` on any URL. Don't use it
  (it puts the password in the URL).
- Verified in a real browser: the pair → connect redirect loaded the app and listed sessions.
- **Session deep link:** `http://127.0.0.1:<port>/server/<base64url("http://127.0.0.1:<port>")>/session/<sessionID>`.
  For example, `/server/aHR0cDovLzEyNy4wLjAuMTo0MzEw/session/ses_…` opened that session directly.
  Other routes: `/`, `/settings`, `/new-session`.

**Lifecycle fixtures:** `session-created.json`, `session-execution-succeeded.json`,
`session-text-delta.json` (`data:{sessionID, assistantMessageID, ordinal, delta}`),
`session-tool-called.json` (`data:{sessionID, assistantMessageID, id, input, executed}`, plus
`durable:{aggregateID, seq, version}`), `session-tool-success.json`, `message-list.json` (newest
first: `idle{outcome}`, `assistant{content[reasoning|text|tool], finish, tokens}`, `user{text}`,
cursor), and `events-shell-run.json` (the full ordered stream of one run).

Event names seen beyond the spec's list:
- `session.inbox.enqueued|delivered`, `session.instructions.updated`
- `session.step.started|streamed|ended|failed`, `session.reasoning.*`
- `session.tool.input.started|ended`, `session.tool.progress`, `session.usage.updated`
- `server.connected`, and `*.updated` for provider, model, integration, agent, command, skill and
  plugin
- `mcp.status.changed`, `mcp.resources.changed`

## S6: evaluate hook. Verdict: **works, async is awaited, sees MCP calls**

- `ctx.permission.hook('evaluate', async e => …)`. Fields of `e`: `sessionID, agent, action,
  resources, metadata, source{type:"tool", messageID, id}, effect` (and optional `message`).
- It is called for every permission check, including allowed ones (e.g. `question`, effectIn
  `allow`).
- Test: session rule `shell * ask`, command `echo EVALPROBE`. The hook did a `fetch` to a local
  stub that answers after 2 s; the hook took 2097 ms, and the loop waited.
- `e.effect = 'allow'` was honoured: **no `permission.asked`**, the command ran, and the run
  succeeded (`events-evaluate-allow.json`).
- For MCP calls it receives `action:"echo_echo"`, `metadata.input` = the call arguments **after**
  `execute.before` rewrote them.

Fixture: `plugin-hook-inputs.json`.

## S7: pinned download. Verdict: **npm, not GitHub**

- v2 is **not** on GitHub releases. `anomalyco/opencode` (where `sst/opencode` redirects) lists
  only `v1.x`, and `releases/tags/v2.1.2` → 404. `https://opencode.ai/install` installs v1 only.
- The official v2 installer `https://opencode.ai/v2/install` downloads the npm platform package
  `https://registry.npmjs.org/@opencode/cli-<target>/-/cli-<target>-<ver>.tgz`. The binary is at
  `package/bin/opencode`.
- The installer verifies no checksum. The npm registry publishes `dist.integrity` (sha512); the
  sha256 values below were computed by downloading and hashing, and each tarball matched its npm
  integrity.

| target | tarball URL | npm integrity (sha512) | tgz sha256 | binary sha256 |
|---|---|---|---|---|
| darwin-arm64 | `https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-2.1.2.tgz` | `sha512-H8Nx7ksbHpd5u0Q9BQMj2Mt5vs+dC/t3AslxrmJDY5TZbPyHt6OKJ5TMJc6nQZAFKPrVFGOA+TdzQ9tU5qt6Sg==` | `88e5fa8d8e29354308350c5ed7842e23f63c0b4e4594cd8f91b0ca006b7da224` | `b6dc81ec33e062a443e9d3eb1033e42f5d3e16acc4409970320cd26b9a215d0c` (= installed binary) |
| darwin-x64 | `https://registry.npmjs.org/@opencode/cli-darwin-x64/-/cli-darwin-x64-2.1.2.tgz` | `sha512-ARVkU6v/nvJ9+5ymbHo9WERimPM2wdRK70XikpKgQu849DdBAehopLqhD9FJj4SbroBNVivfSR8ZWHx0H0khHQ==` | `6c8636daa018642d8b2b42d692d9a01ae6efc57346e4daac4af7ce98a6d7611a` | `4d0baadd0c574af7388ae819f98678eac512c93959ee3d3de63a325bf2a16e4a` |

- Sizes: arm64 tgz 85,928,686 B / binary 188,895,056 B; x64 tgz 90,976,738 B / binary
  200,702,736 B.
- The binary is codesigned (`Identifier=opencode`, `TeamIdentifier=5NZ4Q7NXJ4`).
- The installer picks `darwin-x64-baseline` for x64 Macs without AVX2
  (`@opencode/cli-darwin-x64-baseline`, integrity
  `sha512-s3gu8lFo7/pEC+GP5QBvVXeqMj5ZwhraG5vL3Han2DV9v30/m6hjIgejS75wdb/Y5p0SWgrDOJM/ZAHb8vCj6A==`).
- Under Rosetta it uses arm64.
- Suggested check: verify the tgz against the pinned sha256 (or the npm sha512), extract only
  `package/bin/opencode`, chmod 755.

## S8: session stamp. Verdict: **works; and opencode already stamps `_meta`**

- `ctx.tool.hook('execute.before', e => …)`. Fields of `e`: `tool, sessionID, agent, messageID,
  id, input` (mutable).
- An MCP call fires it twice: once for `execute` (`input:{code}`), then for **`echo_echo`**
  (`input` = the call's args).
- The model was told to pass `yuri_session:"FORGED-BY-MODEL"`. The hook set
  `e.input.yuri_session = e.sessionID`, and the MCP server received `{text:"hi",
  yuri_session:"ses_…", stamped_by:"plugin"}`. **The rewrite reaches the server, and the forgery
  was overwritten.**
- **opencode itself sends `params._meta["ai.opencode/sessionID"] = <sessionID>`** in every
  `tools/call` (`mcp-tools-call-received.json`). The model only controls arguments, so the endpoint
  could read the session from `_meta` without any stamp. Keep the stamp only as a fallback.
- `execute.after`: `{tool, sessionID, agent, messageID, id, input, status:"completed"|"error",
  result|error}`.
- `session.hook('context')`: `{sessionID, agent, system[], tools{name→{description,input}},
  messages, model, options}`. It ran before each step.

## Contradictions with the spec (summary)
1. §4.2 "On a schema mismatch, Yuri's server will not start": false. 2.1.2 runs silently on a newer
   schema, so Yuri must check the `migration` table herself (S1).
2. New hazard not in the spec: the user's `--service` resumes Yuri's live or crashed top-level
   sessions. Mitigate with child sessions under a Yuri root (S1).
3. §4.3 "keep the idle-cap": v2 is silent for 20–40 s before the first chunk on free models. The
   35 s idle cap must be replaced or relaxed (S4).
4. §4.5 / §4.4: MCP calls go through codemode `execute`. The permission action is `yuri_<tool>`,
   and `_meta["ai.opencode/sessionID"]` makes the stamp optional (S3, S8).
5. §4.1 "Downloaded … from the official release artifact": there is no GitHub release for v2. The
   artifact is the npm platform tarball (S7).
6. §4.6 / config: the user's `yuri-notch` MCP entry will also load into Yuri's server (S2).
7. A plain permission `reject` interrupts the whole run (S3).

---

## Live verification (Task 16)

Date: 2026-10-22. The real pinned 2.1.2 (downloaded by `ensureBrainBinary` from the npm tarball,
checksum-verified) in a throwaway HOME under `/private/tmp/claude-501/`: a consistent copy of the
user's DB (better-sqlite3 `backup` from a read-only handle), a copy of `~/.config/opencode` without
`service.json` and `antigravity-accounts.json`, free ports, the daemon's real connector endpoint with a
fake hub and fake plugin routes. Prompts: `opencode/deepseek-v4.1-flash-free` only. The user's service,
DB, config and `~/.yuri` were never touched; every server started was stopped and the temp homes deleted.
Automated as `apps/daemon/src/brain/opencode-brain.integration.test.ts` (`YURI_OPENCODE_IT=1`).

Two findings that the unit tests could not catch, both fixed:
- **The plugin must be a DIRECTORY, and its entry `index.js` (or `server.js`).** Pointing `package` at
  `dist/yuri-plugin.js` logged `configured plugin path must be a directory` and the plugin silently did
  not load. For a directory, 2.1.2 resolves `<dir>/server` then `<dir>/index` (read from the binary's
  `resolve()`); `package.json` `exports` is not read, so a directory with only `yuri-plugin.js` was
  dropped without a warning. Fix: the bundle is `dist/index.js` plus `dist/package.json`
  (`dist-package.json`), and `resolvePluginPath` returns the directory.
- **A partial `{disabled: true}` MCP entry is dropped.** See 1.

| # | Question | Answer | Evidence |
|---|---|---|---|
| 1 | `yuri-notch: {disabled:true}` partial override merges | **No** → fixed | Log: `configuration normalization diagnostic source=OPENCODE_CONFIG_CONTENT path=$.mcp.servers.yuri-notch kind=invalid action="skipped malformed recognized value"`; `mcp.list` showed `yuri-notch` `failed` (it dialled the user's 4198). The server union is tagged by `type`. The full entry `{type:'remote', url:'http://127.0.0.1:9/disabled', disabled:true}` (`DISABLED_REACH`) gives `yuri-notch: disabled`, `yuri: connected`. |
| 2 | Config-level `permissions` in OPENCODE_CONFIG_CONTENT honoured | **Yes** | `GET /api/config` lists the content document with `permissions`; `GET /api/agent` shows `{action:'yuri_*', resource:'*', effect:'allow'}` merged into EVERY agent's ruleset (build, plan, general, explore, …), after the defaults (`* * allow`, `.env` asks). |
| 3 | Plugin namespace `yuri` and MCP server `yuri` coexist | **Yes** (no rename) | In codemode, `Object.keys(tools)` = `opencode, yuri, browser, chrome-devtools, rea, google_search`; `Object.keys(tools.yuri)` = `find_connected_tools, use_connected_tool, recall, remember, person, notes_search, note_read, note_update, notify, ask_user, delegate`. `tools.yuri.recall` and `tools.yuri.find_connected_tools` both ran in one `execute` with no permission ask, and the `execute.before` stamp added `yuri_session` to both. |
| 4 | `AbortSignal.any` / `AbortSignal.timeout` in the plugin runtime | **Yes** | The plugin is `active` (`/api/plugin`); the context hook's `brief` call (timeout path) put the brief in the prompt (the model answered the codeword); a tool call (`recall`, which passes `ctx.signal`, so `AbortSignal.any`) reached the stub and returned `ok:recall`. |
| 5 | `session.list({parentID:null, directory, search:'Yuri', archived:false})`, `session.active()`, `permission.request.list({location})`, `form.list({location})` | **As the code expects** | `session.list` returns `{data:[…]}` containing the root, all top-level. `session.active()` (SDK) is a plain `{<sessionID>: {type:'running'}}` record (REST wraps it in `{data}`; the SDK unwraps it). `permission.request.list({location})` → `{location, data:[PermissionRequest]}` holding the pending shell request while it waited; `form.list({location})` → `{data:[…]}`. Without `location`, both lists default to the server's cwd (the home dir) — the code always passes it. |
| 6 | `/api/event` survives > 5 min idle with the client's default fetch | **Yes** | The server sends `: heartbeat` comments every 15 s (sampled with curl), so undici's 300 s body timeout never elapses. The brain's own watcher (the SDK client, default fetch) stayed subscribed through > 7 min with no events and logged no stream failure. No dispatcher change needed. |
| 7 | `opencode --server <url> -s <id>` reads `OPENCODE_PASSWORD` | **Yes** | In a pty: without it, `requires a password; set OPENCODE_PASSWORD`; with it, the TUI opened the session (its title rendered). `opencode api --server` behaves the same and also accepts `OPENCODE_SERVER_PASSWORD`. `openInTerminalCommand` is unchanged. |
| 8 | A child session in another directory than the root's stays non-resumable by `serve --service` | **Yes** | Two live runs (`sleep 45`) in a folder other than the root's: a child of the root and a top-level control. Starting a second, temp-home `serve --service` on the same DB copy: within seconds its `/api/session/active` listed the top-level control (`resume_attempts` 0→1) and NOT the child (`resume_attempts` 0). Note `--service` ignores `--port`/`OPENCODE_PASSWORD` and keeps its own password in `~/.config/opencode/service.json`. |
| 9 | v2 sends `WWW-Authenticate: Basic` to an HTML navigation | **Partly** | The SPA shell (`/`, `/session/…`) is served **200 without auth**; `/api/*` answers `401` + `WWW-Authenticate: Basic realm="Secure Area"` (any `Accept`). So Electron's `login` fallback fires on the page's API calls, not on the navigation. The primary path works: `POST /api/pair` → `GET /auth/connect/<code>` (`Accept: text/html`) → `302 /` + `Set-Cookie: opencode_session_<port>=…; HttpOnly; SameSite=Lax`. |
| 10 | A plugin HTTP request held past 300 s (`ask` ≤ 5 min 10 s, `delegate` ≤ 10 min 30 s) survives inside opencode's runtime (final review #7) | **Yes**, no start+poll needed | Same harness (`YURI_IT_LONG_ASK=1`), real 2.1.2, `opencode/deepseek-v4.1-flash-free`; the model ran `execute` with `return await tools.yuri.ask_user({question:"it-long"})` against a stub `/plugin/ask`. Stub answering after **305 s**: the plugin's request stayed open, the answer `IT-LONG-ANSWER-KIWI` came back through `execute` and the model repeated it (job done in 311 s). Stub answering after **320 s**: the request was cut at **310.0 s** — the plugin's OWN `AbortSignal.timeout` for `ask` (5 min 10 s), not anything at 300 s; the tool returned "Yuri is not reachable right now." So neither the runtime's fetch nor codemode `execute` imposes a 300 s cap. `delegate`'s full 10 min 30 s was not held live (by the same evidence the only cap seen is ours). |

Also seen:
- `model.list` (and other location calls) answer 503 `Location plugins did not finish activating` for
  ~25 s on a first start while the user's npm plugin (`opencode-antigravity-auth`) installs into the
  isolated cache. `usableModels` already treats an error as "keep the pin".
- The user's local MCP servers (`chrome-devtools`, `rea`, via `npx`) start inside Yuri's server, one set
  per location it touches, each in its own process group. They exit when the server gets SIGTERM
  (no leftovers after `stopBrainServer`).
- `composio` reports `needs_auth` in Yuri's server (its OAuth lives in the user's runtime dirs, which are
  isolated). Not used by Yuri.
- A packaged daemon copied outside the repo and run under the app's Electron (`ELECTRON_RUN_AS_NODE`)
  downloaded the binary into `~/.yuri/opencode/2.1.2/`, started the server, and `/api/plugin` listed
  `yuri` `active` from `Resources/daemon/opencode-plugin/index.js`; `yuri` MCP `connected`.
