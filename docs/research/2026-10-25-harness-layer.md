# A harness layer for Yuri — research and recommendation

**Date:** 2026-10-25 · **Status:** research, no code changed · **Builds on:** `feat/pluggable-brain`
(`Brain` interface, fast/deep/max tiers, `docs/superpowers/specs/2026-10-25-pluggable-brain-design.md`)

## TL;DR

- **Don't replace the brain — wrap it.** opencode v2 (and Claude Code / agy behind the `Brain` interface) is a
  good *executor*. What Yuri lacks is the layer *around* it: no one plans, no one writes the instructions, no one
  checks the result, and nothing learns from it.
- **Build that layer ourselves, thin, in TypeScript, in the daemon.** No framework fits better than what is
  already here; every strong open-source option is either Python-only, a whole competing product, or terms-risky.
  Steal *patterns* (Google Harness², ACE, Hermes skills, Anthropic's long-running harness, plan caching), not code.
- **Rule that shapes everything:** the free Gemini tier (20 req/day/model) means **no new LLM call per utterance**.
  Harness work is deterministic on the hot path; any LLM work runs on the thinker's *fast* tier or **offline at idle**.
- **First thing to build is not clever:** a single run id + outcome ledger. Without it, routing can't learn and
  self-improvement has nothing to learn from.

---

## 1. What Yuri does today (verified in code)

| Area | Today | Gap |
|---|---|---|
| Who decides | Gemini Live alone picks answer / tool / `think` / `dispatch_subagent` (`server.ts:3218 handleToolCall`) | No planner or router in front of the workers |
| Instructions to thinker | The voice model's raw `task` string + recall + brief, wrapped as `User request: … Answer directly and concisely` (`tool-agent.ts:395`, `opencode-brain.ts:1257`) | No goal / constraints / done-criteria / output contract. Only routines have a structured prompt (`routines/output.ts buildRunPrompt`) |
| Instructions to jobs | Raw `task` + project brief (`projects/agent-brief.ts`) | Same; no verification step |
| Context | Recall + brief go in the prompt **and** again via the plugin `context` hook every step (`packages/opencode-plugin/src/hooks.ts`) | Paid twice per think |
| Model choice | Fixed pin per agent on main; keyword `pickTier` on the branch, **called by nothing yet** | No cost awareness beyond a $/day soft gate (`spend/guard.ts`) |
| Feedback | Spend rows, activity events, job status, work log | **No notion of "did it work for the user"**; no shared run id across call → think → spend → activity → user's reaction; `consult` returns failures as normal strings |
| Learning | Memory extraction, day/week/month roll-ups, project notes | `playbook.md` is hand-written; nothing learns from tool/worker outcomes |
| Token hotspots | User's superpowers (~11k tokens) on every think and every fallback; capability map repeats the ~57 tool descriptions already in the declarations; up to 48k chars of conversation in the Live prompt | Biggest cheap wins |

## 2. What the field says (short)

Full notes from three research passes; the load-bearing findings:

- **The harness beats the model.** Google's **Harness²** (Oct 2026, Apache-2.0) raised frozen cheap models
  (Gemini 3.5 Flash, GLM-5) by up to +11.5 pts on WorkBuddy-Bench purely by editing prompt/skills/tools/memory files.
  Its default executor is **OpenCode** — the same engine as Yuri's thinker. ACE (ICLR 2026) +10.6% on AppWorld with an
  evolving playbook; Agent Workflow Memory +24–51% from reusing successful trajectories.
- **Harness as files.** Harness² splits the harness into 8 mounted files: system prompt, guardrails, memory, tool
  guidance, skills (+scripts), subagents, middleware plugin. Learned changes are edits to those files, with an
  `EXPERIENCE.md` (when it applies, lesson, evidence) per library entry.
- **Instructions matter more than orchestration.** Anthropic's long-running harness: a brief with a feature list, a
  progress file, one unit of work at a time, and a verification step. Cognition: hand sub-agents the *full* context,
  keep writes single-threaded.
- **Tool overload is a real tax.** Tool search / deferred loading cut tool tokens ~85% and *raised* tool-choice
  accuracy in Anthropic's evals. Gemini Live has no built-in tool search — Yuri would do it locally.
- **Cost:** routing/cascades (RouteLLM, FrugalGPT) save 45–98% in best cases; plan caching for repeated tasks
  ~50% cheaper. For Yuri the binding limit is *requests*, not tokens — avoiding calls beats caching them.
- **Self-improvement is a security surface.** Memory/skill poisoning (MINJA, OWASP ASI06, ToxicSkills found critical
  issues in 13% of public skills). Yuri reads email/web/other agents' questions aloud — a learned lesson from those is
  an injection path. Guardrails: provenance, quarantine, human-approved promotion, versioning, replay gate, and a
  learned item can never widen permissions.

## 3. Options considered

| Option | What it means | For | Against | Verdict |
|---|---|---|---|---|
| **A. Thin Yuri-native harness over the `Brain` interface** | New `apps/daemon/src/harness/*`: run ledger, router, brief compiler, learner. opencode stays the executor | No new runtime; uses pinned stack, spend ledger, approval cards, idle roller; fully controls quota | We write and maintain it | **Recommended** |
| B. Make opencode the orchestrator | An opencode "Yuri" primary agent receives every request and delegates | Little new daemon code; opencode has subagents, background tasks, skills | Every request pays a thinker round-trip (20–40 s silence before first chunk) → "voice slower" anti-goal; v2 plugin API is beta | Use opencode **custom subagents** as executors inside A, not as the front door |
| C. Adopt a TS framework (Mastra, VoltAgent, LangGraph.js) | Rebuild routing/memory/workflows on it | Batteries included (evals, tracing, router) | Duplicates SQLite memory, routines, job manager; heavy; none drive Claude Code/agy CLIs | No — copy ideas (Mastra observational memory) |
| D. Python sidecar (Hermes Agent, Harness², ACE, DSPy/GEPA) | Run their loop next to the daemon | Most mature self-improvement code | Second runtime in a DMG that ships Electron's Node only; Harness² is a research codebase on Vertex AI, ~4 executor runs per improvement step (k=1), Opus editor | **Offline only, optional** — e.g. a monthly GEPA run; never in the request path |
| E. pi (`pi-ai`, `pi-agent-core`, MIT TS) as an in-process loop | Small router/planner loop with multi-provider API | Smallest well-kept TS agent core | No permission system; must never use subscription OAuth through it | Keep in reserve if the router ever needs its own LLM loop with an API key |

Also worth knowing: **Codex app-server** (JSON-RPC threads/turns/approvals) maps almost 1:1 onto the `Brain`
contract — a good 4th brain later (experimental; user's own login only). **Claude Agent SDK** must stay off the table
on a subscription login (Anthropic's terms) — keep spawning the unmodified `claude` CLI as today.

## 4. Recommended design (Option A)

```
Gemini Live (voice, owns the turn)
   │ think / dispatch_subagent / routine run / yuri_delegate
   ▼
HARNESS  (apps/daemon/src/harness/)
   1 Run ledger ── one runId: live call → brain sessions → spend → activity → user's reaction
   2 Router ────── fast path? think vs job? which brain + tier? from rules → learned stats + cost
   3 Brief compiler ─ raw task → structured brief; attaches matching skill / cached plan
   4 Verifier ──── cheap checks on the result (deterministic first)
   5 Learner ───── idle-time reflect → candidate lessons/skills → card → versioned harness files
   ▼
BrainRouter (branch) ── OpencodeBrain · ClaudeBrain · AgyBrain · (CodexBrain)
```

### 4.1 Run ledger (foundation, size M)
- `harness_runs` table: `run_id`, origin (voice/routine/delegate), task class, brain, tier, model, brief version,
  harness version, sessions, cost, tokens, latency, outcome, outcome evidence.
- Outcome from **rules, no LLM**: approvals rejected, job failed/cancelled, user interrupt or "no / that's wrong /
  try again" within N turns, same request re-asked, routine result never opened → `bad`; acknowledged / used /
  no follow-up correction → `ok`. Treated as *noisy* — used to pick review candidates, not as ground truth.
- Make `consult` surface failure as a typed result instead of a spoken string (today `server.ts:3306` regexes the reply).

### 4.2 Router (size M, wires the branch's unwired `pickTier`)
- Stage 1 rules (what `tiers.ts` already sketches) **plus cost**: per (task class × brain × tier) running averages of
  cost, latency and `ok` rate from the ledger.
- Stage 2 (after a few hundred runs): pick the cheapest tier whose `ok` rate is within a margin of the best — a simple
  bandit over the user's own data. No LLM call.
- Decides: answer from cache/skill → `fast` think → `deep` think → job; and escalates on a verifier fail, once.

### 4.3 Brief compiler — "better instructions" (size S–M, biggest quality win per effort)
- One template, generalising `buildRunPrompt`: **Goal · Context (paths/ids, not dumps) · Constraints & permissions ·
  Definition of done · How to verify · Output contract** (e.g. `SPOKEN:` 1–2 sentences + `DETAILS:`).
- For multi-step jobs: a progress file + checklist in the job's folder (Anthropic's long-running pattern).
- Attach the best-matching learned skill or cached plan (keyword/embedding match, local).
- Fix the double context injection: the plugin hook is the single carrier; `consult` sends only the brief.
- Deterministic by default. Optionally let the *thinker's fast tier* expand the brief for **jobs only** (they're
  already minutes long; a few seconds of planning is noise there).

### 4.4 Harness as files (size S)
`~/.yuri/harness/v<N>/` — Harness² layout: `system.md`, `guardrails.md`, `memory.md`, `tool-guidance.md`,
`skills/`, `agents/` (opencode custom subagents per task class: researcher, planner, coder, reviewer, each with a
tier), `scripts/`. Loaded into her server through the existing `OPENCODE_CONFIG_CONTENT` / plugin config transform.
Every learned change is a new version → instant rollback.

### 4.5 Learner — "keeps improving herself" (size M–L, last)
- Runs in the idle loop like `period-roller.ts`: thinker `fast` tier, hard daily cap, never Gemini quota.
- **Reflect (ACE):** for runs labelled `bad` (and a sample of `ok`), produce *delta* items — "for calendar questions,
  call `get_events` before thinking" — with helpful/harmful counters, size cap, expiry.
- **Skills (AWM / Hermes):** from a confirmed-good multi-step job, extract a `SKILL.md` or plan template.
- **Probe (Harness², offline):** optionally replay a candidate edit against a small golden set of recorded tasks
  before proposing it.
- **Promotion is never silent:** candidates show as an approval card (`yuri-` channel) with the evidence; provenance
  recorded; anything derived from external content (email, web, another agent) is quarantined and may not contain
  instructions to act; a learned item can never change permissions, grants or tool modes.

### 4.6 Voice-side cheap wins (size S, independent)
- Drop tool descriptions from the capability map (already in declarations) — or move rarely used tools behind a local
  `find_tools` meta-tool. Note Live's prompt is fixed per session, so changes land on the next connect.
- Measure first: the daemon logs the assembled size at `server.ts:2852`.

## 5. Trade-offs to decide consciously

1. **Latency vs quality.** Any planning LLM call in front of a think adds 20–40 s on opencode v2. → Keep the hot path
   deterministic; spend LLM planning only on jobs and at idle.
2. **Cost of learning vs gain.** Harness²-style probing costs ~4 runs per improvement step. → Do it offline on a capped
   budget, on free/cheap models, against a small replay set; skip it entirely until the ledger shows where it fails.
3. **Autonomy vs safety.** Auto-adopted lessons are faster but are an injection path. → Human approval for promotion,
   at least until the replay gate exists.
4. **Own code vs framework.** Building costs time; frameworks cost fit, runtime size and lock-in. → Here the existing
   stack already covers most of it (sessions, permissions, spend, approvals, idle jobs); build the rest.
5. **opencode v2 is beta.** Harness files and custom agents ride its config/plugin API, which has broken before. →
   Keep the harness above the `Brain` interface; executors stay swappable (Claude Code, agy, Codex).
6. **User's own setup loads into her sessions (ruling 13).** ~11k tokens of superpowers per think is the single largest
   avoidable cost. A harness-owned agent profile could skip it for thinks — but that reverses a ruling. **Your call.**
7. **Noisy success signals.** Implicit feedback is wrong often enough to teach bad habits. → Counters + thresholds +
   human promotion; optionally a one-tap 👍/👎 on cards to add a clean signal.

## 6. Suggested order

| Phase | Build | Size | Measurable outcome |
|---|---|---|---|
| 0 | Measure: prompt sizes, tokens per think, superpowers cost, Gemini req/day | S | Baseline numbers |
| 1 | Run ledger + outcome rules + typed `consult` result | M | Success rate and $/successful task per class |
| 2 | Brief compiler + single context path + per-class opencode subagents | S–M | Fewer re-asks/failed jobs; fewer tokens per think |
| 3 | Wire router (`pickTier` + cost stats), escalation on verifier fail | M | Lower $/task at equal success |
| 4 | Harness-as-files, versioned, with rollback | S | Every behaviour change is a diff |
| 5 | Learner (ACE deltas + skill extraction) behind approval cards + replay gate | M–L | Success rate trend over weeks |
| 6 | Optional: offline Harness²/GEPA run monthly; Codex as 4th brain | — | — |

Phases 1–3 should land on top of `feat/pluggable-brain` (they need the `Brain` interface and tiers).

## 7. Open decisions for you
- Keep loading your own opencode/Claude setup into her thinks (ruling 13), or give the harness its own lean profile?
- Learned changes: always ask on a card, or auto-adopt low-risk kinds (e.g. tool tips) after the replay gate passes?
- Add an explicit 👍/👎 on result cards (cleaner signal, a little UI friction)?
- Daily budget for the learner (e.g. ≤ 5 fast-tier runs/day, $0 on free models)?

## Sources
- Harness²: https://github.com/google-research/harness2 · https://arxiv.org/abs/2610.14224
- ACE: https://arxiv.org/abs/2510.04618 · Dynamic Cheatsheet: https://arxiv.org/abs/2504.07952 · GEPA: https://arxiv.org/abs/2507.19457
- Agent Workflow Memory: https://arxiv.org/abs/2409.07429 · Agentic Plan Caching: https://arxiv.org/abs/2506.14852
- Sleep-time compute: https://arxiv.org/abs/2504.13171 · Darwin-Gödel Machine: https://arxiv.org/abs/2505.22954
- Anthropic: https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents ·
  https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills ·
  https://anthropic.com/engineering/advanced-tool-use · https://www.anthropic.com/engineering/code-execution-with-mcp
- OpenAI harness engineering: https://openai.com/index/harness-engineering (details secondhand; page returned 403)
- Manus: https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus · Cognition: https://cognition.ai/blog/multi-agents-working
- Routing: https://github.com/lm-sys/RouteLLM · https://arxiv.org/abs/2305.05176
- Poisoning: https://arxiv.org/abs/2503.03704 · https://owasp.org/www-project-agentic-skills-top-10/ · https://snyk.io/blog/toxicskills-malicious-ai-agent-skills-clawhub
- Frameworks: opencode https://github.com/anomalyco/opencode · pi https://github.com/earendil-works/pi ·
  Hermes https://github.com/NousResearch/hermes-agent (+ `hermes-agent-self-evolution`) · Mastra https://github.com/mastra-ai/mastra ·
  Letta https://github.com/letta-ai/letta · Codex app-server https://learn.chatgpt.com/docs/app-server.md ·
  Claude Code terms https://code.claude.com/docs/en/legal-and-compliance.md · OpenClaw https://github.com/openclaw/openclaw
