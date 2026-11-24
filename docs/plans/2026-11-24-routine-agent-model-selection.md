# Routine Agent/Model Selection Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add per-routine agent and model selection so each routine can specify which brain (opencode, Claude, agy) and which model runs it, with fixed model per routine.

**Architecture:** 
- Add `agent` and `model` fields to the `Routine` type in shared-types
- Update SQLite schema in routine-store.ts to persist these fields
- Extend routine service create/update to validate and store agent/model
- Modify routine runner to pass agent/model to job manager via `routineJobOptions`
- Update brain router's `runJob` to accept and use explicit agent/model for routine runs
- Add agent/model selection UI to RoutineForm in renderer

**Tech Stack:** TypeScript, SQLite (better-sqlite3), React (zustand), Electron

---

### Task 1: Add agent/model fields to Routine type (shared-types)

**Files:**
- Modify: `packages/memory-engine/src/routine-store.ts:17-31`
- Test: `packages/memory-engine/src/routine-store.test.ts` (if exists, else skip test creation)

**Step 1: Write the failing test**

```typescript
// Test that Routine type accepts agent and model fields
import { RoutineStore } from './routine-store'
// ... test that save/get includes agent/model
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @yuri/memory-engine test`
Expected: TypeScript errors because fields don't exist yet

**Step 3: Write minimal implementation**

```typescript
// In routine-store.ts, update Routine interface:
export interface Routine {
  id: string;
  name: string;
  instruction: string;
  schedule: RoutineSchedule;
  delivery: RoutineDelivery;
  allowChanges: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  anchorAt: number;
  nextRunAt: number | null;
  lastRunId: string | null;
  agent?: string;      // NEW: BrainId ('opencode' | 'claude' | 'agy' | 'codex')
  model?: string;      // NEW: model identifier (e.g., 'sonnet', 'gemini-3.8-flash-high')
}
```

Update `rowToRoutine` and `save` to handle new fields.

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @yuri/memory-engine test`
Expected: PASS

**Step 5: Commit**

```bash
git add packages/memory-engine/src/routine-store.ts
git commit -m "feat(routines): add agent and model fields to Routine type"
```

---

### Task 2: Update RoutineInput and validation in daemon routine service

**Files:**
- Modify: `apps/daemon/src/routines/service.ts:28, 105-174`
- Test: `apps/daemon/src/routines/service.test.ts`

**Step 1: Write the failing test**

```typescript
// Test create/update with agent/model
import { RoutineService } from './service'
// ... test validation and storage
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @yuri/daemon test`
Expected: FAIL

**Step 3: Write minimal implementation**

```typescript
// In service.ts, update RoutineInput:
export interface RoutineInput { 
  name: string; 
  instruction: string; 
  schedule: unknown; 
  delivery?: string; 
  allowChanges?: boolean;
  agent?: string;    // NEW
  model?: string;    // NEW
}

// In create(): validate agent is known BrainId, model is valid for that agent
// In update(): allow patching agent/model
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS

**Step 5: Commit**

```bash
git add apps/daemon/src/routines/service.ts
git commit -m "feat(routines): accept agent/model in RoutineInput and validate"
```

---

### Task 3: Update routine runner to pass agent/model to job manager

**Files:**
- Modify: `apps/daemon/src/routines/runner.ts:36-45, 386-422`
- Test: `apps/daemon/src/routines/runner.test.ts`

**Step 1: Write the failing test**

```typescript
// Test that startRun passes agent/model in RoutineJobRequest
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @yuri/daemon test`
Expected: FAIL

**Step 3: Write minimal implementation**

```typescript
// In runner.ts, update RoutineJobRequest:
export interface RoutineJobRequest {
  label: string;
  prompt: string;
  allowChanges: boolean;
  timeoutMs: number;
  routineRunId: string;
  grant?: string;
  agent?: string;    // NEW
  model?: string;    // NEW
}

// In startRun(): include routine.agent and routine.model in the request
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS

**Step 5: Commit**

```bash
git add apps/daemon/src/routines/runner.ts
git commit -m "feat(routines): pass agent/model from routine to job request"
```

---

### Task 4: Update routineJobOptions to include agent/model in DispatchOpts

**Files:**
- Modify: `apps/daemon/src/routines/runner.ts:56-70`
- Test: `apps/daemon/src/routines/runner.test.ts`

**Step 1: Write the failing test**

```typescript
// Test that routineJobOptions includes agent/model in returned DispatchOpts
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @yuri/daemon test`
Expected: FAIL

**Step 3: Write minimal implementation**

```typescript
// In routineJobOptions(): add agent and model to returned DispatchOpts
// These will be picked up by brain router's runJob
return {
  prompt: req.prompt,
  opencodeAgent: req.allowChanges ? undefined : 'plan',
  profile: req.allowChanges ? 'routine-allow' : 'readonly',
  routineRunId: req.routineRunId,
  timeoutMs: req.timeoutMs,
  origin: 'routine',
  onSettled,
  onSession: grant ? (sid) => grants.bindSession(grant, sid) : undefined,
  agent: req.agent,      // NEW
  model: req.model,      // NEW
};
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS

**Step 5: Commit**

```bash
git add apps/daemon/src/routines/runner.ts
git commit -m "feat(routines): include agent/model in routineJobOptions"
```

---

### Task 5: Update brain router runJob to use explicit agent/model for routines

**Files:**
- Modify: `apps/daemon/src/brain/brain-router.ts:956-1020`
- Test: `apps/daemon/src/brain/brain-router.test.ts` (if exists)

**Step 1: Write the failing test**

```typescript
// Test that runJob uses explicit agent/model when provided for routine kind
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @yuri/daemon test`
Expected: FAIL

**Step 3: Write minimal implementation**

```typescript
// In runJob(): when kind === 'routine' and opts.agent/opts.model are provided,
// use them directly instead of routing through candidates
if (kind === 'routine' && opts.agent && opts.model) {
  const brain = this.registered().find(b => b.id === opts.agent);
  if (brain && brain.status.state !== 'failed') {
    pick = { brain, choice: this.choices.find(c => c.agent === opts.agent) ?? DEFAULT_CHOICE };
    // Use explicit model: create TierModel from opts.model
    first = { tier: 'deep' as Tier, model: { model: opts.model } };
  }
}
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS

**Step 5: Commit**

```bash
git add apps/daemon/src/brain/brain-router.ts
git commit -m "feat(brain): use explicit agent/model for routine runs"
```

---

### Task 6: Update renderer RoutineForm to add agent/model selection

**Files:**
- Modify: `apps/desktop-ui/src/renderer/stores/routines.ts:49-54, 84-102`
- Modify: `apps/desktop-ui/src/renderer/components/views/RoutineForm.tsx`
- Test: Manual verification in app

**Step 1: Write the failing test**

```typescript
// Test that RoutineFormState includes agent/model fields
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @yuri/desktop-ui typecheck`
Expected: TypeScript errors

**Step 3: Write minimal implementation**

```typescript
// In routines.ts, update RoutineFormState:
export interface RoutineFormState {
  name: string; instruction: string; when: 'once' | 'daily' | 'weekly' | 'every'
  onceDate: string; onceTime: string; dailyTime: string; dailyDays: WeekdayUI[]
  weeklyDay: WeekdayUI; weeklyTime: string; everyAmount: number; everyUnit: 'minutes' | 'hours'
  delivery: RoutineDeliveryUI; allowChanges: boolean
  agent?: string;    // NEW
  model?: string;    // NEW
}

// Update emptyForm, formToSchedule, scheduleToForm to handle agent/model

// In RoutineForm.tsx: add agent dropdown (using agents from thinker_models),
// then model dropdown that filters based on selected agent
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @yuri/desktop-ui typecheck`
Expected: PASS

**Step 5: Commit**

```bash
git add apps/desktop-ui/src/renderer/stores/routines.ts apps/desktop-ui/src/renderer/components/views/RoutineForm.tsx
git commit -m "feat(ui): add agent/model selection to routine form"
```

---

### Task 7: Update renderer store types for RoutineViewUI

**Files:**
- Modify: `apps/desktop-ui/src/renderer/stores/routines.ts:25-29`
- Test: `pnpm --filter @yuri/desktop-ui typecheck`

**Step 1: Update RoutineViewUI to include agent/model**

```typescript
export interface RoutineViewUI {
  id: string; name: string; instruction: string; schedule: RoutineScheduleUI; delivery: RoutineDeliveryUI
  allowChanges: boolean; enabled: boolean; createdAt: number; nextRunAt: number | null
  scheduleText: string; deliveryText: string; nextRunText: string | null; running: boolean; lastRun: RunViewUI | null
  agent?: string;    // NEW
  model?: string;    // NEW
}
```

**Step 2: Update scheduleToForm to map agent/model from RoutineViewUI**

**Step 3: Run typecheck**

**Step 4: Commit**

```bash
git add apps/desktop-ui/src/renderer/stores/routines.ts
git commit -m "feat(ui): add agent/model to RoutineViewUI and form mapping"
```

---

### Task 8: Update daemon ws-contract to pass agent/model in create/update

**Files:**
- Modify: `apps/daemon/src/routines/ws-contract.ts:40-58`
- Test: `pnpm --filter @yuri/daemon test`

**Step 1: Ensure create_routine and update_routine pass agent/model through**

The payload already spreads `patch`/`input`, so it should work if service.ts accepts them.

**Step 2: Run tests**

**Step 3: Commit**

```bash
git add apps/daemon/src/routines/ws-contract.ts
git commit -m "feat(routines): ws-contract passes agent/model through"
```

---

### Task 9: Run full typecheck and build

**Files:** All modified files

**Step 1: Run typecheck**

Run: `pnpm typecheck`
Expected: PASS (all packages)

**Step 2: Run build**

Run: `pnpm build`
Expected: PASS

**Step 3: Commit**

```bash
git add -A
git commit -m "feat(routines): complete agent/model selection for routines"
```

---

### Task 10: Manual verification in running app

1. Start app: `pnpm dev`
2. Go to Routines page
3. Create new routine
4. Verify agent dropdown shows available agents (opencode, Claude, agy)
5. Select agent, verify model dropdown shows models for that agent
6. Save routine
7. Verify routine runs with selected agent/model (check Activity log / brain_tasks)
8. Edit routine, change agent/model, verify it persists

---

## Summary

This plan adds per-routine agent/model selection by:
1. Extending the Routine type with optional `agent` and `model` fields
2. Passing these through the service → runner → job manager → brain router
3. Using explicit agent/model in brain router for routine runs (bypassing normal routing)
4. Adding UI in RoutineForm to select agent and model

The default behavior (no agent specified) falls back to the primary brain from `ai.brain` config, maintaining backward compatibility.