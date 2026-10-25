# Pluggable brain — Claude Code and Antigravity (agy) first

**Date:** 2026-10-25 · **Status:** design, approved direction · **Plans:** `docs/superpowers/plans/2026-10-25-pluggable-brain.md` (foundation + integration), lanes `…-lane-claude.md` and `…-lane-agy.md`
**Learnings:** `docs/thinkers/adapter-playbook.md` (updated by every task; read it before any new agent)

## Why

Yuri's brain is hard-wired to her private opencode server. On 2026-10-24 every think failed with
`provider-unavailable`: the only thinker model was OpenCode's free `nemotron-3.5-super-vl-free`, its free
allowance ran out, and the only fallback (opencode's default model) hit the same wall. The user has Claude
Code, Gemini CLI and agy installed and wants to choose which agent is her brain — with the **same** behaviour
she has on opencode today, not a reduced "think-only" mode. Claude Code and agy (Antigravity CLI, the only free
personal-account path to Gemini since Gemini CLI's free login ended on 2026-06-18) are built first, in parallel;
Codex and others follow the same contract later.

## Decisions (user, 2026-10-25)

1. **Runtime: the `claude` CLI** (`claude -p … --output-format stream-json`), spawned per run like today's
   Claude Code jobs. Uses the user's own Claude login; no new npm dependency. (The Agent SDK was rejected:
   its docs ask SDK-built products to use an API key, not a claude.ai login.)
2. **Her runs load the user's own `~/.claude` setup** (plugins, skills, CLAUDE.md, hooks, MCP) — the same rule
   as opencode (ruling 13). `ECC_GATEGUARD=off` and `AGENT_WATCH_SKIP=1` keep the user's hooks quiet for her.
3. **One brain choice switches everything**: thinks, roll-ups, her own jobs (`dispatch_subagent` with no named
   worker), routine runs and project studies. **Fallbacks may cross agents** (e.g. Claude → opencode).
4. **agy (latest, 1.4.7 at time of writing) is the Google brain**, spawned as the official binary only — never
   reading or reusing its stored OAuth token (accounts were suspended for that). The Google AI SDK was rejected
   for now: on the free tier it shares the API-key quota with voice (CLAUDE.md §6) and Yuri would have to build a
   whole coding agent; revisit only with a paid key.

## Non-goals (this phase)

- Gemini CLI (no free personal path any more), Codex, the Google AI SDK as a brain (contract and playbook are
  ready for them).
- Changing **workers**: "use Claude Code / agy for…" still dispatches a plain worker job exactly as today.
- The opencode web window (`open_opencode`) has no Claude/agy equivalent; it stays opencode-only.
- Writing to the user's own agent configs (`~/.claude/settings.json`, agy's `settings.json`, `agy mcp add`): never.
  Anything Yuri needs per run is passed per run or kept in a Yuri-owned file.

## Compatibility rule

**With no `ai.brain` in `config.json`, nothing changes.** The resolved brain list is `[{agent:'opencode', …ai.thinker}]`
and every code path runs the current `OpencodeBrain` byte-for-byte (same messages, sessions, cards, spend,
Activity entries). All existing tests stay green without edits other than import paths.

## Architecture

```
tool-agent / period-roller / job-manager / server / endpoint
                    │  (only the Brain interface)
              BrainRouter  ── resolves ai.brain → ordered BrainChoice[]
              │        │      routes ids (permission / form / session) to the owning brain
      OpencodeBrain   ClaudeBrain   AgyBrain   (later: CodexBrain, …)

      shared by every CLI brain: BrainRuns (per-run token ↔ session registry), RunApprovals (cards),
      RunQuestions (forms), BRAIN_TOOLS on the loopback endpoint
```

### `Brain` interface (`apps/daemon/src/brain/brain.ts`)

Exactly the surface callers use today (inventory 2026-10-25), nothing opencode-specific:

| Member | Contract (unchanged from opencode) |
|---|---|
| `id: BrainId` (`'opencode' \| 'claude' \| 'agy'`) | |
| `capabilities: BrainCapabilities` | what the router may send it (below) |
| `status: BrainStatus` / `setOnStatusChange` / `warm()` / `shutdown()` | `warm` never throws |
| `attemptThink(req)` → `{ text, sessions }` | throws `BrainUnavailable` (provider/usage limit, not installed, unreachable) or `BrainTimeout`; returns `DECLINED` text on a reject |
| `summarise(text, maxChars, {timeoutMs})` → string | throws on any failure (roller relies on it) |
| `runJob(task, cwd, opts)` → string | same options and throws as today (`AbortError`, `JobDeclined`, timeout, error); `onSession` fires **before** the first prompt |
| `takeUsage(ids)` / `reopenUsage(id)` / `onSpend` | `Usage` from `spend/usage.ts` |
| `onPermission` / `onPermissionResolved` / `listPermissions` / `replyPermission` | `PermissionRequest` cards, unchanged shape |
| `onForm` / `onFormResolved` / `listForms` / `replyForm` | `YuriForm`, ids `yuri-form-…` |
| `sessionInfo` / `sessionKind` / `sessionWorkers` / `digestSession` | |
| `openInTerminalCommand(sid, dir)` → `{command, env}` \| null | |
| `listModels()` → `BrainModelOption[] \| null` | |

`consult(task, context, opts)` (never throws, returns a spoken string) moves to `BrainRouter`, built on
`attemptThink` across the brain list. Its spoken failure strings are today's, word for word.

### Config (`packages/shared-types/src/config.ts`)

```ts
type BrainChoice =
  | { agent: 'opencode'; providerID?: string; modelID?: string }
  | { agent: 'claude'; model?: string };            // alias or full id; default 'sonnet'
interface AiConfig { …; brain?: { primary: BrainChoice; fallbacks?: BrainChoice[] } }
```

`resolveBrainChoices(config)`: `ai.brain` when valid, else `[{agent:'opencode', ...ai.thinker}]` plus today's
same-provider `ai.thinker.fallbacks` (opencode keeps its own inner model chain). Unknown agents are dropped
with one Activity error. Max 4 entries. `update_settings` accepts `brain` (validated; answered by
`settings_config` as today).

### Routing

- **Thinks / roll-ups:** try each choice in order; `BrainUnavailable` or `BrainTimeout` (think only) moves to
  the next; Activity gets today's "answered after fallback" entry with the agent named in each trace line.
- **Jobs / routines / studies:** run on the **first available** brain (status not `failed`); no mid-job
  fallback (a job's side effects make a silent re-run unsafe). A job records `agent` = the brain that ran it.
- **Ids:** opencode permission ids (`per_…`) and form ids stay as they are. Claude ids are `cperm_<uuid>`
  and `yuri-form-cq_<uuid>`. `handlePermissionReply` keeps its order (`aw-` → `yuri-` → brain); the router
  dispatches the brain step by prefix.

### Capabilities — so a partial brain is used only where it is safe

```ts
interface BrainCapabilities {
  toolFreeRuns: boolean;          // can run with NO tools at all → may do roll-ups (summary)
  approvals: 'cards' | 'shell-only' | 'none';  // can route tool approvals to Yuri's cards
  yuriTools: boolean;             // Yuri's MCP tools (memory, connectors, ask, notify, delegate) reach it
  chooseSessionId: boolean;       // id known before spawn (else captured from the first event)
  reportsCost: boolean;           // else tokens only, cost null
  persistsAlways: boolean;        // an "Always" answer can be kept in a Yuri-owned place
}
```

The router skips a brain for work it can't do safely, and moves to the next choice:
- **Roll-ups** need `toolFreeRuns`.
- **Routine runs in allow mode** need `approvals !== 'none'` (the grant decides through the approval channel).
- **Jobs** (`default` profile, may edit) need `approvals !== 'none'`.
- **Thinks** run anywhere (read-only).
A skipped brain is named in the Activity trace ("agy skipped: no tool-free mode for roll-ups"). If no configured
brain can do the work, opencode is the implicit last resort when it is ready; otherwise the work fails with today's
message. Cards show `canAlways: false` when `persistsAlways` is false.

## AgyBrain — Antigravity CLI

| Concern | agy (≥ 1.4.7) |
|---|---|
| Run | `agy -p <prompt> --output-format stream-json --model <m> [--effort <e>] --mode <mode> --print-timeout <cap>` per run; `--conversation <id>` to resume. Detached process group, `.on('error')`. |
| Session id | Not choosable: captured from `init`/`step_update` `conversation_id`; `onSession` fires on capture, and approvals that arrive before it are held until it is bound (`chooseSessionId: false`). |
| Profiles | readonly → `--mode plan`; default → `--mode accept-edits`; routine-allow → `accept-edits` with the grant deciding via the hook; summary → **not supported** (`toolFreeRuns: false`) unless the spike finds a tool-free switch. |
| Approvals | Reuse Yuri's **existing** agy approval hook (`apps/daemon/src/agy/approval-hook.ts`: the `yuri-approvals` PreToolUse hook on `run_command` in `~/.gemini/config/hooks.json`, installed with the user's consent from the Tools view, verified on a real agy). A brain run sets `YURI_AGY_JOB=brain_<run id>` (+ `YURI_AGY_URL`/`YURI_AGY_TOKEN` as agy jobs do today); the `/agy/approve` handler routes `brain_` ids to `RunApprovals` (same cards). Shell is the only hooked tool → `approvals: 'shell-only'`; edits follow `--mode`. Hook not installed → `approvals: 'none'` at runtime and Settings offers "Install agy approvals". Unanswered asks in headless are **soft-denied with exit 0** — the adapter reads `status` and stderr, never the exit code alone. |
| `always` | `persistsAlways: false` (agy's allow list lives in the user's own settings file); "Always" answers as once. |
| Yuri tools | MCP works headless per the changelog, but agy has no per-run MCP flag. Only if the spike finds a per-run / workspace-scoped config Yuri can own (e.g. a temp workspace file) does agy get `yuriTools: true`; otherwise her memory brief is in the prompt and `yuriTools: false`. Never `agy mcp add`. |
| Questions | Through `yuri_ask_user` only when `yuriTools`; otherwise none (questions can't be asked). |
| Brief | Prepended to the prompt (no system-prompt flag). |
| Usage | `result.usage` tokens (incl. thinking), **cost null** (`reportsCost: false`). |
| Status | `agy --version` → ready (min 1.4.7; older → `failed` "Update Antigravity CLI"); exit 3 + `AGY_ERROR` or a quota message → `BrainUnavailable` (quota hits are reported at once, 1.3.3). |
| Models / tiers | From `agy models` (cached 1 h). Defaults: fast `gemini-3.8-flash-low`, deep `gemini-3.8-flash-high`, max `claude-opus-4-6-thinking`; `--effort` per tier (`low…max`; 1.3.4: no `--effort` → the model's default). |
| Caps / abort | `--print-timeout` = hard cap; SIGINT → `status: INTERRUPTED`; group SIGTERM after 5 s. |
| Open in terminal | `agy --conversation <id>` in the run's cwd (id validated). |
| Digest | From the `step_update` tool steps kept during the run (agy transcripts are not read). |
| Env | `AGENT_WATCH_SKIP=1` (inherited) plus `YURI_AGY_JOB`/`YURI_AGY_URL`/`YURI_AGY_TOKEN` (existing bridge contract); Yuri never touches agy's OAuth files. |

## Model tiers — fast / deep / max (user, 2026-10-25)

**This is part of the `Brain` contract for every thinker agent** (opencode, Claude Code now; Gemini CLI, Codex
and any later one): an adapter is not complete until it can run a given tier's model per run and has a default fast
and deep model. A **max** model is optional per agent; without one, max runs as deep. Tier choice lives in the router, once, so every brain gets the same decision for free.

Every brain choice has up to three models: **fast**, **deep** and **max** (heavy coding and architecture). Each run
picks a tier; the brain runs that tier's model.

```ts
type BrainChoice =
  | { agent: 'opencode'; providerID?: string; modelID?: string;
      fast?: { providerID: string; modelID: string }; max?: { providerID: string; modelID: string } }
  | { agent: 'claude'; model?: string; fastModel?: string; maxModel?: string };
    // Claude defaults: fast 'haiku', deep 'sonnet', max 'opus' ('fable' selectable)
// AiConfig.brain.smartTiers?: boolean   (default true; false = always deep, today's behaviour)
```

**Who decides — no extra model call** (CLAUDE.md §6):
1. **The voice model already decides to call `think` / `dispatch_subagent`**, so both get an optional
   `depth: 'quick' | 'deep' | 'max'` with a one-line rule in their descriptions ("quick: a lookup, a short fact
   check, a one-step answer; deep: analysis, comparison, planning, research, anything multi-step; max: a large build,
   multi-file refactor, migration, architecture, hard debugging, or when the user asks for your best model").
   Free: same tool call.
2. **No `effort` given → a daemon heuristic** `thinkTier(task)` (pure, tested): `quick` only when the task is short
   (≤ 160 chars) AND has no deep signal (compare, analy, plan, design, research, debug, architect, review, write,
   code, why, pros and cons, step by step, trade-off, strategy); otherwise `deep`. Unsure → deep.
3. **Fixed by kind:** roll-ups (`summary`) → fast; project studies → deep; jobs and routine runs → deep
   (they may change things). `dispatch_subagent` may pass `depth: 'quick'` for an explicitly small job.
4. **Max, only for heavy coding:** a job reaches max by `depth: 'max'`, or by `jobTier(task, cwd)` when the cwd is
   one of the user's project folders AND the task carries a heavy-coding signal (implement, refactor, migrate,
   build the feature, rewrite, port, architecture, redesign, end-to-end). **A think reaches max only by an explicit
   `depth: 'max'`** — never by heuristic, so a casual question never lands on the most expensive model. Routine runs
   never reach max unless the routine explicitly sets `depth: 'max'` (none do by default).
5. **Escalation and step-down:** a quick think that fails, times out, or returns empty is retried **once on the same
   brain's deep model** before any cross-agent fallback (`claude/haiku (quick) failed → claude/sonnet (deep)`). A max
   run whose model is unavailable (usage limit, not offered) **steps down to deep** on the same brain, then falls
   back across agents as usual (`claude/opus (max) unavailable → claude/sonnet (deep)`).
6. **Budget:** max runs pass the same over-budget gate as every think/job (one card per day); nothing about max
   bypasses it.
7. `smartTiers: false`, a brain with no fast model, or no max model → that tier runs as deep (exactly today).

The chosen tier and model are recorded on the Activity entry and the spend row's label, so the Spending panel shows
what the cheap path saved. Opencode's fast model is picked in Settings from its own model list; it keeps its
same-provider fallback chain for the deep model only.

### Reasoning effort per tier (user, 2026-10-25)

Each tier is a **model plus a reasoning effort**, the same knob the CLIs expose:

```ts
type ReasoningEffort = 'default' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';   // 'default' = pass nothing
interface TierModel { model: string; effort?: ReasoningEffort }   // opencode: model = "provider/model"
// BrainChoice gains tiers?: { fast?: TierModel; deep?: TierModel; max?: TierModel }
// (the flat model/fastModel/maxModel and fast/max fields above are read as tiers.* when tiers is absent)
```

- **Defaults (Claude Code):** fast `haiku` / `low`, deep `sonnet` / `default`, max `opus` / `high` (`max` selectable — it
  is the most expensive setting, so it is opt-in).
- **Per-run override:** `think` and `dispatch_subagent` take an optional `effort` (`low | medium | high | max`) for
  "think hard about this" / "just a quick look"; it overrides the tier's effort for that run only. No extra model call.
- **How each agent applies it (adapter's job):**
  - Claude Code: `--effort <level>` (2.1.310 offers low, medium, high, xhigh, max).
  - opencode: the model's **variant** (`provider/model#variant` in v2's `model.variant`), only when that model lists
    a variant with that name (`listModels` returns variants); otherwise the model runs at its default and the
    Activity entry says the effort was not available for that model.
  - A later agent with no reasoning control ignores it; it never fails a run.
- Activity and the spend label show it: `claude/opus (max, effort high)`.

## ClaudeBrain — mapping every opencode behaviour

| opencode today | Claude Code brain |
|---|---|
| Private server, sessions | One `claude -p` process per run, `--session-id <uuid>` chosen by Yuri (so `onSession` fires before spawn). Follow-ups/resume: `--resume <id>`. Runs detached in their own process group; `.on('error')` always set. |
| Root session per folder, `metadata.yuri` | A daemon-side **session registry** (`brain/claude/sessions.ts`): `{sessionId, kind, cwd, title, jobId?, routineRunId?, workers?, runToken, startedAt}`, kept in memory and persisted to `~/.yuri/claude-brain/sessions.json` (0600, last 500) so `sessionInfo`/`digestSession` survive a restart. |
| Profiles (`permission-profiles.ts`) | `claudeProfileArgs(profile)`: **readonly** = `--permission-mode default`, `--disallowedTools Edit Write MultiEdit NotebookEdit Task AskUserQuestion`; **default** = `--disallowedTools AskUserQuestion`; **routine-allow** = readonly minus the edit denies (edits ask → grant); **summary** = `--tools ""`, `--strict-mcp-config` with no MCP config, `--max-turns 1`. Every profile except summary adds `--allowedTools mcp__yuri` and `--permission-prompt-tool mcp__yuri__approval_prompt`. |
| `yuri` plugin context hook (brief) | The same brief text (`plugin-routes` `brief` builder) passed with `--append-system-prompt-file <0600 temp file>`; `''` for summary. |
| `yuri` plugin tools (`recall`, `remember`, `person`, `notes_search`, `note_read`, `note_update`, `notify`, `ask_user`, `delegate`) | Served as MCP tools `yuri_*` on the loopback endpoint to a new consumer **`Yuri (Claude)`**, by the SAME handlers as `/plugin/*` (one shared handler table). `remember` tags `(via Claude Code)`. |
| `yuri` MCP (connectors) | Same endpoint, same hub tools + meta tools, per-run `--mcp-config` (0600, deleted at run end). |
| Consumer identity / session from `_meta` | **Per-run bearer token** (random, revoked when the run ends) → registry → `{sessionId, kind}`. No header is trusted for identity. `yuri_session`/`yuri_grant` args are still stripped. |
| Approvals (`permission.asked` → card) | `approval_prompt` called by Claude for consumer `Yuri (Claude)` → `PermissionRequest` (`cperm_…`, `who` empty like opencode's, session = Claude session) via `onPermission`; the tool call waits for `replyPermission`. Bash shows the command, edits the path, others the JSON (≤ 2000 chars or denied, as `claude-approval.ts`). |
| `always` (persisted by opencode) | Written as an allow rule to `~/.yuri/claude-brain/settings.json` `permissions.allow` (Yuri-owned, never the user's file), passed with `--settings` on every run. |
| Reject ends the run | Deny is returned, then the run gets **SIGINT**; think → `DECLINED`, job → `JobDeclined`. |
| Forms (questions) | `AskUserQuestion` is disallowed; `yuri_ask_user` creates a `YuriForm` (`yuri-form-cq_…`) through the existing forms path (card, speech gate, snapshot replay); the tool call blocks until `replyForm` or 5 min. |
| Routine allow-mode grant | `grants.bindSession(token, claudeSessionId)` in `onSession`. `approval_prompt` auto-allows (once, logged `auto-approved`, recorded on the grant) every ask of a granted session **except `Bash` and `Task`**, which always ask on screen. Connector writes: the hub looks up the grant by the run token's session (consumer `Yuri (Claude)` is treated like `opencode` here). |
| Summary refusals | Summary runs have no MCP at all; the endpoint also refuses any call whose token maps to kind `summary`. |
| Delegation to workers | `yuri_delegate` → `delegateToWorker`, refused unless the registry lists the worker (same `namedWorkers` rule). |
| Usage tally (`session.step.ended`) | `fromClaudeResult` on the `result` event, booked to the run's session; `takeUsage`/`reopenUsage` same semantics (60 s tombstone). A run killed before `result` books null usage. |
| Status (ready / downloading / version_mismatch / failed) | `ready` after `claude --version` succeeds (cached 10 min; version shown); `failed {detail}` when not installed or a run reports not logged in. No download state. |
| Models list | Static aliases `sonnet`, `opus`, `haiku`, `fable`, `opusplan` plus the configured value. |
| Idle / hard caps | Think: 90 s default (caller), 35 s idle cap counted after the first `assistant` event; job: `timeoutMs` (15 min default). Abort / timeout → SIGINT, then SIGTERM to the group after 5 s. |
| Open in terminal | `claude --resume <id>` in the run's cwd via `launchCommand`/`iterm.openTab` (id validated by the existing regex). |
| `digestSession` | From the transcript (`readTranscript('claude', …)`): final reply + files touched by `Edit/Write/MultiEdit` tool uses; `compacted:false`. |
| Event-stream supervision / reconcile | Not needed: each run is its own process. On daemon start, registry runs still `running` are marked interrupted (no orphan adoption). |

## Live progress — "Yuri is cooking" (user, 2026-10-25)

Every think, job, routine run, study and roll-up is visible while it runs: what stage she is at, for how long, on
which model, and a short live log of what she is doing — so the user always knows a task is in progress and
roughly where it is. No extra model call: it is built from the events each brain already streams.

```ts
type BrainStage = 'queued' | 'starting' | 'thinking' | 'using_tool' | 'waiting_approval' | 'waiting_answer'
                | 'writing' | 'retrying' | 'done' | 'failed' | 'cancelled';
interface BrainProgress {
  taskId: string;               // one per think/job/run, stable across fallbacks
  kind: 'think' | 'job' | 'routine' | 'bootstrap' | 'summary';
  title: string;                // the think topic / job task's first line
  stage: BrainStage;
  detail?: string;              // "Reading src/server.ts", "Running: pnpm test", "Waiting for your OK"
  agent: BrainId; model: string; tier: Tier;   // describeTier label shown as-is
  startedAt: number; updatedAt: number;
  log: Array<{ at: number; text: string }>;    // last 50 user-safe lines (tool names, files, commands — redacted)
}
```

- **Every brain emits stages** from its own stream: opencode (`session.step.started` → thinking, tool parts →
  using_tool, `permission.asked` → waiting_approval, forms → waiting_answer, text → writing), Claude (assistant text →
  thinking/writing, `tool_use` → using_tool, prompt-tool call → waiting_approval, `yuri_ask_user` → waiting_answer),
  agy (`step_update` kinds, hook call → waiting_approval). A fallback/escalation keeps the same `taskId` and shows
  `retrying` with "Claude was busy — trying opencode".
- **Log lines are user-safe:** tool name + file path / one-line command (≤ 120 chars), never tool output, file
  contents, tokens or prompts; grant-shaped text redacted (`job-progress.ts` rules).
- **Daemon → UI:** `brain_tasks` (`{tasks: BrainProgress[]}`), broadcast on change (throttled to 4/s), in the join
  snapshot; finished tasks stay 10 minutes, then drop. UI → daemon: `cancel_brain_task` (`{taskId}`; thinks and jobs).
- **UI:** the Home **In motion** card lists her own tasks first, each with a stage chip, elapsed time, the tier/model
  label and the latest log line; clicking expands the live log. The dock's **Doing** pill shows the live stage text
  ("Thinking — reading server.ts") instead of a fixed "Thinking it through". A `waiting_approval`/`waiting_answer`
  stage links to its card. The orb is unchanged (it already has a thinking state).

## UI

Settings → **Her brain** (replaces "Her thinker"): agent select (only installed agents enabled, with status),
model select per agent (opencode: today's provider/model list; Claude: aliases), up to 3 fallbacks (agent +
model). `thinker_status` gains `agent` and the per-brain status list. Open in terminal works for Claude runs.
"Open opencode window" is shown only for opencode jobs.

## Safety invariants (must hold for every brain)

1. Thinks never edit files or spawn sub-agents; summaries have no tools at all.
2. Shell always asks on screen, grant or not.
3. No credential in argv, prompt or logs; bearer/config files 0600, removed at run end.
4. A model-controlled argument never chooses identity, session or grant.
5. No new `generateContent` calls; Gemini quota untouched.
6. Spend is booked once per run, including failed runs with a `result`.

## Testing

- Unit: config resolution, router fallback and id routing, profile args, stream parsing against a **recorded**
  `claude` 2.1.310 fixture, registry persistence, endpoint consumer + grants, approval/form round-trips — all
  with an injected `spawn`; no test runs a real agent.
- Live (opt-in `YURI_CLAUDE_IT=1`): one think, one summary, one approval round-trip on `haiku`.
- Manual parity walk in the app (`docs/TESTING-claude-brain.md`): think, fallback to opencode, roll-up, job with
  approval + reject, routine in allow mode, project study, question card, open in terminal, spend pill.
