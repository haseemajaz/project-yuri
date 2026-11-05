# Yuri harness — design and phased plan (against main after PR #15)

**Date:** 2026-10-25 · **Status:** H0–H6 built on `feat/brain-harness` (`5488278`), review fixes 2026-10-28 (§9); H7 not
started · **Baseline:** main `2a6d5b7` (pluggable brain merged)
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
  The compatibility test must cover more than the prompt string: tool results and their `success`, the server's
  failed/declined handling, the cancel and decline paths, the Live tool declarations and the system instruction.
- **A cancelled or declined think is the user's choice, not a failure**: relayed quietly as before, no error toast, no
  retry offer. Only `failed` / `unavailable` are failures.
- **A job is never re-run** by the harness (CLAUDE.md: no mid-job fallback — its edits may already be on disk). Tier
  escalation after a bad result applies to thinks only.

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
  routine result never opened ⇒ `unknown`. A run that just finished, with no check and no word from the user, is
  `unknown` (`completed_unverified`) — never `user_accepted`.
- Policy stats are per ATTEMPT tier (the tier that actually answered), and success means a good outcome, not "the
  attempt returned text". Cost is `reported | estimated | unavailable`; unavailable is never summed as $0.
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
- Escalation (thinks only): a quick think that failed may retry once on deep as a new attempt (already on main). A job
  whose check failed is NOT re-run: its result stands and the run is recorded as failed.
- The budget step-down obeys the same minimum sample size, and never overrides an explicit voice `depth`.
- **Tests:** same input + same stats ⇒ same decision; small samples never move a choice.
- **Gate:** no extra model call; decision reason visible in Activity.

### H4 — Verifier for jobs (M)
- Briefs for jobs carry **Done when** + **Check**. The check is chosen from a FIXED set — `test` / `typecheck` / `build` /
  `lint` (the project's own `package.json` script), `file_exists: <path inside the job folder>`, `diff_non_empty` — never
  free text: the voice model fills it and its input can include words read aloud from an email or a page.
- `harness/verify.ts` runs a check as argv with **no shell**, **asynchronously** (the daemon thread carries her voice),
  in its own process group with a timeout and an output cap. A project script runs only after a once-only on-screen
  card (shell always asks); no window, a no, or `readonly` ⇒ `unverified` with the reason.
- A failed check keeps the job's result (with a one-line note) and records the run as failed — no re-run.
- Thinks are **not** verified by running commands (read-only, voice latency) and have no `check` parameter.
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
- Promotion: a deliberate-yes `yuri-` card kind `harness_proposal` (the FULL delta, evidence, effect), never grouped,
  once only, never "Always", on the background broker (not reset when voice stops) and broadcast to every window.
  Approved ⇒ new version after the NEWEST existing one (never current+1: after a rollback that folder still exists);
  rejected ⇒ recorded so it is not re-proposed. A timeout or no window is not a rejection.
- The proposal target is a plain skill name (`^[a-z0-9]+(-[a-z0-9]+)*$`), never a path; a tip is one line with no
  markdown headings. Rollback accepts only an existing `v<N>`; the `current` pointer is written atomically.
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

## 8. Baseline numbers (measured in H0; the right-hand column is TARGETS, not results)

No harness run has been recorded on the user's machine yet (`ai.harness` unset, `harness_runs` empty on 2026-10-28), so
nothing below is an H1 measurement. Re-measure after a week with the flag on.

| Metric | Baseline (H0) | Target | Source / caveat |
|---|---|---|---|
| Live system instruction size | 18,821 chars (one session) | < 12k chars after H1b | `server.ts` assembly log; varies with the conversation block |
| Tool declarations size | 38–45k chars (estimate) | lower after H1b / `find_tools` | not logged; re-measure from the payload |
| opencode think input tokens | 14–39k per think (spend rows) | lower after H1 | most of it is the user's own plugins (ruling 13), not duplicated context |
| agy think input tokens | ~28k + ~52k cached (2026-10-26) | — | `spend_entries`; the earlier "1.5–3.5k" figure was wrong |
| Gemini requests/day | unchanged | no new requests | `model_usage` |
| Think failure rate | 84% on 2026-10-24/25 | — | measured during the free-model quota outage; not a normal baseline |
| Job outcome mix | 33 completed / 10 failed | honest outcomes (H2/H4) | `work_log` |

## 9. Review 2026-10-28 (code on `feat/brain-harness`)

Fixed:
- agy hook: a model-set `SafeToAutoRun` no longer skips the card; when the user set agy itself to auto/turbo (its own
  config or session fields) no card is raised and the hook prints nothing, so agy's own policy decides — Yuri never
  answers `auto_approve` for it.
- Verifier: fixed checks only, argv without a shell, async, on-screen yes before a project script.
- No job re-run after a failed check; the result is kept and the run recorded as failed.
- A cancelled or declined think is relayed as before (no failure toast or retry offer); `think` lost its `check` param.
- A finished run with no check is `unknown`, not `user_accepted`.
- Rollback and proposal targets validated; next version after the newest; atomic pointer; learner cards broadcast
  on the background broker.

Fixed 2026-10-28 (medium, delegated to codex/agy via agent-relay, reviewed by Claude; plan
`docs/superpowers/plans/2026-10-28-harness-mediums.md`):
- Attempts carry their own tier (`harness_attempts.tier`); policy stats use it and count success from run outcomes
  (`unknown` excluded); per-attempt usage instead of cumulative; `cost_state` written; unknown cost shown as `—`.
- Budget step-down obeys the sample floor and never overrides an explicit `depth`.
- Learner: tips single-line and heading-free (`validateTip`, also enforced in `promoteProposal`); the card shows the
  full delta; a card never shown (no window) or unanswered (`proposal_expired`) is not a rejection; rejections also
  match the delta hash.
- `ai.harness` validated (`parseHarnessSetting`); harness-mode opencode briefs carry the connectors context;
  `dispatch_subagent` has no `check` in the Live schema with the harness off.

Still open (low):
- `harness_state` broadcast is not debounced; rollback gives the asker no reply on refusal.
- The replay gate checks skill matching only (no execution replay).
