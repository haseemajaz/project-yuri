# Yuri harness — design and phased plan (against main after PR #15)

**Date:** 2026-10-25 · **Status:** design, not started · **Baseline:** main `2a6d5b7` (pluggable brain merged)
**Prompt for the coding agent:** `docs/superpowers/plans/2026-10-25-harness-master-prompt.md`
**Background research:** `docs/research/2026-10-25-harness-layer.md` (options, sources, Harness², ACE, Hermes)
**Read first:** `CLAUDE.md` (it overrides this doc), `docs/thinkers/adapter-playbook.md`,
`docs/superpowers/specs/2026-10-25-pluggable-brain-design.md`

## 1. Decision

Build a **thin, Yuri-owned harness inside the daemon, above `BrainRouter`**. No agent framework is adopted
(no pi-ai, Mastra, LangGraph, OpenHands, Agents SDK) unless a later written decision shows a concrete need.
The harness owns what happens *around* a brain run — instructions, evidence, judgement and learning — and leaves
execution to the brains that already exist.

```
Gemini Live (voice: unchanged, owns the turn, no new Gemini calls)
   │ think · dispatch_subagent · routine run · study · yuri_delegate
   ▼
HARNESS (apps/daemon/src/harness/)
   brief      one structured brief per run (goal · context · rules · done · check · reply)
   ledger     run → attempts → outcome, durable, linked to spend/activity/work_log
   policy     rules-first tier/brain choice + evidence from the ledger + per-run budget
   verify     deterministic checks for JOBS; "unverified" is an honest state
   learn      idle-time proposals → on-screen card → versioned harness files → rollback
   ▼
BrainRouter (exists) ── OpencodeBrain · ClaudeBrain · AgyBrain   (native adapters, stay native)
                    └── AcpBrain (new lane, for agents Yuri does not support yet; Gemini CLI first)
```

## 2. What main already provides (do not rebuild)

| Harness need | Already on main |
|---|---|
| One brain contract, capability flags | `brain/brain.ts` (`Brain`, `BrainCapabilities`, `BrainStatus`) |
| Typed brain errors | `BrainUnavailable` (incl. `modelUnavailable`), `BrainTimeout` |
| Rules-first tier choice, no model call | `brain/tiers.ts` (`thinkTier`, `jobTier`, `pickTier`), used by the router |
| Fallback across brains, capability skips, step-down | `brain/brain-router.ts` |
| Per-run progress (taskId, stage, agent, model, tier, log) | `BrainTasks` / `brain_tasks` — **in memory, 10 min** |
| Native Claude Code and agy adapters, run registry, bearer per run | `brain/claude/*`, `brain/agy/*`, `brain/{cli-brains,runs,run-files,run-approvals,run-questions}.ts` |
| One approval channel for every brain | `permission_*` messages, prefix routing in `handlePermissionReply` |
| Permission profiles and routine grants | `brain/permission-profiles.ts`, `routines/*`, plugin `grant.check` |
| Spend per run, daily budget gate | `spend/{usage,ledger,guard}.ts`, `spend_entries` (`source: 'brain-job'` for her CLI jobs) |
| Activity history (7 days), work log, routine runs | `activity_events`, `work_log`, `routine_runs` |
| Idle-time model work with caps | `thread/period-roller.ts` (the pattern the learner copies) |
| Structured prompt precedent | `routines/output.ts buildRunPrompt` (SUMMARY/DETAILS contract) |

## 3. Gaps on main (verified 2026-10-25)

1. **Instructions are thin.** A think is `context --- User request: <task> Answer directly and concisely…`, built in two
   places (`brain-router.ts:443` and `opencode-brain.ts:1421`). No goal, rules, definition of done, check or reply contract.
2. **Context is sent twice to opencode.** `tool-agent.ts:433-443` adds recall + project brief + connectors to the prompt,
   and the plugin `context` hook (`packages/opencode-plugin/src/hooks.ts` → `plugin-routes.ts brief`) adds a brief again on
   every step.
3. **No durable run record.** `BrainTasks` forgets after 10 min; spend rows, activity entries and work-log rows are not
   joined by one id; nothing records whether the user accepted, corrected or re-asked.
4. **The voice side cannot tell success from failure.** `router.consult()` returns a spoken string (`tool-agent.ts:443`);
   `server.ts` regexes the reply to guess.
5. **Policy ignores evidence and cost.** Tier rules are keyword/length only.
6. **No verification.** "Agent returned text" is treated as done.
7. **Learning is memory-only.** `~/.yuri/playbook.md` is hand-written; nothing learns from run outcomes.
8. **Token waste.** The Live capability map repeats tool descriptions already in the declarations; the user's opencode
   plugins (superpowers, ~11k tokens) load into every think and every fallback (ruling 13 — the user's choice).

## 4. Fixed rules for every phase

- `CLAUDE.md` wins over this document. Golden rules apply: typecheck → test → build for every affected package, rebuild
  `packages/*` after editing them, **never commit or push**.
- **No new Gemini `generateContent` call** anywhere in the harness (§6 of CLAUDE.md). Harness model work runs on a brain's
  `fast` tier, only at idle, with daily caps — never in the voice path. Voice must not get slower.
- **opencode, Claude Code and agy stay on their native adapters.** They carry features ACP cannot (opencode: private v2
  server, `yuri` plugin + `evaluate` hook for grants, per-session profiles, `metadata.yuri`, root session per folder, forms,
  per-step cost; Claude: `--permission-prompt-tool`, exact-only Always; agy: the `yuri-approvals` hook). `opencode acp` in
  2.1.2 has no `--server` flag and would attach to the user's own service, which Yuri never uses.
- **Reuse, don't duplicate.** Permissions stay in `permission-profiles.ts` + grants; budgets in `config.json spend` +
  `SpendGuard`; config in `config.json` validated through `settings.ts` (no YAML policy files); ledger rows link to
  `spend_entries`, `activity_events`, `work_log`, `routine_runs` instead of copying them.
- **New WS messages are handled on both sides** (§4 of CLAUDE.md). A new deliberate-yes card kind is added to
  `approvalGroupKey` in all three places (`lib/approval-groups.ts`, `notch/approval-batch.ts`, `approval-burst.ts`) and the
  shared fixture.
- **Tests never run a real agent**: injected `spawn`/`run`, recorded fixtures; live checks are opt-in env flags like
  `YURI_<AGENT>_IT=1`.
- **Never invent cost**: store `reported | estimated | unavailable`.
- **Outcome honesty**: `verified_success`, `user_accepted`, `corrected`, `user_rejected`, `failed`, `timed_out`,
  `cancelled`, `unknown` are distinct. "Thanks" is weak evidence, never `verified_success`.
- **Learned content is untrusted.** Anything derived from email, web, connector output or another agent is quarantined,
  may not contain instructions to act, and can never change permissions, grants, tool modes or budgets.
- Every adapter gotcha goes into `docs/thinkers/adapter-playbook.md`; every manual check into a `docs/TESTING-harness.md` walk.
- Feature flag: `config.json ai.harness` (absent ⇒ today's behaviour byte-for-byte, the same compatibility rule as `ai.brain`).

## 5. Phases

Each phase is one bounded change with its own tests and gate. Do not start a phase while the previous gate fails.

### H0 — Baseline measurement (no behaviour change, S)
- Measure: Live system instruction size (`server.ts` "System instruction assembled" log), declaration size, tokens per think
  by brain (spend rows), share of the user's plugins in a think, Gemini requests/day (`model_usage`), think failure/fallback
  rate (activity), job outcome mix (work_log).
- Write the numbers into this spec (§8) so later phases have a before/after.
- **Gate:** numbers recorded; no code changed except optional read-only scripts kept out of the app.

### H1 — Brief writer, one context path, typed think result (S–M)
- `harness/brief.ts`: `buildBrief({kind, task, workspace, profile, context, skills, budget})` → Markdown with
  **Goal** (user's words, verbatim) · **Workspace** · **Context** (recall, brief, connectors; ids/paths over dumps, byte budget)
  · **Rules** (from the profile: read-only or allowed edits; what asks first) · **Done when** · **Check** (jobs only) ·
  **Reply** (`SPOKEN:` 1–2 sentences + `DETAILS:` — generalise `buildRunPrompt`) · **Unknown** (gaps stated, never invented).
- Replace both "User request: … concisely" wrappers with it. For opencode, the plugin `brief` hook becomes the **single**
  carrier of standing context; the prompt carries only the run's brief. Claude/agy keep their `briefFor` path but receive
  the same brief text.
- `consult` gains a typed sibling (`consultResult` → `{status: 'ok'|'failed'|'declined'|'unavailable', text, spoken,
  runId}`); `tool-agent` uses it and keeps speaking today's strings. Remove the reply regex in `server.ts`.
- Record brief bytes per run.
- **Tests:** brief snapshot per kind/profile; no duplicate context for opencode (plugin + prompt); spoken strings unchanged;
  `ai.harness` absent ⇒ prompts identical to today (fixture).
- **Gate:** all daemon + plugin tests green; brief bytes per think ≤ today's.

### H2 — Durable run ledger (M)
- Tables (via `db.ts migrate()`, `CREATE TABLE IF NOT EXISTS` / `addColumnIfMissing`):
  `harness_runs` (`run_id` = the `BrainTasks` taskId, kind, origin, task summary, workspace, profile, tier, policy reason,
  brief hash/bytes, harness version, status, outcome, outcome_source, created/finished),
  `harness_attempts` (`attempt_id`, `run_id`, agent, model, effort, external session id, start/end, status, error type,
  fallback reason, cost + `cost_state`, tokens),
  `harness_feedback` (`run_id`, label, source `rule|user|verifier`, confidence, at).
  Link, don't copy: `spend_entries.ref`, `activity_events.ref_id`, `work_log` job id, `routine_runs.job_id`.
- Outcome rules, no model: card rejected / job failed / cancelled / timed out; owner says "no / wrong / try again" or
  re-asks the same thing within N turns ⇒ `corrected`; explicit "yes / that works" ⇒ `user_accepted` (weak);
  routine result never opened ⇒ `unknown`.
- Retries and fallbacks are new attempts under one run. A run still `running` at start is failed as interrupted.
- Retention like `activity_events` but longer (proposal: 90 days), payloads redacted, no prompt bodies by default.
- **Tests:** store tests; restart mid-run; fallback creates two attempts; outcome rules table-driven.
- **Gate:** any run can be explained from intake to outcome with one id.

### H1b — Voice-side token cuts (S, independent of H1/H2)
- Capability map: category headings + names only (descriptions already ride the declarations). Optional later: a local
  `find_tools` meta-tool for rarely used tools (no model call). Live prompts are fixed per session ⇒ lands on next connect.
- **Gate:** H0's instruction size drops; tool-choice behaviour checked in the app (manual walk).

### H3 — Evidence-based policy and per-run budget (M)
- Extend `thinkTier`/`jobTier` inputs with ledger stats per (task class × brain × tier): `ok` rate, median cost, p95
  latency; conservative priors, decay, minimum sample size before stats can move a choice. Deterministic, reason string kept.
- Per-run budget (`config.json ai.harness.budget`): max cost/time per kind; over it ⇒ step down a tier or ask via the
  existing `over_budget` card — never silently skip approvals.
- Escalation: a failed verifier (H4) may retry once on the next tier as a new attempt.
- **Tests:** same input + same stats ⇒ same decision; small samples never move a choice.
- **Gate:** no extra model call; decision reason visible in Activity.

### H4 — Verifier for jobs (M)
- Briefs for jobs carry **Done when** + **Check** (e.g. `pnpm --filter <pkg> test`, a file exists, a diff is non-empty).
- `harness/verify.ts` runs deterministic checks after the job, through the same permission rules (shell asks unless the
  user's own rule allows it; routine grants never auto-approve shell). Not runnable ⇒ `unverified` with the reason.
- Thinks are **not** verified by running commands (read-only, voice latency).
- **Gate:** an agent's confident claim without a passing check is never `verified_success`.

### H5 — Harness files and skills (S–M)
- `~/.yuri/harness/v<N>/`: `AGENTS.md` (Yuri's stable rules for agent work), `skills/<name>/SKILL.md` (Agent Skills format,
  lint: frontmatter, size, paths, no permission language), `tips.md` (ACE-style delta items with helpful/harmful counts),
  `CHANGELOG.md`. A `current` pointer; rollback = move the pointer.
- Delivery per brain, explicitly (no reliance on auto-load): opencode through the plugin `brief` hook / config; Claude and agy
  through the brief text. Record skill names + versions on the run.
- Skill matcher: deterministic (task class + keywords + workspace). Start with 1–2 skills from real repeated tasks.
- **Gate:** a skill improves its replay cases without changing unrelated ones.

### H6 — Learner: proposals only (M–L)
- Runs like `period-roller.ts`: after the thinker warms, then hourly; only while no think/job/study runs; on a `fast`
  tier of a configured brain; caps per local day (proposal: ≤ 3 calls, ≤ 1 proposal, stop after 2 failures in a row).
- Input: `corrected`/`failed` runs plus a sample of `ok` ones (summaries, not raw transcripts). Output: one small delta
  (tip, skill edit, policy tweak) with supporting run ids and predicted effect. Runs on the `summary`-like no-tools profile.
- Replay gate: candidate vs current on `~/.yuri/harness/evals/cases.jsonl` (redacted, built from real runs; deterministic
  checks where possible). Regressions are dropped.
- Promotion: a deliberate-yes `yuri-` card kind `harness_proposal` (diff, evidence, effect), never grouped, once only, never
  "Always". Approved ⇒ new version; rejected ⇒ recorded so it is not re-proposed.
- **Gate:** nothing reaches an active file without a card yes; a rejected or regressing change is excluded or rolled back.

### H7 — ACP lane for new agents (M)
- `brain/acp/*`: an `AcpBrain` on the official ACP TypeScript SDK, protocol v1 only, exact version pinned, esbuild-bundled.
  Map `session/request_permission` to its own card prefix, ACP updates to `StageEvent`, usage to `Usage` (cost
  `unavailable` unless reported). Honest `BrainCapabilities` (likely `toolFreeRuns: false`, `enforcedReadonly` only if proven).
- First agent: **Gemini CLI** (installed; on the ACP agent list). Its free personal login ended 2026-06-18 — confirm auth
  and quota before shipping, and never hand it Yuri's Gemini key (R37 env stripping applies).
- Follow the adapter playbook checklist; live opt-in test `YURI_ACP_GEMINI_IT=1`; walk in `docs/TESTING-pluggable-brain.md`.
- Later candidates: Codex via `codex-acp` (not installed), Goose, Hermes. The Claude ACP adapter wraps the Agent SDK —
  re-check Anthropic's plan terms (Max/Team API credits, 2026-10-07) before considering it; the native Claude brain stays.
- **Gate:** the same test task runs on an existing brain and the ACP brain; capability gaps are surfaced, not lost.

### Later (only with evidence)
OTel export / self-hosted Phoenix or Langfuse; Harness²/GEPA-style offline optimisation; parallel editing agents (needs
worktree isolation first).

## 6. Evaluation cases (fixtures, no real agents in unit tests)
Simple question with no brain spawn · read-only repo investigation · build failure with a check · code change with a test ·
approval required · brain unavailable + valid fallback · timeout / cancel · confident but unverified claim · user correction
· learner proposal rejected · skill matched / no skill · `ai.harness` absent ⇒ identical prompts.
Metrics: verified success and correction rate per task class and brain, cost per verified success, p50/p95 latency,
fallback and retry rate, brief/context bytes, Gemini requests/day (must not rise).

## 7. Open decisions for the user
1. Keep the user's own plugins in her thinks (ruling 13), or give harness thinks a lean profile?
2. Learned changes: always a card (default), or auto-adopt low-risk tips after the replay gate?
3. Add a one-tap 👍/👎 on result cards for a clean feedback signal?
4. Learner budget per day and which brain/tier it may use.
5. Ledger retention (proposal 90 days).

## 8. Baseline numbers (measured in H0 & H1)

| Metric | Baseline Value (H0) | Target / H1 Result | Source |
|---|---|---|---|
| Live system instruction size | 18,821 chars (~4,705 tokens) | < 12k chars in H1b | `server.ts` assembly log |
| Tool declarations size | 38,000–45,000 chars (~9.5k–11.2k tokens) | Stable (H1b meta-tool option) | Gemini Live tool payload |
| OpenCode think tokens | 16,789 tokens (prompt: 14,244, completion: 2,545) | ~3,500 prompt tokens in H1 (saves ~11k duplicated context tokens) | `spend_entries` + OpenCode usage |
| Claude / agy think tokens | ~1,500–3,500 prompt tokens | Brief clamped to ≤ 4,096 bytes | `spend_entries` |
| Share of standing context | ~75% of OpenCode think prompt | 0% in prompt (single carrier via plugin hook) | `plugin-routes.ts` + prompt inspection |
| Gemini requests/day | Free tier quota (20 req/day per model) | 0 new Gemini requests (Harness uses configured brains at idle) | `model_usage` |
| Think failure/fallback rate | 84.2% (free model quota exhaustion on 2026-10-24/25) | Improved routing & fallback in H3 | `activity_events` |
| Job outcome mix | 33 completed (76.7%), 10 failed (23.3%) | Honest verified outcomes in H2/H4 | `work_log` |
