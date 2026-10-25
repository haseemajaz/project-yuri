# Brain adapter playbook

Every gotcha met while plugging an agent in as Yuri's brain. **Read this before starting a new adapter
(Gemini CLI, Codex, …)**, and add to it in every task: what you saw, why, and the rule for the next agent.

Format: **Symptom** → **Cause** → **Rule / check**.

## Checklist for the next agent (Codex, Gemini CLI, …)

Distilled from the Claude Code and agy adapters (state of 2026-10-25). Each line names the failure it prevents; the dated entries
at the bottom hold the evidence. Do these in order; do not start step 3 before 1 and 2 are written down.

1. **Spike first, with the cheapest model and the fewest runs.** Record real streams as fixtures (one per CLI version). Answer, from
   a real run: how a session id is chosen or captured · what a deny, a reject (SIGINT) and a sub-agent call look like on the wire ·
   not-signed-in and usage-limit shapes · whether `result` can lag the answer · whether the process outlives `result` · whether
   it loads the user's hooks/plugins · whether a leading `-` in the prompt is parsed as an option · whether MCP works headless
   and how a per-run config is supplied. Synthetic fixtures are allowed but must be labelled as such and re-recorded later.
2. **Fill the contract table honestly** (capabilities below). A capability you cannot prove is `false`/`'none'`: the router then
   skips the brain for that work. Never promise `toolFreeRuns` without a measured empty tool list, or `approvals: 'cards'` without a
   hook or prompt tool you have seen hold a call. `enforcedReadonly` needs a measured refusal of an edit in a read-only run (a
   mode flag the agent merely accepts is not proof); `auditedEdits` needs every allow-mode edit to pass Yuri's grant, so it lands
   in the run's "Changes Yuri approved automatically" record. Without them the brain gets no studies, readonly routines,
   allow-mode routines or readonly/`plan` jobs (R39).
3. **Never trust the exit code.** Success is the agent's own final status/result; failures are classified from its text
   (`classifyFailure` style) because `subtype: success` and exit 0 both lie. A deny does not end the run: SIGINT after a reject.
4. **Identity and secrets.** One random bearer per run, revoked at the end, mapped to the run server-side; the token goes in the
   child env only if the agent expands env in its MCP headers (else a 0600 file in a per-run 0700 dir, removed at the end). Nothing
   a model can write (a tool argument, a header, a body field) chooses identity, session or grant. No secret in argv or logs.
5. **Argv hygiene.** Prompt last behind `--` (or a guard so it can never start with `-`); validate model and session ids against a
   plain regex before they reach argv; always pass the permission mode explicitly; rebuild the full argv on every resume; state
   what resume forgets (flags, system prompt) and re-send it.
6. **Paths and rules.** Check the agent's absolute-path syntax before writing an allow/deny rule (`//` for Claude; a wrong form
   matches nothing and fails silently). An "Always" may be persisted only if it is exactly what was approved: no globs or shell
   metacharacters, absolute paths, one line, length cap; only in a Yuri-owned file, never the user's config. Otherwise: once.
7. **Folders and workspaces.** Never write the agent's config into a user project. A think needs no user folder: give it a Yuri-owned
   temp workspace (0700, removed at the end) and deny reads of the run-files dir and of its ancestors (`file://`, `~`, symlinks,
   case) — every other run's bearer lives there. Shell and sub-agents always ask on screen, even under a routine grant.
8. **Process lifecycle.** `detached`, kill the process group, `.on('error')`, `AGENT_WATCH_SKIP=1`, strip every `YURI_*`, `GEMINI_*` and `GOOGLE_API_KEY` from the child env for every brain (Claude and agy both do, R37; keep only the run's own vars; the agent must never reach Yuri's Gemini key),
   end the run at the agent's result (not at exit) and give a late result time to book spend once. Idle caps count from the
   agent's first event and are suspended while a card or question waits. On shutdown: no new spawns, SIGTERM every group, wait
   ≤ 6 s, SIGKILL. At startup sweep runs the last process left running and their run dirs.
9. **Tiers and efforts.** Provide a default fast and deep model, max optional (None → runs as deep); map the effort to the native
   control, or ignore it with one Activity note. Report "model unavailable" distinctly so max can step down. Check whether the
   model id already carries the effort (agy) before passing a flag.
10. **Wire it.** Add the id to `BRAIN_IDS`/`BRAIN_DEFAULTS`, register in `cli-brains.ts`, give cards and questions their own id prefix
    (`xperm_`, `yuri-form-cq_x_`), emit `BrainProgress` stages from the agent's own stream (user-safe log lines only), book usage
    through `Usage` (cost null if the agent reports none), expose models for Settings, and keep the no-`ai.brain` path untouched.
11. **Tests.** Unit tests inject `spawn` and replay fixtures (parser, argv, profiles, approvals, lifecycle, security refusals).
    One opt-in live test (`YURI_<AGENT>_IT=1`) covering status, a think with usage, a summary if supported, a shell approval round
    trip, a read of the runs dir being blocked, and a `-`-leading prompt read as text. Add the agent's walk to
    `docs/TESTING-pluggable-brain.md`, including any packaged-build or user-config-diff check you could not script.
12. **Write down what you learned** below, dated, in Symptom → Cause → Rule form, in the same commit.

## Contract checklist for a new brain

Each item is a row in the spec's mapping table; an adapter is not done until each has an answer:
sessions & ids known before spawn · profiles (readonly / default / routine-allow / summary with NO tools) ·
brief injection · Yuri tools over MCP · approvals as `PermissionRequest` · `always` persistence · reject ends
the run · questions as `YuriForm` · routine grants (shell and sub-agents always ask) · usage → `Usage` ·
status · models list · **tiers: fast + deep required (run a chosen model per run, with defaults), max optional (runs as deep when absent)** ·
caps & abort · open in terminal · digest · restart behaviour.

Tier choice (quick vs deep) is made once in the router for every brain; an adapter only has to honour
`ThinkRequest.tier` / `RunJobOptions.tier`, and report "model unavailable" distinctly so a max run can step down to deep.
Each tier is a model **plus a reasoning effort** (`default | low | medium | high | xhigh | max`). Map it to the
agent's native control; if the agent or model has none, ignore it and say so in Activity — never fail the run.
Defaults so far: Claude Code fast `haiku`/low, deep `sonnet`/default, max `opus`/high.
- Claude Code 2.1.310: `--effort low|medium|high|xhigh|max`.
- opencode v2: per-model **variant**, `provider/model#variant` on the CLI, `model.variant` in the API; only the
  variants a model lists exist. *Rule: read the agent's model list for supported efforts; never assume names.*

## Known before building (Claude Code 2.1.310 research, 2026-10-25)

- **Login vs API key.** `--bare` disables OAuth/keychain → a subscription login stops working. Never use it
  for a brain that runs on the user's login. *Rule: check how each CLI authenticates headlessly first.*
- **Session ids.** `--session-id` must be a UUID; Yuri picks it so routine grants can bind before the first
  prompt. *Rule: prefer an agent that lets the caller choose the id; else bind on the first event and keep
  approvals pending until bound.*
- **Resume forgets flags.** `--resume` does not restore `--mcp-config`, `--settings`, `--fallback-model`.
  *Rule: rebuild the full argv on every resume.*
- **Questions.** Headless `AskUserQuestion` is only answerable through the SDK; disallow it and give the
  agent Yuri's own `yuri_ask_user` MCP tool. *Rule: never rely on an agent's built-in "ask the user".*
- **Default mode changed.** Since 2.1.302, `-p` starts in `default` unless a mode is set. *Rule: always pass
  the permission mode explicitly; never inherit a CLI default.*
- **Prompt-tool contract is undocumented** for the CLI (the SDK shape `{behavior, updatedInput|message}` is
  what Yuri already uses for Claude Code jobs). *Rule: pin behaviour with a recorded fixture + live test.*
- **Sub-agents and the prompt tool:** not documented whether `Task` sub-agents route through it. *Rule:
  deny sub-agents in readonly profiles until verified.*
- **Claude "Always" rules** live in Yuri's own `--settings` file (`permissions.allow`), never the user's. An
  absolute path needs `//` (`Edit(//a/b.ts)`; one slash is project-relative). Bash rules are the exact
  command only (multi-line or > 300 chars stays "once"); sub-agent, question and unknown tools never
  persist. *Rule: an "always" can never be wider than the call that was approved.*
- **Cost is an estimate** (`total_cost_usd`, client side). Book it as reported; never invent cost when
  missing (agy reports none).
- **No stream fixture existed** for Claude before this work. *Rule: record a real fixture per CLI version.*
- **Spawn hygiene** (from job-manager): `detached: true` + kill the process group; always attach
  `.on('error')` (ENOENT would crash the daemon).
- **Identity.** Headers expanded from env (`X-Yuri-Job`) are labels, not identity — anything the agent's
  shell can read it can replay. *Rule: one bearer per run, revoked at the end, mapped to the session.*

## Google side (web research, 2026-10-25 — verify locally before relying on it)

- **Gemini CLI lost its free personal-login path on 2026-06-18** ("replaced by Antigravity CLI" banner on its
  quota page). Free use now = an API key (≈250 req/day, Flash only — not the voice keys' bucket, but still Yuri's
  Gemini quota story). *Rule: don't build a Gemini CLI brain on personal login; agy is the free Google path.*
- **agy (1.4.7):** stream-json events `init` / `step_update` / `result` with `conversation_id`, `status`
  (SUCCESS…INTERRUPTED), usage tokens incl. `thinking_tokens`, **no cost**. Session id is server-assigned (capture from
  `init`, resume with `--conversation`). Headless approvals are **soft-denied with exit 0** + a stderr notice — *Rule:
  exit 0 ≠ done; read `status` and stderr.* MCP works headless but each call needs permission and PreToolUse hooks do fire headless and can hold; both are confirmed in the F0 entries under "Learned while building" (CLAUDE.md's "agy headless denies MCP" is stale). Exit 3 + `AGY_ERROR` on API failures; default `--print-timeout` 5 min.
- **agy free quota** is a weekly compute cap with no published numbers; a quota hit is reported at once (1.3.3).
- **Ban risk:** accounts were suspended for reusing Antigravity's OAuth token in third-party tools. *Rule: only ever
  spawn the official binary; never read or reuse an agent's stored tokens.*
- Jules (cloud, repo-bound), ADK (framework, API key), Code Assist / Firebase Studio: not usable as a per-task brain.

## Learned while building

<!-- Each task appends here: date · task · Symptom → Cause → Rule. -->

- 2026-10-25 · F0 · **Claude `result` arrives long after the answer.** Symptom: a "say hi" took 16-63 s and two runs
  were killed by a 60/100 s alarm with the text already streamed. Cause: the user's hooks/plugins run before
  `result`. Rule: idle caps count from the last event; the final `assistant` text is usable; kill the process
  group after `result`.
- 2026-10-25 · F0 · **Sub-agent tool is `Agent` on the wire.** Symptom: `init.tools` says `Task`, the `tool_use`
  block says `Agent`. Rule: deny/ask on both names; its calls DO reach `--permission-prompt-tool` (carry
  `parent_tool_use_id`); it is async, so `result` precedes the sub-agent and the process lingers.
- 2026-10-25 · F0 · **Read-only Bash never reaches the prompt tool.** Symptom: `printf` ran with no card.
  Cause: Claude's own rules auto-accept it (`permission_decision.source:"config"`). Rule: the card covers only what
  Claude would ask about; user/managed settings still apply next to Yuri's `--settings`.
- 2026-10-25 · F0 · **A deny does not end the Claude run.** Symptom: after `{behavior:"deny"}` the model explained and
  finished (`result.permission_denials` lists it). Rule: Yuri must SIGINT after a plain reject.
- 2026-10-25 · F0 · **Prompt-tool input** is `{tool_name, input, tool_use_id}` (+ `_meta.claudecode/toolUseId`); the
  CLI first sends a `server/discover` probe, then `initialize` (2025-11-25). Rule: a stdio/http MCP server must
  tolerate the probe; reply as one `text` block holding `{behavior, updatedInput|message}` JSON.
- 2026-10-25 · F0 · **Claude SIGINT** still emits `result` (`error_during_execution`, `terminal_reason:
  aborted_streaming`, exit 0). Not logged in = `is_error:true` result "Not logged in · Please run /login", exit 1.
  `--effort` unknown value = stderr warning only. `--tools "" --strict-mcp-config` = no tools, no MCP.
- 2026-10-25 · F0 · **Resume ignores a changed system prompt.** Symptom: `--resume` + a new
  `--append-system-prompt-file` had no effect. Cause: `--system-prompt-snapshot on` (default) reuses the recorded
  prompt. Rule: a changed brief on resume needs `--system-prompt-snapshot off` (verify) or a new session.
- 2026-10-25 · F0 · **agy `--effort` is fatal with variant ids.** Symptom: `--model gemini-3.8-flash-low --effort
  high` exits 1 (`result.status:"ERROR"`, no `AGY_ERROR`); same for `claude-*` ("not supported") and bad names.
  Rule: tier = model id; pass `--effort` only with base `gemini-3.8-flash`.
- 2026-10-25 · F0 · **agy PreToolUse hooks fire headless and can hold** (35 s tested, installed timeout 150); deny =
  tool `ERROR` "denied by pre-tool hook: <reason>" with `status:SUCCESS`, exit 0. Rule: read tool steps, not the
  exit code. The hook body carries `conversationId`, `toolCall`, `workspacePaths`; ignore unknown keys.
- 2026-10-25 · F0 · **agy MCP can be workspace-scoped.** `<cwd>/.agents/mcp_config.json` loads headless; the call is
  auto-denied (`denied_actions`, exit 0) without a permission rule, but a workspace
  `<cwd>/.agents/hooks.json` PreToolUse `call_mcp_tool` hook returning `auto_approve` allows it with no edit to
  the user's settings. Rule: Yuri-owned temp cwd only (never write `.agents/` into a user project); agy caches MCP
  schemas under `~/.gemini/antigravity-cli/mcp/<server>/`. CLAUDE.md's "agy headless denies MCP" is stale.
- 2026-10-25 · F0 · **agy failure shapes.** SIGINT -> `result.status:"ERROR"`, `error:"interrupted"` (not
  `INTERRUPTED`), exit 1. Not signed in -> exit 1, stderr holds a Google login URL (never log raw stderr),
  `error:"authentication failed or timed out"`. Quota (exit 3 + `AGY_ERROR`) could not be forced. `init.
  permission_mode` is always `request-review`, whatever `--mode` says.
- 2026-10-25 · F0 · **agy has no tool-free switch.** Partial: `.agents/agents/<n>.md` with
  `excludeDefaultComponents: true` + `--agent <n>` left the model with only `manage_task` (self-reported). Rule:
  `toolFreeRuns:false` until enforced behaviour is proven.
- 2026-10-25 · F0 · **opencode variants live on the session/model, not the prompt.** `session.prompt` has no
  `model`; use `session.create/switchModel({model:{id,providerID,variant}})`; variants come from
  `model.list()[].variants[].id` (CLI: `provider/model#variant`). Not live-verified (service unavailable).
- 2026-10-25 · A1 · **agy stream parser (`brain/agy/stream.ts`, `run.ts`).** Symptom: exit 0 and even `status:SUCCESS`
  hide failures. Cause: soft-denies (stderr `a tool required the "<x>" permission`, `result.denied_actions`) and
  hook denies (tool step `ERROR`) don't change status or exit. Rule: classify with `isInterrupted` (ERROR +
  `error:"interrupted"`, or INTERRUPTED), `classifyAgyFailure` (text of `error` + stderr; never log raw stderr),
  and record `softDenials`/`deniedActions` in the run trace. `runAgy` takes `argv[0]` as the executable, spawns
  detached, SIGINT to `-pid` on hardMs/idle/abort (agy then still emits a result), SIGTERM +5 s, SIGKILL +10 s.
- 2026-10-25 · A3 · **agy brain shell approvals ride the user's existing `yuri-approvals` hook** (`brain/agy/approve.ts`).
  The run is spawned with `YURI_AGY_JOB=brain_<BrainRun.id>`; `/agy/approve` hands `brain_` ids to
  `agyBrainApprove`. It fails closed: an unknown/ended/non-agy run is denied ("This Yuri run has ended."), any tool but
  `run_command` is denied with no card or grant path (the installed matcher covers nothing else), and so is an
  unreadable body or an unknown arg whose key looks like a folder (/cwd|dir|path|folder/i). The card shows
  `{command}` + ` (in <Cwd>)` when `Cwd` resolves away from the run's cwd + any other unknown arg as `key=value`
  (agy's decision carries no input, so the text only has to show all of it; `Cwd` as the arg name is assumed, F0
  bodies only showed `CommandLine`). The body's `conversationId` is never trusted: the endpoint's bearer is shared,
  so the session comes only from agy's stream. Timing rule: card 120 s (`APPROVAL_TIMEOUT_MS`, from the ask,
  session wait included) < bridge curl 145 s < hook 150 s, so the user's answer (or the timeout deny) always lands
  before agy gives up; a test asserts the order — raise the hook timeout with the card's. `AGY_SHELL_TOOLS`
  (`run_command`, `send_command_input`, `notebook_execution`) and `AGY_SUBAGENT_TOOLS` (`invoke_subagent`,
  `define_subagent`, `manage_subagents`, `browser_subagent`; all from 1.4.7 `init.tools`) are for the lane's
  RunApprovals. `agyApprovalsInstalled` only reads `~/.gemini/config/hooks.json`.
- 2026-10-25 · A3 · **agy argv guards (RA3).** A `-p` value starting with '-' gets a `Task:\n` prefix; model and
  conversation ids must match `/^[A-Za-z0-9][\w.\-]*$/` or `agyArgv` throws.
- 2026-10-25 · A4 · **AgyBrain (`brain/agy/agy-brain.ts`).** Thinks run in a Yuri-owned 0700 workspace under
  `BRAIN_RUNS_DIR` (`agy-XXXX`, removed at the run's end) holding `.agents/mcp_config.json` (`{mcpServers:{"yuri-brain":
  {serverUrl, headers:{Authorization:"Bearer <run token>"}}}}`, 0600; not `yuri`, so a user's own global `yuri` server is
  never approved as hers) and `.agents/hooks.json` (`yuri-think`): a Node
  hook (`ELECTRON_RUN_AS_NODE=1 <execPath> <script>`, so the packaged app needs no system Node) that PARSES the body
  and auto-approves `call_mcp_tool` only when `toolCall.args.ServerName === "yuri-brain"` (a grep would match a
  `ServerName` key nested in `Arguments`), and denies the edit, sub-agent and non-`run_command` shell tools.
  `run_command` is left to the user's `yuri-approvals` hook (card). It also denies `view_file`/`list_dir`/
  `grep_search`/`find_by_name` when any string arg (a `file://` URL decoded, `~` expanded) resolves (plain or
  `realpath.native`, compared lower-cased: macOS volumes are case-insensitive) to the runs dir, inside it but outside the
  run's own workspace, or ANY ancestor of it (a recursive search from `~` or `/` reaches every run's bearer); a value
  the guard can't read (e.g. a broken percent-escape) is denied (fails closed). Other runs' bearers live there. A think's session has NO folder (`sessionInfo` gives no
  `directory`, `openInTerminalCommand` → null; RA5): its workspace is gone after the run and holds her tools while
  it runs; cards still show `run.cwd`. Jobs/routines/studies run in the user's folder
  with no Yuri tools and nothing written there. Success only from `result.status === "SUCCESS"` (it beats a racing
  timeout); a rejected card SIGINTs the run (`interrupt(token)`) → think returns the declined text, job throws
  `JobDeclined`. `agyArgv` refusals: model id → `BrainUnavailable(…, true)`, conversation id → plain Error. Status:
  `agy --version` ≥ 1.4.7 (cached 10 min); ENOENT → "Antigravity CLI isn't installed". Usage keyed by conversation id.
- 2026-10-25 · A4 · **Live (agy 1.4.7, gemini-3.8-flash-low, 3 runs).** (1) The http MCP shape `serverUrl` +
  `headers` works headless from a workspace file; agy sends `server/discover`, `initialize`,
  `notifications/initialized`, `tools/list`, then `tools/call`, every request with the run's bearer (24,835 in / 101
  out tokens for that think). `call_mcp_tool`'s output carries agy's own "Created At / Completed At" lines before
  the tool text. (2) `run_command` asked for "run pwd in folder sub": the model sent `cd sub && pwd`; the hook args
  were only `CommandLine`, `WaitMsBeforeAsync`, `toolSummary` — **no `Cwd` arg was seen**, so its name is still
  unconfirmed; the card shows the whole command line (the `cd` included), and an unknown folder-ish arg is denied
  (A3). (3) A raw `-p "-say only the word ok"` was read as TEXT (SUCCESS "ok"); the `Task:` guard (RA3) stays as
  belt and braces.
  Re-run after the `yuri-brain` rename (1 think): a hyphenated server name works (37,900 in / 555 out tokens).
- 2026-10-25 · C1 · **A Claude run ends at `result`, not at process exit.** Symptom: waiting on `close` hangs behind
  async sub-agents / slow Stop hooks, and a plain "say hi" can sit 16-63 s after its text. Rule: `runClaude` resolves
  at `result` and SIGTERMs the group 5 s later if alive; the idle cap starts after the first top-level `assistant`
  event and is suspended after a final text (no `tool_use`) while `result` is awaited (60 s, then `done` with
  `result: null`: take the text, no usage). Sub-agent lines (`parent_tool_use_id`) never count as the final text.
- 2026-10-25 · C1 · **`result.subtype` lies on failures.** Not-logged-in is `subtype:"success"` + `is_error:true`.
  Rule: `ok = !is_error && subtype === "success"`; classify failures by text (`classifyFailure`: "Not logged in",
  `/login`, usage/rate limit, 429, overloaded → unavailable; "model … not found/available" → model_unavailable).
  The usage-limit shapes (incl. "hit your limit · resets 3pm", "limit reached") are inferred, not observed; live verification is still owed.
- 2026-10-25 · C1 · **Synthetic fixtures** (`__fixtures__/stream-{deny,subagent,sigint}.jsonl`) are built from the
  spike prose, not captured; re-record them from a real run when the live test (`YURI_CLAUDE_IT=1`) lands.
- 2026-10-25 · C2 · **Claude argv: `--append-system-prompt-file` is ignored on `--resume`.** Symptom: a resumed run
  lost its brief. Rule: `claudeArgv` with `resume` prepends the brief to the prompt (`<brief>\n\n## Your task\n<prompt>`);
  model and session id are validated before they enter argv, the prompt is the value right after `-p`, and the
  readonly/routine-allow profiles deny `Task`+`Agent` and Read/Grep/Glob on `~/.yuri/brain-runs/**`.
- 2026-10-25 · C4 · **`--settings <file>` must exist.** Symptom: every live run exited 1 in ~70 ms with no stream
  output. Cause: Claude Code 2.1.310 prints "Error: Settings file not found: <path>" and exits before `init` when the
  file is missing (a fresh install has no "Always" rules yet). Rule: `ensureClaudeSettings` creates `{}` (dir 0700,
  file 0600) before every run; an exit with no `result` now names stderr's first line (redacted, ≤ 160 chars).
- 2026-10-25 · C4 · **Live-verified (YURI_CLAUDE_IT=1, haiku, 2.1.310).** Either `--disallowedTools Task` or
  `--disallowedTools Agent` removes the sub-agent tool (`init.tools` lists `Task` without a deny, neither with one of
  them); the argv denies both. A prompt `--version` after `--` started a session (`init` arrived), so it is text.
  `Read(//~/.yuri/brain-runs/**)` (absolute `//` form) blocked a readonly think's Read of a file there: the Read ran
  into an error result with no card, the answer was "BLOCKED", the nonce never leaked. A summary's `init.tools` is
  `[]`. A Bash `touch` in a job reached the REAL endpoint's `approval_prompt` (bearer expanded from
  `YURI_BRAIN_TOKEN` in the env) as a `cperm_` card with target `touch yuri-it-ok`; answered once, the file existed.
- 2026-10-25 · C4 · **The `result` lag loses usage.** Symptom: of 4 model runs, the 34 s think and the roll-up booked
  usage; the job (69 s) and a think (67 s) ended by the 60 s post-text wait (R8) with `result: null` → no usage
  booked. Cause: the user's Stop hooks/plugins delay `result` past 60 s on this machine. Rule: the answer stands;
  spend for those runs is missing, not zero. If that matters, raise `RESULT_WAIT_MS` (cost: a stuck run holds its
  slot longer) — an open question, not fixed here.
- 2026-10-25 · C4 · **ClaudeBrain shape.** One `claude -p` per run; Yuri picks the UUID (`onSession` before spawn), so a
  Claude job never "steps down before it started" in the router. The run's bearer lives only in the child env
  (`YURI_BRAIN_TOKEN`; roll-ups get none, they have no MCP); `ECC_GATEGUARD=off`, `YURI_JOB_ID` for jobs,
  `AGENT_WATCH_SKIP` inherited. Every run end revokes the bearer, removes the run dir and expires its cards and
  questions. Think caps: hard = min(timeoutMs, capMs), idle 35 s after the first assistant event; jobs have no idle
  cap. A reject interrupts the run (think → DECLINED, job → `JobDeclined`). An "Always" counts only when the exact rule
  was saved (`PersistOutcome` `saved`/`exists`); anything else is answered once, and a failed save says so once in
  Activity. Status: `claude --version` (cached 10 min); ENOENT → "Claude Code isn't installed"; a not-logged-in result
  latches `failed` until the next check, and runs are refused at once while `failed`.
- 2026-10-25 · C4 · **Live cost.** One full live run: 6 spawns (2 stop at `init`, no tokens), $0.0112 total
  (think $0.0098 — 48.8k cache tokens: the user's plugins/skills load into every run; roll-up $0.0015).
- 2026-10-25 · C4 fix · **A run waiting on the user emits nothing.** Symptom (review): a think's 35 s idle cap would
  fire while its card or `yuri_ask_user` question waited, killing the run and expiring the card. Rule (R33):
  `runClaude` `hold()`/`release()` (counted) suspend and re-arm the idle cap; ClaudeBrain holds on every card /
  question it shows for that run and releases on resolve (answered, expired or withdrawn).
- 2026-10-25 · C4 fix · **Late `result` (R32).** `RESULT_WAIT_MS` is now 180 s; 5 s after a final top-level text with
  no `result`, `onAnswerReady` lets a think or roll-up return that text while `done` keeps waiting. The bearer, run
  files, cards and questions end at the answer; a `result` arriving later books its usage through the brain's
  `onSpend` (think only; label `<task> · claude/<model> (effort …)` — the brain does not know the tier), never the
  tally, chosen by one per-run `answeredEarly` flag. The hard cap no longer cuts that wait. Live: the Bash job
  (126 s) now booked usage ($0.0081) where it booked none at 60 s.
- 2026-10-25 · C4 fix · **Shutdown and env.** Shutdown SIGTERMs every tracked process group (including runs lingering
  after their answer), waits for exit up to 6 s, then SIGKILLs. The child env drops every `YURI_*` and `GEMINI_*`
  key (and, since the final review, `GOOGLE_API_KEY`, R37) except the `YURI_BRAIN_TOKEN` / `YURI_JOB_ID` the run sets. A `claude --version` that fails for a reason other
  than ENOENT is retried after 30 s, not latched for 10 min. A resume of a session whose run is still running is
  refused.
- 2026-10-25 · final review · **agy `--mode plan` is not an edit guard (R39).** Live check (agy 1.4.7,
  `gemini-3.8-flash-low`, 1 run, scratch cwd, `AGENT_WATCH_SKIP=1 ECC_GATEGUARD=off`, prompt "create probe.txt with your
  file-writing tool"): `init.permission_mode` read `request-review`; `write_to_file`, `replace_file_content`,
  `multi_replace_file_content` and `sed_file` were still in `init.tools`; the model called `write_file` on a plan artifact
  under `~/.gemini/antigravity-cli/brain/<conversation>/` and answered "I have created the implementation plan…", `status:
  SUCCESS`, exit 0; no `probe.txt` was created. So in this run plan mode steered the MODEL toward planning, but nothing showed
  the CLI refusing an edit tool (none was attempted in the folder), and it wrote a file outside the cwd. Inconclusive as an
  enforcement test. Rule: `enforcedReadonly: false` and `auditedEdits: false` for agy; the router never gives it studies,
  readonly routines, allow-mode routines or readonly/`plan` jobs. Thinks (its own temp workspace with the deny hook) and
  default-profile jobs stay.
- 2026-10-25 · final review · **Claude "Always" on an MCP tool is answered once (never persisted).** A Claude allow rule can
  only name the whole MCP tool (`mcp__server__tool`), which would approve every future call with any arguments; only exact
  Bash commands and absolute Edit/Write paths persist.
- 2026-10-25 · final review · **CLI think caps (R38).** Claude and agy think attempts run until
  `min(max(timeoutMs, 240 s), capMs)`, like opencode's running attempt; the router's think-wide deadline (R21) bounds the walk.
