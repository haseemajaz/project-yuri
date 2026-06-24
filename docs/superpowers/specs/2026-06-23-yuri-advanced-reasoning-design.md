# Yuri Advanced Reasoning (v1) — Design

**Date:** 2026-06-23
**Status:** Approved (pending spec review)
**Scope:** Give Yuri a structured, persisted plan/todo engine (visible read-only in the UI) AND safely expand her in-context shell execution power, so she can break down multi-step technical tasks and actually do small parts herself instead of always delegating.

## Background / Problem

Wishlist item #2 ("Advanced Reasoning & Complex Problem Solving") asks Yuri to independently resolve multi-step technical challenges — break down complex tasks, weigh choices, and execute smaller parts directly in-context rather than instantly dispatching a sub-agent.

After the personality/memory v1 work, two concrete gaps remain:

1. **No persisted plan/todo engine.** `policy.md` now *instructs* Yuri to "state a plan before dispatching," but there is no structure for it — no parent-goal → ordered-steps model, no tracking, nothing visible. The memory engine has a flat `task` type (`packages/memory-engine/src/persistent-store.ts`) but no notion of an ordered plan with step statuses.

2. **In-context execution is blocked.** The shell whitelist (`apps/daemon/src/tools/shell.ts`) allows only read-only/system commands (`ls, cat, find, python3, open, ...`). `git`, `npm`, `node`, `mkdir`, `grep`, `sed`, etc. are all blocked, so any real development work *must* be delegated via `dispatch_subagent`. "Execute smaller parts directly" is therefore impossible today.

This spec closes both in one piece, since they reinforce each other: plan the steps, then execute them in-context.

## Goals

- Yuri decomposes a multi-step goal into ordered, persisted steps and tracks their status as she works.
- The active plan is visible (read-only) in the UI and survives reconnects (injected into context).
- Yuri can run common dev commands (git/npm/node/file ops) herself, with layered safety that hard-blocks obvious footguns.

## Non-Goals (explicit follow-ups)

- User-editable / steerable plans (reorder, approve, skip from the UI). v1 plan UI is read-only.
- Multiple concurrent active plans. v1 allows exactly one active plan.
- A code-enforced confirmation gate for risky commands. Confirmation stays conversational (Yuri is instructed to ask); the denylist is the only hard code stop. (A real approval gate is a separate future spec.)
- A true OS sandbox/jail for shell. v1 shell safety is defense-in-depth, not containment.

## Design

### Part A — Plan/Todo Engine

#### A1. Data model & store

New `PlanStore` in `packages/memory-engine/src/plan-store.ts`, parallel to `PersistentMemory`. Persists to `~/.yuri/plans.json`. Exposes an `onChange` callback the daemon wires to push `plan_sync` to the UI (mirrors `persistentMemory.onChange`).

```ts
export type PlanStepStatus = 'pending' | 'active' | 'done' | 'skipped' | 'failed';
export type PlanStatus = 'active' | 'completed' | 'abandoned';

export interface PlanStep {
  id: string;
  description: string;
  status: PlanStepStatus;
  note?: string;
}

export interface Plan {
  id: string;
  goal: string;
  steps: PlanStep[];
  status: PlanStatus;
  createdAt: string;  // ISO
  updatedAt: string;  // ISO
}
```

Rules:
- **At most one active plan.** `createPlan` first abandons any existing `active` plan (sets its status to `abandoned`), then creates the new one with all steps `pending`.
- `updateStep(stepId, status, note?)` updates the matching step (searched within the active plan). After an update, if every step is `done` or `skipped`, the plan's status auto-transitions to `completed`.
- `completePlan()` marks the active plan `completed` regardless of step states.
- `getActivePlan()` returns the single `active` plan or `undefined`.
- Every mutation bumps `updatedAt`, persists to disk, and fires `onChange(activePlan | undefined)`.

`PlanStore` is exported from the package index. A singleton `planStore` is exported (mirrors `persistentMemory`).

#### A2. Tools (registered in `apps/daemon/src/agents/tool-agent.ts`)

- `create_plan` — params: `goal` (string, required), `steps` (array of string, required). Calls `planStore.createPlan(goal, steps)`. PermissionTier.Safe. Returns the created plan (with step ids).
- `update_plan_step` — params: `stepId` (string, required), `status` (string, required — one of the `PlanStepStatus` values), `note` (string, optional). Calls `planStore.updateStep(...)`. PermissionTier.Safe. Returns the updated plan or an error if no active plan / unknown stepId.
- `complete_plan` — no params. Calls `planStore.completePlan()`. PermissionTier.Safe. Returns success or an error if no active plan.

#### A3. Context injection

Add an optional `activePlan?: string` section to `SystemInstructionParts` in `apps/daemon/src/system-instruction.ts`, placed in the assembly order **immediately after `activeMemory`** and before `mcpContext`. A new pure helper renders it:

```ts
export function buildActivePlanBlock(plan: Plan | undefined): string
```

- Returns `''` when `plan` is undefined or its status is not `active`.
- Otherwise returns a block headed `--- ACTIVE PLAN ---` containing the goal and each step as `- [<status>] (<stepId>) <description>` plus any note. This lets Yuri resume her plan across reconnects.

`server.ts` `connectLiveSession` builds it from `planStore.getActivePlan()` and passes it into `buildSystemInstruction`. The daemon also wires `planStore.onChange` to send `{ type: 'plan_sync', plan }` over the active websocket (next to the existing `memory_sync` wiring), and sends the current plan on connect.

#### A4. Policy / playbook wiring (`~/.yuri/`)

- `policy.md` Tier 2 gains: "For a multi-step task, call `create_plan(goal, steps)` first, then work through the steps, calling `update_plan_step` as each starts/finishes. Call `complete_plan` when the goal is met."
- `playbook.md` gains a "Planning" section listing the three tools and when to use them (multi-step/build tasks; not for single Tier-1 actions).

#### A5. UI — read-only Plan panel

A new widget in the sidebar intelligence area (`apps/desktop-ui/src/renderer/components/sidebar/intelligence/`), e.g. `PlanWidget.tsx`, following the existing widget patterns (see `ToolInvocationsWidget.tsx`, `MCPServersWidget.tsx`). It:
- Subscribes to `plan_sync` messages via the existing socket/store pattern (add a `plan` store mirroring `stores/memory.ts`, and handle `plan_sync` where `memory_sync` is handled in the socket client / `useDaemonSocket`).
- Renders the goal and an ordered list of steps with a status icon/color per `PlanStepStatus` (pending, active, done, skipped, failed).
- Shows an empty/idle state when there is no active plan.
- Read-only: no buttons that mutate the plan.

### Part B — Safe Shell Expansion

All changes in `apps/daemon/src/tools/shell.ts`, kept as pure, unit-testable functions. The `run_shell_command` tool registration in `tool-agent.ts` stays `PermissionTier.Sensitive` and keeps its console warning; only its description and the underlying gate change.

#### B1. Expanded allowlist (base commands)

```
ls, pwd, echo, cat, head, tail, which, date, ps, df, du, who, w, uptime, env,
sw_vers, system_profiler, uname, find, python3, open, opencode, top,
git, npm, pnpm, npx, yarn, node, tsc, deno, bun,
mkdir, touch, cp, mv, grep, rg, sed, awk, wc, sort, uniq, diff, tree,
cargo, make, jq, curl
```

(Existing entries retained. The allowlist gates the *base command* of each command segment.)

#### B2. Hard denylist (always refused — the one code-enforced gate)

`isDenied(command: string): boolean` returns true if the full command string matches any destructive pattern (case-insensitive, whitespace-tolerant). Patterns:

- `sudo` or `su ` (privilege escalation)
- `rm` with `-rf`, `-fr`, `-r`, or `-f` flags (recursive/forced delete)
- `mkfs`, `dd if=` (disk wipe)
- `:(){` (fork bomb)
- `shutdown`, `reboot`, `halt` (power)
- `chmod` with `-R` and `777`
- redirection to root/system paths: `> /` or `>> /` targeting `/` (not a relative or home path)
- pipe-to-shell: `| sh`, `| bash`, `|sh`, `|bash` (e.g. `curl ... | sh`)
- `killall`

`isDenied` is checked FIRST. If denied, `runShellCommand` returns `Error: Command refused (matched safety denylist): <command>` and does not execute.

#### B3. Anti-chaining allowlist enforcement

The current `isWhitelisted` only checks the first token, so `git status; rm -rf ~` would pass. Fix:

`splitCommandSegments(command: string): string[]` — splits on the shell operators `&&`, `||`, `;`, and `|` (top-level; a simple tokenizing split is acceptable for v1). `isWhitelisted(command)` returns true only if EVERY non-empty segment's base command is in the allowlist. If any segment's base command is not allowlisted, the whole command is rejected with `Error: Command not in whitelist: <offending base command>`.

#### B4. Execution order in `runShellCommand`

1. If `isDenied(command)` → return refusal error.
2. If `!isWhitelisted(command)` (per the anti-chaining rule) → return whitelist error.
3. Otherwise `execSync` as today (timeout, maxBuffer, utf-8, trimmed).

#### B5. Honest safety framing (documented in spec + tool description)

This is **defense-in-depth, not a sandbox**. `node`, `npm`, `python3`, etc. can run arbitrary code by design — that is the point of expanding access. The layers (allowlist of base commands, denylist of obvious destructive patterns, anti-chaining, conversational confirmation for writes, and the `Sensitive` tier warning) reduce footguns and keep a human in the loop for state changes; they do not contain a determined or buggy command. The `run_shell_command` description is updated to reflect the expanded capability and the denylist.

## Components & Interfaces

- `packages/memory-engine/src/plan-store.ts` — `PlanStore` class + `planStore` singleton + exported types. Pure logic + JSON persistence + `onChange`.
- `apps/daemon/src/system-instruction.ts` — add `buildActivePlanBlock(plan)` and extend `SystemInstructionParts` with `activePlan?`. Pure.
- `apps/daemon/src/tools/shell.ts` — `isDenied`, `splitCommandSegments`, `isWhitelisted` (updated), `runShellCommand` (updated). Pure except the exec.
- `apps/daemon/src/agents/tool-agent.ts` — register `create_plan`, `update_plan_step`, `complete_plan`; update `run_shell_command` description.
- `apps/daemon/src/server.ts` — build + inject `activePlan`; wire `planStore.onChange` → `plan_sync`; send plan on connect.
- `apps/desktop-ui/src/renderer/` — `stores/plan.ts`, `components/sidebar/intelligence/PlanWidget.tsx`, and `plan_sync` handling in the socket/daemon hook.

## Data Flow

1. User gives a multi-step goal → Yuri calls `create_plan` → `planStore` abandons any prior active plan, persists, fires `onChange` → daemon sends `plan_sync` → UI Plan panel renders.
2. Yuri works a step → `update_plan_step(stepId, 'active'|'done', note?)` → persist → `plan_sync` → UI updates. All-done auto-completes.
3. On reconnect, `server.ts` injects the active plan via `buildActivePlanBlock` so Yuri resumes with full context.
4. Shell: Yuri calls `run_shell_command` → `isDenied` → anti-chaining `isWhitelisted` → exec or refuse.

## Error Handling

- `update_plan_step`/`complete_plan` with no active plan or unknown `stepId` → tool returns `success: false` with a clear error; no throw.
- `plans.json` unreadable/corrupt → `PlanStore` logs and starts empty (mirrors `PersistentMemory.load`).
- Denylisted or non-allowlisted commands → descriptive error string, never executed.
- Missing plan in UI → idle/empty state, no crash.

## Testing

**Unit (Vitest — already configured in `apps/daemon`; add Vitest to `packages/memory-engine` if not present):**
- `PlanStore`: createPlan abandons a prior active plan; steps start `pending`; updateStep changes status and bumps `updatedAt`; all-done auto-completes; completePlan completes; updateStep on unknown id returns falsy/no-op; getActivePlan returns the single active plan.
- `buildActivePlanBlock`: `''` when undefined or non-active; includes goal + step ids + statuses when active.
- shell `isDenied`: true for `sudo rm -rf /`, `rm -rf ~`, `dd if=/dev/zero`, `curl x | sh`, `shutdown`; false for `git status`, `npm install`, `node script.js`.
- shell `isWhitelisted` (anti-chaining): true for `git status`, `mkdir a && cd a`-style allowlisted chains (note `cd` is NOT allowlisted → such a chain is rejected; pick chain examples accordingly, e.g. `git add . && git commit -m x`); false for `git status; rm foo` (rm not allowlisted) and `git status; sudo ...`.

**Manual:**
- Give Yuri a multi-step task → Plan panel populates; steps flip to done as she works; panel clears/idles on completion.
- `git status` runs; `rm -rf build` refused; `git status; sudo rm -rf /` refused.
- Reconnect mid-plan → Yuri still references the active plan (proves injection).

## Rollout

- Land `PlanStore` + tests, then `buildActivePlanBlock` + tests, then shell changes + tests, then daemon wiring, then UI panel, then update `~/.yuri/policy.md` + `~/.yuri/playbook.md`.
- No git commits performed by the implementer (user commits manually); work stays on `main`.
