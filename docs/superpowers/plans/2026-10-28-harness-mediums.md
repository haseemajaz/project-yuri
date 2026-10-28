# Harness — medium review findings (plan)

**Date:** 2026-10-28 · **Branch:** `feat/brain-harness` (uncommitted high-severity fixes already in the tree;
review baseline = `git stash create` object `213ca38`) · **Spec:** `docs/superpowers/specs/2026-10-25-harness-design.md` §9

## Goal
Close the open medium findings in spec §9 so the ledger, policy and learner are honest and safe, with the
"`ai.harness` absent ⇒ today's behaviour" rule intact.

## Tasks
| Task | Agent | Files (disjoint where parallel) | Order |
|---|---|---|---|
| A. Ledger + policy honesty | codex | `packages/memory-engine/src/{db,harness-store}.ts` (+test), `apps/daemon/src/harness/{policy,harness-state}.ts` (+tests), `apps/daemon/src/brain/brain-router.ts` (attempt recording only), `apps/desktop-ui/src/renderer/components/views/HarnessView.tsx` (cost display only) | parallel with B |
| B. Learner safety | agy | `apps/daemon/src/harness/{learner,harness-files}.ts` (+tests) | parallel with A |
| C. Settings validation, connectors context, flag-off schema | codex | `apps/daemon/src/settings.ts` (+test), `apps/daemon/src/connectors/plugin-routes.ts` (+test), `apps/daemon/src/agents/tool-agent.ts`, `apps/daemon/src/server.ts` (wiring) | after A and B |

## Risks
- A changes the ledger schema: additive only (`addColumnIfMissing`), never assume a fresh DB.
- A edits `brain-router.ts`, which the user's daemon runs: harness-off paths must not change.
- B: agy cannot run commands headless; Claude verifies.
- C: plugin brief text must not change with the harness off (opencode already gets connectors in the prompt then).

## Done when (Claude runs these)
```
pnpm --filter @yuri/memory-engine build && pnpm --filter @yuri/memory-engine test
cd apps/daemon && ../../node_modules/.bin/tsc --noEmit
pnpm --filter @yuri/daemon test
pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test
pnpm --filter @yuri/daemon build
```
plus a diff review against `213ca38` and each brief's acceptance criteria. No commits.
