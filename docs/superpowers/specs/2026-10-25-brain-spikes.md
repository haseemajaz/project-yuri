# Pluggable brain: CLI spikes (Task F0)

Recorded 2026-10-25 on the maintainer's Mac against the real binaries: **Claude Code 2.1.310**, **agy 1.4.7**,
opencode CLI 2.1.4 (daemon pin 2.1.2). All runs used `AGENT_WATCH_SKIP=1` and `ECC_GATEGUARD=off`, a scratch cwd
outside the repo, cheapest models (`--model haiku`, `--model gemini-3.8-flash-low`), no `--bare`, no
`--dangerously-skip-permissions`. Nothing in the user's own agent config was edited (agy `hooks.json` was only
read; see (o)). Honest run count: 17 Claude + 14 agy invocations (target was <= 12): the extra runs were
re-runs after discovering that `result` can arrive up to a minute after the answer text, and cheap
single-flag probes. Three of the agy runs (`--effort` on `claude-*`, bad `--effort`) failed before any model call.

Fixtures (sanitised: home path -> `/Users/<user>`, scratch path -> `/tmp/yuri-spike`, opaque thinking
`signature` blobs, the user's SessionStart-hook output and the 155 KB `commands_changed` payload replaced by
placeholders, long `init` arrays truncated to 3 entries; no secrets, tokens or emails found):

| File | What it is |
|---|---|
| `apps/daemon/src/brain/claude/__fixtures__/stream-think.jsonl` | `claude -p "say hi" --output-format stream-json --verbose --permission-mode default --session-id <uuid> --model haiku` |
| `.../claude/__fixtures__/stream-tool.jsonl` | one Bash call that reaches the prompt tool (allowed), a second allowed by `--settings` |
| `.../claude/__fixtures__/stream-error.jsonl` | not-logged-in (`CLAUDE_CONFIG_DIR` pointed at an empty dir) |
| `apps/daemon/src/brain/agy/__fixtures__/stream-think.jsonl` | `agy -p "say hi" --output-format stream-json --model gemini-3.8-flash-low` |
| `.../agy/__fixtures__/stream-tool.jsonl` | `run_command` held 35 s by the real `yuri-approvals` bridge, then approved |
| `.../agy/__fixtures__/stream-error.jsonl` | not signed in (`HOME` pointed at an empty dir); stdout part only |
| `.../agy/__fixtures__/stream-softdeny.jsonl` (+ `.stderr.txt`) | **SYNTHETIC** (A1): built from the prose of (j): result with `denied_actions:[{action:"mcp",display_name:"CallMcpTool"}]`, empty response, exit 0; stderr is the notice quoted in (j) |
| `.../agy/__fixtures__/stream-steperror.jsonl` | **SYNTHETIC** (A1): built from the prose of (i): tool step `state:"ERROR"` with `error:{type:"TOOL_ERROR",message:"tool call denied by pre-tool hook: ..."}`, result still `SUCCESS` |
| `.../agy/__fixtures__/stream-interrupted.jsonl` | **SYNTHETIC** (A1): built from the prose of (n): `status:"ERROR"`, `error:"interrupted"` (exit 1) |

## Claude Code

### Stream shape (2.1.310)

NDJSON on stdout, every line carries `session_id`. Order for a plain turn: N x `system/hook_started` +
`system/hook_response` (the user's SessionStart hooks), `system/init`, `system/commands_changed` (huge), optional
`system/thinking_tokens`, `assistant` (content blocks: `thinking` with empty text + `signature`, `text`, `tool_use`),
`user` (tool results; `tool_result_meta[].permission_decision` says who allowed it), `rate_limit_event`,
`system/post_turn_summary`, and finally `result`.

* `--session-id <uuid>` is honoured (`init.session_id` and `result.session_id` equal it).
* `result`: `subtype` (`success` | `error_during_execution`), `is_error`, `result` (final text), `stop_reason`,
  `terminal_reason` (`completed` | `aborted_streaming` | `api_error`), `total_cost_usd`, `usage`
  (`input_tokens`, `output_tokens`, `cache_*`, `output_tokens_details.thinking_tokens`), `modelUsage`,
  `permission_denials[]` (`{tool_name, tool_use_id, tool_input}`), `num_turns`.
* The model alias `haiku` resolved to `claude-haiku-5-5`, `opus` to `claude-opus-5-5`.
* **`result` can lag the answer by a long time on this machine.** `assistant` text and `post_turn_summary` arrive
  within seconds; `result` came 16-63 s after launch for a bare "say hi" (the user's Stop/SessionEnd hooks and
  plugins are the likely cause; not measured per hook). Two runs hit a 60 s / 100 s alarm with the answer
  present and no `result` yet. A think's 35 s idle cap must be counted from the last event, and the answer text
  of the final `assistant` message is usable if `result` is slow.
* `init.tools` lists the sub-agent tool as `Task`, but the `tool_use` block for a sub-agent is named **`Agent`**
  (input: `description`, `subagent_type`, `prompt`).
* `init.mcp_servers` includes every user/plugin/claude.ai connector unless `--strict-mcp-config` is passed.

### Prompt-tool run (the throwaway stdio MCP server)

`--mcp-config <file> --strict-mcp-config --permission-prompt-tool mcp__spk__approval_prompt` with a ~20-line
Node stdio server (scratch dir, not committed) whose `approval_prompt` logs its input and replies
`{"behavior":"allow","updatedInput":<input>}` as a single `text` content block (or
`{"behavior":"deny","message":"Denied by spike"}`).

Exact `tools/call` the server received (read-only commands such as `printf` are auto-accepted by Claude's own
"subcommandResults" rule and never reach the tool; `touch` does):

```json
{"method":"tools/call","params":{"name":"approval_prompt","arguments":{"tool_name":"Bash","input":{"command":"touch spike-ok","description":"Create file spike-ok"},"tool_use_id":"toolu_01CifBeBSg5GStkkRAA9ZLXH"},"_meta":{"claudecode/toolUseId":"toolu_01CifBeBSg5GStkkRAA9ZLXH","progressToken":2}},"jsonrpc":"2.0","id":2}
```

Before that the server saw, in order: `server/discover` (a probe with `id: "server-discover-probe-1"` and
`_meta.io.modelcontextprotocol/protocolVersion: "2026-07-28"`; ignoring or erroring is fine), `initialize`
(`protocolVersion: "2025-11-25"`, clientInfo `claude-code`), `notifications/initialized`, `tools/list`.

* Allow: tool runs; `tool_result_meta[].permission_decision` = `{decision:"accept", source:"user_temporary"}`.
* **Deny**: the `user` tool_result is `{content:"Denied by spike", is_error:true}`; the model then **keeps going**
  (it explained the denial and finished); `result` is `success` and lists the call in `permission_denials`.
  A deny never ends the run by itself, so Yuri must SIGINT after a deny (as designed).

### (a) `--settings <file>` `permissions.allow`

**Yes.** With `{"permissions":{"allow":["Bash(touch settings-ok)"]}}` the second call ran with
`permission_decision {decision:"accept", source:"config", reason_type:"rule"}` and **never reached the prompt
tool** (server log has exactly one `tools/call`). The user's and managed settings stay in force alongside it
(not isolated), so a user allow rule can also bypass the card. -> `persistsAlways: true`.

### (b) `Task` sub-agent calls and the prompt tool

**Yes, they reach it.** Run: `--tools Bash,Task`, prompt to launch a general-purpose sub-agent that runs
`touch sub-ok`. The sub-agent's Bash call arrived at `approval_prompt` (stream lines carry
`parent_tool_use_id` = the `Agent` tool_use id) and the deny came back to the sub-agent. Other facts: the
sub-agent was launched **asynchronously** ("Async agent launched successfully"), the top-level `result` was
emitted while it was still running, and the `claude` process did not exit on its own within 100 s afterwards.
-> No capability change for (b) (the answer is yes). Keep the brief's profile rule anyway (thinks never spawn
sub-agents): deny **both `Task` and `Agent`** in readonly profiles (untested which name `--disallowedTools`
matches); in job profiles sub-agents ask on screen. After `result`, kill the process group.

### (c) SIGINT mid-turn

SIGINT to the process group while a Bash tool_use was pending: `result` **was emitted** with
`subtype:"error_during_execution"`, `is_error:true`, `terminal_reason:"aborted_streaming"`,
`stop_reason:"tool_use"`; exit code 0, ~1 s after the signal.

### (d) `--tools "" --strict-mcp-config`

`init.tools == []` and `init.mcp_servers == []` (skills/agents/slash commands are still listed, they are not
tools). With `--max-turns 1` the run answered normally. -> summary profile is feasible.

### (e) `--resume` after `-p`

Yes: `--resume <id>` after a `-p` run kept the history (it answered what the first message was) and kept the same
`session_id`.

### (f) Not logged in / usage limit

Not logged in (`CLAUDE_CONFIG_DIR=<empty dir>`): exit **1**; stream = `init`, one `assistant` message
(`model:"<synthetic>"`, text `Not logged in · Please run /login`), `result` with `is_error:true`,
`subtype:"success"` (sic), `terminal_reason:"api_error"`, `result:"Not logged in · Please run /login"`,
`api_error_status:null`, zero usage. Detect via `is_error` + that text. **Usage limit could not be forced**; every
turn carries a `rate_limit_event` (`rate_limit_info.status:"allowed"`, `rateLimitType:"five_hour"`,
`resetsAt`, `utilization`, `overageStatus`), so a refusal should show a non-`allowed` status there and/or an
`is_error` result with `terminal_reason:"api_error"`; this is inferred from the fields, not observed.

### (g) `--append-system-prompt-file`

Exists and works on a fresh session (file said "end every reply with PINEAPPLE" and the reply did). **On
`--resume` it was ignored** (`--system-prompt-snapshot on` is the default: the prompt is recorded on the first
request and reused verbatim on resume). -> flag decision: use it (brief in a file). For resumed runs the brief
will be stale unless `--system-prompt-snapshot off` is passed (flag exists per `--help`, not run).

### (h) `--effort`

`claude --help`: `low|medium|high|xhigh|max`. `--model haiku --effort low`: accepted silently (answer normal,
`thinking_tokens: 0`; cannot tell if it changed anything). `--model opus --effort max`: accepted
(`thinking_tokens: 135`). `--effort bogus`: **warning on stderr only** (`Unknown --effort value 'bogus' —
ignoring it and using the default effort`), run succeeds. -> never a failure; pass tier efforts freely.

## agy 1.4.7

`agy --version` -> `1.4.7`. `agy update --help` prints only `Usage of update:` (no flags) and `agy changelog` tops
out at 1.4.7, so the CLI cannot say whether a newer build exists without updating; not run. `agy models`:
`gemini-3.8-flash-high|medium|low`, `claude-sonnet-4-6`, `claude-opus-4-6-thinking`, `gpt-oss-120b-medium`.

### Stream shape

stdout NDJSON with `event` = `init` | `step_update` | `result`.
`init`: `conversation_id`, `init.{model,cwd,tools[60 names],permission_mode}` (`permission_mode` read
`request-review` for every run whatever `--mode` was passed). `step_update`: `{conversation_id, step_index, state:
ACTIVE|DONE|ERROR, step_type: user_input|agent_response|tool, text_delta?, tool_name?, tool_info?{name,
parameters, output|error}, duration_seconds?, usage?}`. Text streams as `text_delta` on `agent_response` ACTIVE
steps; the DONE step adds a trailing `"\n"` delta and `usage`. `result`: `{conversation_id, status
SUCCESS|ERROR, response, duration_seconds, num_turns, usage{input,output,thinking,cache_read,total tokens},
error?, denied_actions?}`. No cost field. Runs took 3-5 s for "say hi" (17 s wall with startup).

### (i) PreToolUse hook headless, and holding for a human

**Yes, it fires in `-p`, and it can hold.** With the real installed bridge and `YURI_AGY_JOB=brain_spiketool`,
`YURI_AGY_URL=http://127.0.0.1:<port>` pointing at a scratch HTTP server standing in for `/agy/approve`
(held the request **35 s**, i.e. longer than agy's 30 s default, then answered `{"decision":"auto_approve"}`): the
`run_command` step stayed ACTIVE 35.2 s, then ran (`touch` created the file), `status: SUCCESS`. A **deny**
(`{"decision":"deny","reason":"Denied by spike"}`) gave a tool step `state:"ERROR"`,
`error:{type:"TOOL_ERROR", message:"tool call denied by pre-tool hook: Denied by spike"}`, the model relayed it, and
`status` was still `SUCCESS` with exit 0 (the file was not created). Holding >= 120 s was not run (35 s only; the
installed hook declares `timeout: 150`). **SIGINT during a hold**: see (n); no bridge `curl` was left running.
Body POSTed by the bridge (job id is hex-percent-encoded; auth header present, value not recorded):

```json
{"artifactDirectoryPath":"~/.gemini/antigravity-cli/brain/<conv>","conversationId":"<conv>","lastUserInput":"<prompt>","modelName":"gemini-3.8-flash-low","stepIdx":2,"toolCall":{"args":{"CommandLine":"touch agy-ok-hold","WaitMsBeforeAsync":5000,"toolSummary":"Touch agy-ok-hold"},"name":"run_command"},"transcriptPath":"~/.gemini/antigravity-cli/brain/<conv>/.system_generated/logs/transcript_full.jsonl","workspacePaths":["<cwd>"]}
```

`conversationId` is in the hook body, so a brain can bind the session from the first approval even before `init`.
-> `approvals: 'shell-only'` stays (decision is yes).

### (j) Per-run / workspace-scoped MCP config

`agy mcp add` has no scope flag (user-level `mcp_config.json` only) and is never used. **But a workspace file
works:** `<cwd>/.agents/mcp_config.json` (same `{"mcpServers":{name:{command,args,env}}}` shape) was picked up
in headless `-p` with no trust prompt: agy spawned the stdio server (`initialize` as `antigravity-client`,
`tools/list`), cached its schema under `~/.gemini/antigravity-cli/mcp/<server>/` (agy's own cache; I removed the
`spkping` dir my run created), and exposed it through the generic `call_mcp_tool {ServerName, ToolName, Arguments}`.
**Without an allow rule the call is auto-denied**: `result.denied_actions:[{action:"mcp",display_name:
"CallMcpTool"}]`, `response:""`, exit 0, stderr `jetski: no output produced — a tool required the "mcp"
permission that headless mode cannot prompt for ... Add an allow-rule under permissions.allow in settings.json`.
**A workspace hook removes the need for the user's allow rule**: `<cwd>/.agents/hooks.json` with
`{"<name>":{"enabled":true,"PreToolUse":[{"matcher":"call_mcp_tool","hooks":[{"type":"command","command":"...",
"timeout":10}]}]}}` printing `{"decision":"auto_approve"}` made the call succeed (`pong-from-spike`). The hook's
stdin carries `toolCall.args.ServerName/ToolName/Arguments`, so it can approve only Yuri's server. Open points:
this needs a Yuri-owned directory as the run's cwd (project-folder jobs would otherwise get `.agents/` written
into the user's repo; `--add-dir <project>` with a temp cwd was not tried); only stdio was tested (an http server
with the per-run bearer would keep the secret out of argv/env; untested). -> `yuriTools: true` is feasible,
gated on a Yuri-owned temp cwd; keep `yuriTools: false` for runs that must execute in the user's own project
folder until `--add-dir` is verified.

### (k) Tool-free run switch

No flag (`agy --help` has none). **Partial workaround:** a custom agent file
`<cwd>/.agents/agents/<name>.md` with frontmatter `excludeDefaultComponents: true` + `--agent <name>`: the model
said it had only `manage_task` (background-task management) and refused `touch`; `init.tools` still listed all 60
names, so this is the model's self-report, not an enforced tool list, and `manage_task` remains. -> keep
`toolFreeRuns: false` (summaries skip agy); the custom-agent route is a candidate follow-up, not a decision.

### (l) `--effort`

`--help`: `low|medium|high|xhigh|max`. It only works on the **base** model id:

| Invocation | Result |
|---|---|
| `--model gemini-3.8-flash --effort high` | OK, `init.model:"gemini-3.8-flash"` |
| `--model gemini-3.8-flash` (no effort) | OK, server default (thinking tokens used) |
| `--model gemini-3.8-flash-low --effort high` | **fatal**: `invalid model selection (...): --model gemini-3.8-flash-low conflicts with --effort=high` |
| `--model claude-sonnet-4-6 --effort max` | **fatal**: `--effort is not supported for model "claude-sonnet-4-6"` |
| `--model claude-opus-4-6-thinking --effort high` | **fatal**: `--effort is not supported for model "claude-opus-4-6-thinking"` |
| `--effort bogus` | **fatal**: `invalid --effort "bogus" (valid: low, medium, high, xhigh, max)` |

Fatal shape: exit **1**, stderr `error: invalid model selection (...)`, stdout a single `result`
`{conversation_id:"", status:"ERROR", error:"<same text>", num_turns:0}`; no `AGY_ERROR` line. -> for agy the tier
IS the model id (`gemini-3.8-flash-low` fast, `gemini-3.8-flash-high` deep, `claude-opus-4-6-thinking` max) and
**no `--effort` is passed** with any of them; the brief's defaults "low/high/high" must not be sent as flags.
`--effort` is only legal with `gemini-3.8-flash`; an unsupported effort is dropped with an Activity note.

### (m) Not signed in / quota

Not signed in (`HOME=<empty dir>`): exit **1**; stderr `Authentication required. Please visit the URL to log in:
<accounts.google.com OAuth URL ...>`; stdout `result` `{status:"ERROR", error:"authentication failed or timed
out", conversation_id:"", num_turns:0}`. **Never log raw agy stderr** (it holds a login URL). Not exit 3 and no
`AGY_ERROR`. **Quota hit could not be forced**; changelog says: `-p` runs that end on a model/agent error exit 3
and print `AGY_ERROR: {...}` (canonical status, HTTP/gRPC code, retryability) on stderr; an exhausted individual
quota is reported at once; "Your AI credits balance ..." message when plan quota and credits are gone. Treat
`result.status == "ERROR"` OR exit 3 OR `AGY_ERROR` OR exit 1 + `authentication`/`invalid model` as failures, then
classify by text.

### (n) SIGINT

SIGINT to the process group while a `run_command` was pending the hook (6 s into a 90 s hold): `result` **was
emitted** with `status:"ERROR"`, `error:"interrupted"` (**not** `INTERRUPTED`), exit **1**, 0.3 s after the signal,
stderr `error: interrupted`; usage of the finished steps is still reported. Match on `error == "interrupted"`.

### (o) The existing `yuri-approvals` hook on 1.4.7

Verified: `~/.gemini/config/hooks.json` (read only) contains `yuri-approvals` (`enabled:true`, `PreToolUse`
matcher `run_command`, command `~/.yuri/bin/yuri-agy-approve`, timeout 150) next to the user's `agent-notch`
hook (which `AGENT_WATCH_SKIP=1` silences), and the bridge file exists. With `YURI_AGY_JOB`/`YURI_AGY_URL`/
`YURI_AGY_TOKEN` set, it **fired for `-p` runs on 1.4.7**, posted the body shown in (i) to `/agy/approve?job=<hex>`,
and honoured both `auto_approve` and `deny`. With the variables unset it is a no-op by design (not re-run). The
hook body has gained keys since 1.4.3 (`lastUserInput`, `modelName`, `stepIdx`, `transcriptPath`,
`workspacePaths`, `artifactDirectoryPath`); the handler should ignore unknown keys.

## opencode v2 (Step 3): `model.variant`

From the installed `@opencode/client` 2.1.2 types (live check failed: `opencode models` against the user's
2.1.4 service returned `ServiceUnavailableError: Location plugins did not finish activating`):

* **`session.prompt` does not take a model or variant** (`SessionPromptInput` = `sessionID`, `id`, `text`, `files`,
  `agents`, `skills`, `metadata`, `delivery`, `resume`).
* The variant is set on the **session**: `session.create({ model: { id, providerID, variant? } })` and
  `session.switchModel({ sessionID, model: { id, providerID, variant? } })`. `ModelRef = {id, providerID,
  variant?}`; messages already carry `"variant": "default"` (see `brain/__fixtures__/v2/*.json`).
* Variants are listed on the **model**, `model.list()` -> `ModelInfo.variants: Array<{id, settings?, headers?,
  body?}>` (not on `provider.list`'s `ProviderInfo`). CLI form: `opencode run --model provider/model#variant`.
* Not verified live: which models of the user's setup actually have variants, and whether `variants[].id` values
  map to effort names (`low`/`high`).

## Rulings for later tasks

Claude
* (a) yes -> `persistsAlways: true` (Yuri-owned `--settings` file; user/managed settings still also apply).
* (b) yes, sub-agent calls reach the prompt tool -> no flag change; still deny `Task` **and** `Agent` in thinks /
  readonly profiles by the global "thinks never spawn sub-agents" rule; kill the process group after `result`.
* (g) yes -> brief via `--append-system-prompt-file`; resumed runs keep the first run's prompt unless
  `--system-prompt-snapshot off` (verify in the adapter's live test before relying on a changed brief).
* (h) accepted, never fails -> pass tier efforts (`low` on haiku, `max` on opus); invalid values only warn.
* Also: `--session-id` honoured; `result` may lag minutes behind the text (idle/hard caps from last event);
  `--tools "" --strict-mcp-config` gives a truly tool-free summary run.

agy
* (i) yes (fires headless, held 35 s, deny = soft SUCCESS) -> `approvals: 'shell-only'`; `'none'` only when the
  hook is not installed.
* (j) yes via workspace `.agents/mcp_config.json` + workspace `.agents/hooks.json` (`call_mcp_tool` matcher
  auto-approve) -> `yuriTools: true` **only for runs in a Yuri-owned temp cwd**; `false` for runs that must execute
  in a project folder until `--add-dir` is verified.
* (k) no switch -> `toolFreeRuns: false` (custom-agent `excludeDefaultComponents` is an unverified candidate).
* (l) `--effort` only with base `gemini-3.8-flash`; the tier is the model id; **never pass `--effort` with
  `-low/-medium/-high` variants or `claude-*`** (fatal) -> agy tiers carry no effort flag.
* (o) verified on 1.4.7 -> keep reusing the existing hook; ignore unknown body keys.
* Also: failures are `result.status:"ERROR"` + exit 1 (auth, bad model, interrupted) or exit 3 + `AGY_ERROR`;
  interrupted = `error:"interrupted"`; never log raw stderr (login URL); `init.permission_mode` ignores `--mode`.
