# Brain adapter playbook

Every gotcha met while plugging an agent in as Yuri's brain. **Read this before starting a new adapter
(Gemini CLI, Codex, …)**, and add to it in every task: what you saw, why, and the rule for the next agent.

Format: **Symptom** → **Cause** → **Rule / check**.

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
  exit 0 ≠ done; read `status` and stderr.* MCP now appears to work headless (changelog 1.1.9/1.4.4) but MCP tools
  default to Ask → need `permissions.allow` rules (e.g. `mcp(yuri/*)`) in agy's settings; CLAUDE.md's "agy headless
  denies MCP" may be stale. PreToolUse hooks exist (decisions allow/auto_approve/deny/ask…, 30 s default timeout) —
  whether they fire headless is unconfirmed. Exit 3 + `AGY_ERROR` on API failures; default `--print-timeout` 5 min.
- **agy free quota** is a weekly compute cap with no published numbers; a quota hit is reported at once (1.3.3).
- **Ban risk:** accounts were suspended for reusing Antigravity's OAuth token in third-party tools. *Rule: only ever
  spawn the official binary; never read or reuse an agent's stored tokens.*
- Jules (cloud, repo-bound), ADK (framework, API key), Code Assist / Firebase Studio: not usable as a per-task brain.

## Learned while building

<!-- Each task appends here: date · task · Symptom → Cause → Rule. -->
