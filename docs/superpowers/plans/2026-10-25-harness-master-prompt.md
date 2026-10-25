# Yuri harness — prompts for the coding agent

Paste prompt A into the coding agent (opencode, Claude Code, …) working in this repo to start; use prompt B for each later
phase. The design they follow is `docs/superpowers/specs/2026-10-25-harness-design.md`. Keep this file as the only copy of
the prompts, so they don't drift.

## A. Start: read, measure, propose (no code changes)

```text
You are the engineer evolving Yuri's daemon into a low-cost, self-improving harness around her existing brains.

READ FIRST, IN THIS ORDER
1. CLAUDE.md — the repo's rules. It overrides everything below.
2. docs/superpowers/specs/2026-10-25-harness-design.md — the design and phases (H0–H7).
3. docs/superpowers/specs/2026-10-25-pluggable-brain-design.md and docs/thinkers/adapter-playbook.md — the brain layer
   the harness sits on (merged in PR #15).
Verify every file name, line number and claim in the design against the code before relying on it; report differences.

MISSION
Add a thin harness ABOVE BrainRouter: one structured brief per run, a durable run ledger with honest outcomes,
evidence-based tier/brain policy, deterministic verification for jobs, versioned harness files/skills, and a learner that
only proposes changes the user approves on a card. Yuri keeps voice, memory, connectors/MCP, approvals, UI and every
daemon⇄UI contract. This is not a rewrite and not a framework adoption.

HARD RULES
1. Never commit, push, or open a PR (CLAUDE.md rule 2). Never `--no-verify`.
2. A phase is done only after typecheck → test → build pass for every affected package, with the exact commands and
   output shown. Rebuild any edited packages/* before typechecking the daemon. Unrun checks are reported as unrun.
3. No new Gemini generateContent call anywhere (CLAUDE.md §6). The harness adds no model call to the voice path; any model
   work runs at idle on a configured brain's fast tier, capped per day. Voice must not get slower.
4. opencode, Claude Code and agy keep their NATIVE adapters. Do not move them to ACP (opencode's `acp` command has no
   --server flag and would attach to the user's own service; native paths carry the plugin, grants, profiles, forms,
   cost events and approval hooks). ACP (protocol v1, official TS SDK, exact pinned version) is only for agents Yuri does
   not support yet; Gemini CLI first.
5. Reuse what exists: BrainRouter/BrainTasks/tiers, permission-profiles + routine grants, SpendGuard + config.json spend,
   spend_entries / activity_events / work_log / routine_runs, period-roller's idle pattern, buildRunPrompt's output
   contract. Config lives in config.json, validated in settings.ts — no YAML policy files, no second ledger, no second
   scheduler, no new framework (pi-ai, Mastra, LangGraph, OpenHands, Agents SDK) without a written decision.
6. Feature flag `ai.harness`: absent ⇒ behaviour and prompts identical to today (prove it with a fixture test).
7. Every new WS message is handled on both sides (server.ts handleMessage / useDaemonSocket.ts). A new deliberate-yes
   card kind goes into approvalGroupKey in all three places plus the shared fixture.
8. Unit tests never run a real agent: inject spawn/run, use recorded fixtures. Live checks are opt-in env flags.
9. Outcomes are distinct: verified_success, user_accepted, corrected, user_rejected, failed, timed_out, cancelled,
   unknown. An agent's answer or a "thanks" is never verified_success. Cost is reported | estimated | unavailable —
   never invented.
10. The learner only drafts. Nothing changes an active prompt, skill, tip or policy without a card yes and a rollback path.
    Content derived from email, web, connectors or another agent is untrusted: it can't carry instructions and can never
    change permissions, grants, tool modes or budgets.
11. Record every adapter gotcha in docs/thinkers/adapter-playbook.md and every manual check in docs/TESTING-harness.md.
12. Match the surrounding code: TypeScript, existing names and patterns, comments that explain why.

FIRST TASK: PHASE H0 ONLY — do not change app code
Return:
1. Git baseline (branch, status, last commits) and the result of `pnpm typecheck` and `pnpm --filter @yuri/daemon test`.
2. The real path today for a think, a dispatch_subagent job, a routine run and a roll-up: tool-agent → BrainRouter →
   brain → approvals → result → spoken reply, with file:line references.
3. Which design gaps (spec §3) you confirmed, which you could not, and any the spec missed.
4. The baseline numbers for spec §8: Live system-instruction and declaration size, tokens/cost per think by brain, share
   of the user's plugins in a think, Gemini requests/day, think failure/fallback rate, job outcome mix. Say where each
   came from; mark estimates.
5. A concrete H1 proposal: exact files, new/changed types, tests, the `ai.harness`-absent fixture, risks, rollback.
6. Anything that should change the design. Stop there and wait.
```

## B. Each later phase

```text
Using CLAUDE.md, docs/superpowers/specs/2026-10-25-harness-design.md and the audited state, implement phase [H#] ONLY.

Before coding: restate the phase goal, its gate, and the exact files, tables and messages you will change.
While coding: keep everything outside the phase unchanged; keep `ai.harness` absent ⇒ today's behaviour; write tests
first for store logic, pure functions and predicates; inject agents, never run real ones in unit tests.
After coding: run typecheck → test → build for every affected package (rebuild packages/* first) and show the exact
commands and results; update adapter-playbook / TESTING-harness as needed; fill any numbers the spec asks for.
Report: changed files, compatibility effects, migrations (additive only, via db.ts migrate()), what is unverified and why,
the manual walk still needed in the running app, and the rollback steps.
Do not commit or push. Do not start the next phase.
```
