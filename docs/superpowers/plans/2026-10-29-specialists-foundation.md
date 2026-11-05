# Specialists Foundation Implementation Plan (plan 1 of 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** User-defined specialists that Yuri stores, picks, runs on their pinned agent with their own instructions, folders, connectors and permission level, and that show live on a Team page, around her orb and in Home's In motion card, with per-specialist history.

**Architecture:** A `specialists` SQLite table and `SpecialistService` in the daemon; a `specialist` option that forces a job onto the `BrainRouter` with a brain/model/effort pin; the roster in the voice prompt and the plugin brief; a `TeamView` rail page (Live constellation · Specialists · Agents · History), a `Satellites` overlay over the orb, and specialist-named In motion rows. The judgment layer, decisions, policy, import and the Claude sandbox spike are **plan 2** (`2026-10-29-specialists-judgment.md`): in this plan a specialist run's permissions behave exactly like a job on the same profile today (every ask is a card for the user).

**Tech Stack:** TypeScript, better-sqlite3 (memory-engine), vitest, React + zustand (renderer), existing `BrainRouter` / `JobManager` / WS contract.

**Spec:** `docs/superpowers/specs/2026-10-29-specialists-team-design.md` (§1–§6.6, §7, §8, §10a this plan; §6.7, §7.1 Decisions, §6.6 import → plan 2). Prototype: `docs/superpowers/specs/2026-10-29-specialists-prototype/prototype.html` (reference look; copy its class names where it names new ones).

## Global Constraints

- Verify before claiming done: `typecheck → test → build` per affected package (CLAUDE.md §1). `desktop-ui` typecheck is `pnpm --filter @yuri/desktop-ui typecheck` (runs both tsconfigs).
- Rebuild a workspace package after editing it (`pnpm --filter @yuri/shared-types build`, `pnpm --filter @yuri/memory-engine build`) before the daemon typecheck.
- No new `generateContent` call anywhere (spec §9, CLAUDE.md §6).
- Every new WS type is handled on both sides (CLAUDE.md §4) and listed in CLAUDE.md §4 (Task 15).
- Field limits (spec §5): `name` ≤ 40 chars, unique case-insensitive; `initials` ≤ 2; `good_at` ≤ 160, required; `instructions` ≤ 8,000; `permission ∈ readonly | ask | edits`; folders `path.resolve`d, never realpath'd.
- Roster block: ≤ 12 specialists × 200 chars per line (spec §6.2).
- Brain pin: no fallback to another agent; a `failed` brain or missing capability fails the run before start with a spoken reason (spec §6.1).
- Concurrency: unchanged job manager limits; a specialist run never spawns another (plan 2 makes it a hard line; here `yuri_delegate` from a specialist run is refused).
- Satellites: ≤ 6 then `+N`; one orbit ≈ 40 s; paused while she speaks; static under `prefers-reduced-motion`; hidden in mini/tray (spec §7.2).
- Don't commit or push unless asked (CLAUDE.md §1). Each task below ends in a commit step: **the maintainer runs it** or tells the worker to.

## Review Focus

1. A specialist whose `agent` is `failed` at dispatch time: the run must fail *before* `BrainTasks.begin`, with the spoken text "The <name> runs on <Agent>, which <detail>", never a silent switch (Task 5 test `specialist run on a failed brain fails before start`).
2. A `dispatch_subagent` call naming a specialist that was renamed or disabled since the session started: answered "I don't have a specialist called …", no job (Task 6 test `unknown specialist name is refused`).
3. A requested `workingDir` outside the specialist's folders: refused with a reason, never moved to the first folder (Task 5 test `folder outside the specialist's folders is refused`).
4. Two specialists running at once plus a think: the constellation and satellites draw three distinct nodes keyed by `taskId`, and a finished one stays 10 min then drops (Task 11/12 layout tests).
5. `update_specialist` with `null`/`""`/`{}` fields from the voice model must leave those fields untouched (Task 8 test `null and empty patch fields are ignored`).

---

### Task 1: Shared `Specialist` type and pure validation

**Files:**
- Create: `packages/shared-types/src/specialist.ts`
- Modify: `packages/shared-types/src/index.ts` (export it)
- Test: `packages/shared-types/src/specialist.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type SpecialistPermission = 'readonly' | 'ask' | 'edits';
  export interface Specialist {
    id: string; name: string; initials: string; goodAt: string; instructions: string;
    agent: BrainId; model: string; effort: ReasoningEffort; permission: SpecialistPermission;
    folders: string[]; connectors: string[]; skills: string[]; enabled: boolean;
    source: { kind: 'claude-agent' | 'opencode-agent'; path: string; importedAt: number; sha256: string } | null;
    createdAt: number; updatedAt: number; changedBy: 'user' | 'yuri';
  }
  export type SpecialistInput = Pick<Specialist, 'name' | 'goodAt' | 'instructions' | 'agent' | 'model' | 'effort' | 'permission' | 'folders' | 'connectors' | 'skills'> & { initials?: string };
  export const SPECIALIST_LIMITS = { name: 40, initials: 2, goodAt: 160, instructions: 8000 } as const;
  export function initialsFor(name: string): string;           // "Code reviewer" → "CR", "Researcher" → "R"
  export function validateSpecialistInput(i: unknown): { ok: true; value: SpecialistInput } | { ok: false; errors: Record<string, string> };
  ```
  Validation covers presence, lengths, `permission` enum, `agent ∈ ['opencode','claude','agy']`, folders are absolute strings. Agent-specific checks (model exists, level supported) are the daemon's (Task 3).

- [ ] **Step 1: Write the failing tests**

```ts
describe('initialsFor', () => {
  it.each([['Code reviewer', 'CR'], ['Researcher', 'R'], ['  inbox   helper ', 'IH'], ['a b c', 'AB']])('%s → %s', (n, i) => expect(initialsFor(n)).toBe(i))
})
describe('validateSpecialistInput', () => {
  const good = { name: 'Code reviewer', goodAt: 'Reviews a diff', instructions: 'Review it.', agent: 'claude', model: 'sonnet', effort: 'default', permission: 'readonly', folders: ['/tmp/x'], connectors: [], skills: [] }
  it('accepts a full input and fills initials', () => { const r = validateSpecialistInput(good); expect(r.ok && r.value.initials).toBe('CR') })
  it('rejects a 41-char name', () => { const r = validateSpecialistInput({ ...good, name: 'x'.repeat(41) }); expect(!r.ok && r.errors.name).toMatch(/40/) })
  it('requires goodAt', () => { const r = validateSpecialistInput({ ...good, goodAt: '' }); expect(!r.ok && r.errors.goodAt).toBeTruthy() })
  it('rejects a relative folder', () => { const r = validateSpecialistInput({ ...good, folders: ['src'] }); expect(!r.ok && r.errors.folders).toBeTruthy() })
  it('rejects an unknown permission', () => { const r = validateSpecialistInput({ ...good, permission: 'yolo' }); expect(!r.ok && r.errors.permission).toBeTruthy() })
})
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter @yuri/shared-types test -- specialist`  Expected: FAIL (module not found)

- [ ] **Step 3: Implement `specialist.ts` with the signatures above; export from `index.ts`**

- [ ] **Step 4: Run tests, typecheck, build**

Run: `pnpm --filter @yuri/shared-types test -- specialist && pnpm --filter @yuri/shared-types typecheck && pnpm --filter @yuri/shared-types build`  Expected: PASS, `dist/specialist.js` present.

- [ ] **Step 5: Commit** `feat(shared-types): Specialist type and validation`

---

### Task 2: `SpecialistStore` + schema

**Files:**
- Create: `packages/memory-engine/src/specialist-store.ts`
- Modify: `packages/memory-engine/src/db.ts` (`migrate()`: `CREATE TABLE IF NOT EXISTS specialists`, `specialist_versions`; `addColumnIfMissing` for `work_log.specialist_id TEXT`, `work_log.brain TEXT`, `work_log.model TEXT`, `spend_entries.specialist_id TEXT`)
- Modify: `packages/memory-engine/src/index.ts` (exports), `work-log-store.ts` (`WorkLogEntry` gains `specialistId?`, `brain?`, `model?`; `record` writes them), `spend-store.ts` (`SpendEntryInput.specialistId?`; insert writes it)
- Test: `packages/memory-engine/src/specialist-store.test.ts`

**Interfaces:**
- Consumes: `Specialist`, `SpecialistInput` from `@yuri/shared-types`.
- Produces:
  ```ts
  export interface SpecialistVersion { id: string; specialistId: string; snapshot: Specialist; changedBy: 'user' | 'yuri'; reason: string; at: number }
  export class SpecialistStore {
    constructor(db?: DB)
    list(): Specialist[]                                 // all, name order
    get(id: string): Specialist | null
    byName(name: string): Specialist | null              // case-insensitive, trimmed
    create(input: SpecialistInput, by: 'user' | 'yuri', reason: string): Specialist   // id `sp_<uuid>`, writes a version row
    update(id: string, patch: Partial<SpecialistInput> & { enabled?: boolean }, by: 'user' | 'yuri', reason: string): Specialist | null  // writes a version row of the PREVIOUS state
    delete(id: string): boolean
    versions(id: string, limit?: number): SpecialistVersion[]   // newest first
    version(versionId: string): SpecialistVersion | null
    pruneVersions(olderThanMs: number, now?: number): number     // 90 days (spec §5)
  }
  ```
  Columns: spec §5 table (`folders_json`, `connectors_json`, `skills_json`, `source_json`, `changed_by`). Uniqueness of `name` is `UNIQUE COLLATE NOCASE`.

- [ ] **Step 1: Write the failing tests** (in-memory `openDb(':memory:')` as the other store tests do)

```ts
it('creates with sp_ id, initials and a version row', () => { const s = store.create(input, 'user', 'created'); expect(s.id).toMatch(/^sp_/); expect(store.versions(s.id)).toHaveLength(1) })
it('byName is case-insensitive', () => { store.create(input, 'user', ''); expect(store.byName('  code REVIEWER ')?.name).toBe('Code reviewer') })
it('refuses a duplicate name', () => { store.create(input, 'user', ''); expect(() => store.create(input, 'user', '')).toThrow(/name/i) })
it('update snapshots the previous state', () => { const s = store.create(input, 'user', ''); store.update(s.id, { goodAt: 'new' }, 'yuri', 'tune'); const v = store.versions(s.id)[0]; expect(v.snapshot.goodAt).toBe('Reviews a diff'); expect(v.changedBy).toBe('yuri') })
it('work_log and spend_entries accept specialist_id, brain, model', () => { /* record a WorkLogEntry with the three fields; SELECT them back */ })
it('pruneVersions drops rows older than 90 days', () => { /* insert with at = now - 91d; expect 1 pruned */ })
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/memory-engine test -- specialist-store`  Expected: FAIL

- [ ] **Step 3: Implement the store and the `db.ts` migration; extend `WorkLogStore.record` and `SpendStore` insert**

- [ ] **Step 4: Run tests, typecheck, build**

Run: `pnpm --filter @yuri/memory-engine test && pnpm --filter @yuri/memory-engine typecheck && pnpm --filter @yuri/memory-engine build`  Expected: PASS (whole package; the migration touches shared tables).

- [ ] **Step 5: Commit** `feat(memory-engine): specialists tables, versions, run linkage columns`

---

### Task 3: `SpecialistService` (daemon rules, versions, Activity)

**Files:**
- Create: `apps/daemon/src/specialists/service.ts`, `apps/daemon/src/specialists/validate.ts`
- Test: `apps/daemon/src/specialists/service.test.ts`, `validate.test.ts`

**Interfaces:**
- Consumes: `SpecialistStore` (Task 2); `BrainRouter.agentsInfo()` shape (`{agent, status:{state,detail?}, capabilities, models: BrainModelOption[]}`); `ActivityLog.record`.
- Produces:
  ```ts
  export interface AgentFacts { agent: BrainId; state: string; detail?: string; capabilities: BrainCapabilities; models: Array<{ id: string; efforts: ReasoningEffort[] }> }
  // validate.ts (pure)
  export function checkAgainstAgent(i: SpecialistInput, facts: AgentFacts | undefined, projectDirs: string[], connectedIds: string[]): Record<string, string>
  //   errors: model not offered → model; effort not offered (ignored for agy, never an error) → effort;
  //   permission 'readonly' needs enforcedReadonly; 'edits' needs auditedEdits && approvals !== 'none'; 'ask' needs approvals !== 'none' → permission;
  //   a folder not inside projectDirs → folders; a connector not connected → connectors.
  export function levelSupport(facts: AgentFacts | undefined): Record<SpecialistPermission, { ok: boolean; why?: string }>
  export function runRefusal(s: Specialist, facts: AgentFacts | undefined): string | null
  //   "The <name> runs on <Agent label>, which <detail>" when state === 'failed' or facts missing; level unsupported → "…can't keep a read-only run from editing your files" / "…its edits can't be recorded for your review" (spec text, CLAUDE.md R39 wording)
  // service.ts
  export class SpecialistService {
    constructor(deps: { store: SpecialistStore; agents: () => Promise<AgentFacts[]>; projectDirs: () => string[]; connected: () => string[]; activity: (e: ActivityEntryInput) => void; onChange: () => void })
    list(): Specialist[]; enabled(): Specialist[]; get(id: string): Specialist | null; byName(name: string): Specialist | null
    create(input: unknown, by: 'user' | 'yuri', reason: string): Promise<{ ok: true; specialist: Specialist } | { ok: false; errors: Record<string, string> }>
    update(id: string, patch: unknown, by: 'user' | 'yuri', reason: string): Promise<{ ok: true; specialist: Specialist } | { ok: false; errors: Record<string, string> }>  // null/''/{} patch fields ignored (spec §6.2a)
    setEnabled(id: string, enabled: boolean, by: 'user' | 'yuri'): boolean
    remove(id: string): boolean
    undo(versionId: string): { ok: true; specialist: Specialist | null } | { ok: false; error: string }   // restores snapshot; a 'created' version deletes
    changedByYuri(sinceMs: number): Array<{ versionId: string; specialistId: string; name: string; reason: string; at: number }>  // 7 days (spec §6.2a)
    refusal(s: Specialist): Promise<string | null>
  }
  ```
  Activity entries (`kind: 'specialist'`, status `done`): "Yuri created the <name> (<Agent>, <level>)", "Yuri changed the <name>: <reason>", "Yuri retired the <name>"; user changes are logged `info` ("You …"). `onChange` fires after every mutation (the server broadcasts).

- [ ] **Step 1: Write the failing tests** (`validate.test.ts`: one `it` per error branch above with a fake `AgentFacts`; `service.test.ts`: in-memory store, fake agents)

```ts
it('refuses readonly on an agent without enforcedReadonly', () => { expect(checkAgainstAgent({ ...good, agent: 'agy', permission: 'readonly' }, agyFacts, dirs, []).permission).toMatch(/read-only/) })
it('refuses a model the agent does not offer', ...)
it('ignores effort for agy', ...)
it('refuses a folder outside projectDirs', ...)
it('runRefusal names the agent when failed', () => { expect(runRefusal(s, { ...claudeFacts, state: 'failed', detail: "isn't signed in" })).toBe("The Code reviewer runs on Claude Code, which isn't signed in") })
it('create by yuri records an Activity entry and a version', ...)
it('update ignores null, empty string and empty object fields', ...)
it('undo of a created version deletes the specialist', ...)
it('changedByYuri lists only yuri changes within 7 days', ...)
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/daemon test -- specialists/`  Expected: FAIL

- [ ] **Step 3: Implement `validate.ts` then `service.ts`**

- [ ] **Step 4: Run**  `pnpm --filter @yuri/daemon test -- specialists/`  Expected: PASS

- [ ] **Step 5: Commit** `feat(daemon): SpecialistService with agent checks, versions, undo`

---

### Task 4: WS contract and server wiring

**Files:**
- Create: `apps/daemon/src/specialists/ws-contract.ts`
- Modify: `apps/daemon/src/server.ts` (construct `SpecialistService` in the constructor next to `this.routines`; call `handleSpecialistMessage` in `handleMessage` right after `handleRoutineMessage` (~line 3669); add `specialists_state` to the join snapshot (~line 1634); broadcast on `onChange` debounced 250 ms)
- Modify: `packages/memory-engine/src/work-log-store.ts` (`historyPage(q)`)
- Test: `apps/daemon/src/specialists/ws-contract.test.ts`

**Interfaces:**
- Consumes: `SpecialistService` (Task 3).
- Produces (spec §8, this plan's subset):
  ```ts
  export const SPECIALIST_TYPES = new Set(['get_specialists','create_specialist','update_specialist','delete_specialist','set_specialist_enabled','undo_specialist_change','get_specialist_history'])
  export function handleSpecialistMessage(svc: SpecialistService, history: (q: HistoryQuery) => HistoryPage, payload: any, reply: (m: object) => void): Promise<boolean>
  // UI → daemon payloads: {type, requestId?, input?|id?|patch?|enabled?|versionId?|specialistId?|before?|limit?}
  // Daemon → UI: specialists_state {specialists, changedByYuri}; specialist_op_result {requestId, ok, id?, errors?}; specialist_history {requestId, rows, hasMore}
  export function specialistsStateMessage(svc: SpecialistService): { type: 'specialists_state'; specialists: Specialist[]; changedByYuri: … }
  ```
  `HistoryQuery = { specialistId?: string; before?: number; limit?: number }` (limit clamped 1–200, default 50); `HistoryPage = { rows: HistoryRow[]; hasMore: boolean }`; `HistoryRow = { jobId, specialistId, specialistName, task, status, outcome, brain, model, startedAt, endedAt, costUsd: number | null, tokensIn, tokensOut }` read from `work_log LEFT JOIN spend_entries ON spend_entries.ref_id = work_log.id` (`WorkLogStore.historyPage(q)`).

- [ ] **Step 1: Write the failing tests** (fake service, capture `reply`)

```ts
it('returns false for other types', ...)
it('create_specialist answers specialist_op_result with errors on bad input', ...)
it('get_specialist_history clamps limit to 200 and echoes requestId', ...)
it('undo_specialist_change answers ok and the service was called with the versionId', ...)
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/daemon test -- specialists/ws-contract`  Expected: FAIL

- [ ] **Step 3: Implement the contract, `historyPage`, and the server wiring**

- [ ] **Step 4: Run**  `pnpm --filter @yuri/memory-engine build && pnpm --filter @yuri/daemon test -- specialists && cd apps/daemon && ../../node_modules/.bin/tsc --noEmit`  Expected: PASS, no type errors.

- [ ] **Step 5: Commit** `feat(daemon): specialists WS contract, snapshot, history page`

---

### Task 5: Specialist runs through the router (pin, instructions, folder, bookkeeping)

**Files:**
- Modify: `apps/daemon/src/brain/brain.ts` (`RunJobOptions.specialist?: SpecialistRun`), `apps/daemon/src/brain/brain-router.ts` (`runJob`: pin path; `BrainProgress` fields), `apps/daemon/src/job-manager.ts` (`DispatchOpts.specialist?`; `dispatch` forces `dispatchViaSdk` when set; passes it to `runJob`; `Job.specialistId?`), `apps/daemon/src/server.ts` `recordWork` (~948: write `specialistId`, `brain`, `model` from the job/route), the spend booking for jobs (pass `specialistId`), `apps/daemon/src/brain/opencode-brain.ts` (`metadata.yuri.specialistId`), `apps/daemon/src/brain/runs.ts` (`BrainRun.specialistId?`), `apps/daemon/src/brain/claude/claude-brain.ts` + `agy/agy-brain.ts` (set it on the run), `apps/daemon/src/projects/agent-brief.ts` (`composeAgentPrompt` accepts a role block first)
- Create: `apps/daemon/src/specialists/run.ts` (pure: `SpecialistRun`, `resolveSpecialistCwd`, `roleBlock`)
- Test: `apps/daemon/src/specialists/run.test.ts`, extend `apps/daemon/src/brain/brain-router.test.ts`, `apps/daemon/src/job-manager.test.ts`

**Interfaces:**
- Consumes: `Specialist`; `runRefusal` (Task 3).
- Produces:
  ```ts
  export interface SpecialistRun { id: string; name: string; agent: BrainId; model: string; effort: ReasoningEffort; instructions: string; profile: ProfileName; folders: string[]; connectors: string[]; skills: string[] }
  export function toSpecialistRun(s: Specialist): SpecialistRun     // permission → profile: readonly→'readonly', ask→'default', edits→'default' (the grant is plan 2)
  export function resolveSpecialistCwd(s: Pick<SpecialistRun,'folders'|'name'>, requested: string | undefined, workspace: string): { ok: true; cwd: string } | { ok: false; error: string }
  //   requested inside a folder (after path.resolve) → it; none requested → folders[0] ?? workspace; requested outside → error "The <name> only works in <folders joined>"
  export function roleBlock(s: Pick<SpecialistRun,'name'|'instructions'|'skills'>): string   // "## Your role: <name>\n<instructions>\n\nUse these skills when relevant: a, b" (skills line only when any)
  ```
  Router behaviour when `opts.specialist` is set (spec §6.1): pick `this.registered().find(b => b.id === specialist.agent)`; if missing or `status.state === 'failed'` or capability check fails → `Promise.reject(new Error(runRefusal text))` **before** `tasks.begin`; `tier` = `'deep'`, `first = { tier: 'deep', model: { model: specialist.model, effort: specialist.effort } }` (no `modelFor`, no `pickTier`/`decideTier`); prompt = `roleBlock + '\n\n' + jobPrompt`; `tasks.begin({..., specialistId})`; pass `specialist` through to `b.runJob` so each brain tags its session/run.
  `BrainProgress` gains `specialistId?: string; jobId?: string; sessionId?: string; needs?: 'approval' | 'question'; toolUseCount?: number; tokens?: number` — `BrainTasks.begin` accepts `specialistId`/`jobId`; a new `BrainTasks.meta(taskId, patch: Partial<Pick<BrainProgress,'sessionId'|'needs'|'toolUseCount'|'tokens'>>)`; `stage()` increments `toolUseCount` on `using_tool` and sets `needs` on `waiting_approval`/`waiting_answer`, clears it on any other stage.
  `JobManager.dispatch(agent, task, cwd, opts)`: when `opts.specialist` → `dispatchViaSdk` regardless of `agent`; `job.specialistId = opts.specialist.id`; `onSession` → `tasks.meta(taskId, { sessionId })` via the existing `jobOfTask` map (add the reverse map).

- [ ] **Step 1: Write the failing tests**

```ts
// run.test.ts
it('resolveSpecialistCwd keeps a requested folder inside', ...)
it('resolveSpecialistCwd falls back to the first folder, else the workspace', ...)
it('folder outside the specialist\'s folders is refused', () => { expect(resolveSpecialistCwd({ name: 'Code reviewer', folders: ['/a'] }, '/b', '/ws')).toEqual({ ok: false, error: expect.stringContaining('/a') }) })
it('roleBlock omits the skills line when empty', ...)
// brain-router.test.ts (existing fakes)
it('specialist run on a failed brain fails before start', async () => { await expect(router.runJob('t', '/a', { specialist: { ...run, agent: 'claude' } })).rejects.toThrow(/Code reviewer runs on Claude/); expect(tasks.list()).toHaveLength(0) })
it('specialist run pins brain, model and effort and skips tiers', async () => { /* fake claude brain records runJob args: model 'sonnet', effort 'high'; opencode never called */ })
it('specialist run prepends the role block to the prompt', ...)
it('BrainTasks.meta sets sessionId and needs; using_tool increments toolUseCount', ...)
// job-manager.test.ts
it('dispatch with a specialist goes through the router even for agent claude', ...)
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/daemon test -- specialists/run brain-router job-manager`  Expected: FAIL

- [ ] **Step 3: Implement `run.ts`; the router pin path; `BrainTasks` fields; job-manager forcing; per-brain session tagging; `recordWork` and spend linkage**

- [ ] **Step 4: Run**  `pnpm --filter @yuri/daemon test && cd apps/daemon && ../../node_modules/.bin/tsc --noEmit`  Expected: PASS

- [ ] **Step 5: Commit** `feat(daemon): specialist runs pinned through the router with live meta`

---

### Task 6: Yuri picks — roster in the voice prompt, `dispatch_subagent.specialist`

**Files:**
- Create: `apps/daemon/src/specialists/roster.ts` (pure)
- Modify: `apps/daemon/src/system-instruction.ts` (`SystemInstructionParts.specialistsContext?`; pushed right after `agentsContext`), `apps/daemon/src/server.ts` (~3106: build it; re-send on `onChange` with the existing `[System] … replaces what you were told` pattern at ~2688), `apps/daemon/src/agents/tool-agent.ts` (`dispatch_subagent`: new `specialist` string param; handler resolves it first)
- Test: `apps/daemon/src/specialists/roster.test.ts`, extend `apps/daemon/src/agents/tool-agent-schema.test.ts`, new `apps/daemon/src/agents/dispatch-specialist.test.ts`

**Interfaces:**
- Consumes: `SpecialistService.enabled()`, `toSpecialistRun`, `resolveSpecialistCwd`, `refusal` (Tasks 3, 5).
- Produces:
  ```ts
  export function rosterBlock(list: Specialist[]): string   // '' when empty; else "--- SPECIALISTS ---\n- <name> (<Agent label>): <goodAt>" ≤ 12 lines × 200 chars; ends with one line: "Pick the one whose line fits, or the one the user named; leave `specialist` out for work none covers."
  export function matchSpecialistName(text: string, list: Specialist[]): Specialist | null   // case-insensitive, leading "the " dropped, longest name wins; '' → null
  export function namedInTask(task: string, list: Specialist[]): Specialist | null          // "ask the researcher to…", "have the code reviewer…": ASK verbs as in workers.ts, name must appear
  ```
  Handler order in `dispatch_subagent` when `args.specialist` (or `namedInTask(task)` finds one): resolve → `refusal` → `resolveSpecialistCwd` → spend gate → `jobManager.dispatch(s.agent, task, cwd, { specialist: toSpecialistRun(s), brief, check })` (no `model`, no `workers`, no `tierArgs`); the result string says `Handing that to the <name>.` instead of the generic text. Unknown name → `{ success: false, error: "I don't have a specialist called <x>." }`. A daemon-side `namedInTask` hit overrides a different `args.specialist` (spec §6.2 "naming wins").

- [ ] **Step 1: Write the failing tests**

```ts
it('rosterBlock lists enabled specialists, one line each, capped at 12', ...)
it('matchSpecialistName drops a leading "the" and ignores case', ...)
it('namedInTask finds "ask the researcher to look up X" but not a bare mention', ...)
it('unknown specialist name is refused', async () => { /* handler with args.specialist 'ghost' → success false, error /don't have a specialist called ghost/, dispatch not called */ })
it('a named specialist in the task wins over args.specialist', ...)
it('specialist dispatch passes no model/workers and says Handing that to', ...)
it('tool schema has the specialist string param', ...)
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/daemon test -- roster dispatch-specialist tool-agent-schema`  Expected: FAIL

- [ ] **Step 3: Implement `roster.ts`, the prompt section, the re-send, the tool param and handler branch**

- [ ] **Step 4: Run**  `pnpm --filter @yuri/daemon test && cd apps/daemon && ../../node_modules/.bin/tsc --noEmit`  Expected: PASS

- [ ] **Step 5: Commit** `feat(daemon): specialists in Yuri's prompt; dispatch_subagent picks by name`

---

### Task 7: Her thinker — roster in the plugin brief, non-blocking `yuri_delegate` to a specialist

**Files:**
- Modify: `apps/daemon/src/connectors/brain-tools.ts` (`yuri_delegate` gains `specialist?: string`; description lists it), `apps/daemon/src/connectors/plugin-routes.ts` (`brief`: append `rosterBlock(...)` for non-summary sessions; `delegate`: specialist branch), `packages/opencode-plugin/src/*` (the `delegate` tool's schema mirrors the new arg; rebuild), `apps/daemon/src/server.ts` `runDelegation` (~2152: specialist branch returns at once)
- Test: extend `apps/daemon/src/connectors/plugin-routes.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 5, 6.
- Produces: `PluginRouteDeps.delegate(sessionID, worker | undefined, task, directory, signal, specialist?: string)`; with `specialist`: the `namedWorkers` gate is skipped (spec §6.2); refused from a session that is itself a specialist run (`metadata.yuri.specialistId` set, or `BrainRun.specialistId`) with "A specialist can't hand work to another specialist."; refused from `summary`; otherwise `jobManager.dispatch(...)` as Task 6 and **returns immediately** `{ jobId, text: "The <name> is on it; I'll hear when it's done." }` (not `dispatchAndWait`; spend stays `job`/`brain-job`).

- [ ] **Step 1: Write the failing tests**

```ts
it('delegate with a specialist skips the workers gate and returns a job id at once', ...)
it('delegate with a specialist is refused from a specialist run', ...)
it('brief carries the roster for a think session and not for a summary', ...)
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/daemon test -- plugin-routes`  Expected: FAIL

- [ ] **Step 3: Implement; rebuild the plugin**  `pnpm --filter @yuri/opencode-plugin build`

- [ ] **Step 4: Run**  `pnpm --filter @yuri/daemon test -- plugin-routes brain-tools && cd apps/daemon && ../../node_modules/.bin/tsc --noEmit`  Expected: PASS

- [ ] **Step 5: Commit** `feat(daemon): thinker can delegate to a specialist without blocking`

---

### Task 8: Yuri manages the roster (voice tools, MCP tools, `specialist_rights` card)

**Files:**
- Create: `apps/daemon/src/specialists/yuri-tools.ts` (handlers shared by voice and MCP)
- Modify: `apps/daemon/src/agents/tool-agent.ts` (register `create_specialist`, `update_specialist`, `retire_specialist`), `apps/daemon/src/connectors/brain-tools.ts` + `plugin-routes.ts` (`yuri_specialist_create/_update/_retire`; refused from `summary` and specialist runs), `apps/daemon/src/approvals.ts` (`kind` union + `specialist_rights` builder: `who: 'Yuri'`, `once: true`, `canAlways: false`, target = `"<name>: edit files in <folders>"`), `apps/desktop-ui/src/renderer/lib/approval-groups.ts` + `approval-group-keys.fixture.ts` + daemon `approval-burst.ts` (add `specialist_rights` to the solo kinds — all three, CLAUDE.md §4)
- Test: `apps/daemon/src/specialists/yuri-tools.test.ts`, the three approval-group tests

**Interfaces:**
- Consumes: `SpecialistService` (Task 3), `ApprovalBroker.ask` (as `routine_allow_changes` uses it).
- Produces:
  ```ts
  export function makeYuriSpecialistTools(d: { svc: SpecialistService; approvals: { ask(req): Promise<'yes' | 'no' | 'timeout' | 'no_window'> }; speak?: (line: string) => void }): {
    create(input: unknown, reason: string): Promise<ToolResult>
    update(id: string | undefined, name: string | undefined, patch: unknown, reason: string): Promise<ToolResult>   // by id or by name
    retire(idOrName: string, reason: string): Promise<ToolResult>
  }
  ```
  Rules (spec §6.2a): `permission` defaults to `readonly` (or `ask` when `levelSupport(...).readonly.ok` is false); `edits` on create, or a patch raising to `edits`, asks with the `specialist_rights` card first; `no`/`timeout`/`no_window` → saved with the previous level (create: `readonly`/`ask`) and the result says so; `update` with `null`/`""`/`{}` fields ignored; every success returns `"Done — <Activity line>. Tell the user in one sentence."`.

- [ ] **Step 1: Write the failing tests**

```ts
it('create defaults to readonly and never asks', ...)
it('create with edits asks specialist_rights; a no saves it as readonly', ...)
it('update raising to edits asks; lowering never asks', ...)
it('null and empty patch fields are ignored', ...)
it('retire disables, never deletes', ...)
it('specialist_rights is a solo approval', /* in the three group tests */)
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/daemon test -- yuri-tools approval-burst && pnpm --filter @yuri/desktop-ui test -- approval-groups`  Expected: FAIL

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run**  same commands + `cd apps/daemon && ../../node_modules/.bin/tsc --noEmit`  Expected: PASS

- [ ] **Step 5: Commit** `feat(daemon): Yuri creates, tunes and retires specialists; rights need a yes`

---

### Task 9: Per-run connector filter at the endpoint

**Files:**
- Modify: `apps/daemon/src/connectors/endpoint.ts` (`tools/list` ~270 and `tools/call` ~285: when the caller's run is a specialist run, hide/refuse hub tools whose connector id is not in `connectors`; `yuri_*` untouched), `apps/daemon/src/brain/cli-brains.ts` / `opencode-brain.ts` (expose `specialistConnectors(sessionOrRun) → string[] | null` through the existing `brain` deps, next to `sessionKind`)
- Test: extend `apps/daemon/src/connectors/endpoint.test.ts`

**Interfaces:** `BrainCallDeps.specialistConnectors?: (callerSession: string | undefined, run: BrainRun | undefined) => Promise<string[] | null>` — `null` = not a specialist run (no filter). Hub tool → connector id mapping: use the hub's existing tool index (`tool-index.ts`).

- [ ] **Step 1: Write the failing tests**

```ts
it('tools/list from a specialist run hides tools of other connectors', ...)
it('tools/call to a hidden connector is refused with the spec text', () => { /* error message "This specialist isn't allowed to use gmail" */ })
it('yuri_* tools stay listed for a specialist run', ...)
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/daemon test -- endpoint`  Expected: FAIL

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run**  `pnpm --filter @yuri/daemon test -- endpoint connectors && cd apps/daemon && ../../node_modules/.bin/tsc --noEmit`  Expected: PASS

- [ ] **Step 5: Commit** `feat(daemon): specialist runs see only their connectors`

---

### Task 10: Renderer store, socket cases, Team view skeleton with Specialists · Agents · History tabs

**Files:**
- Create: `apps/desktop-ui/src/renderer/stores/specialists.ts`, `components/views/TeamView.tsx`, `components/views/SpecialistForm.tsx`, `components/views/team/{SpecialistsTab,AgentsTab,HistoryTab}.tsx`, `lib/team/specialist-ui.ts` (pure: `levelLabel`, `costText`), `styles/team.css` (import in `index.css`)
- Modify: `stores/ui.ts` (`ViewId` + `'team'`), `components/shell/Rail.tsx` (route after `routines`, glyph from the prototype, badge = waiting runs + unseen Yuri changes), `components/views/index.ts`, `components/shell/Stage.tsx` (`view === 'team'`), `hooks/useDaemonSocket.ts` (cases `specialists_state`, `specialist_op_result`, `specialist_history`), `lib/brain-progress.ts` (mirror the new `BrainProgress` fields)
- Test: `lib/team/specialist-ui.test.ts`, `stores/specialists.test.ts`

**Interfaces:**
- Consumes: Task 4 messages; `thinker_models` (`agents[]`) and `thinker_status.statuses` already in the renderer stores.
- Produces (store): `useSpecialistsStore: { specialists: SpecialistUI[]; changedByYuri: ChangeUI[]; opResults: Record<string, OpResult>; history: { rows: HistoryRowUI[]; hasMore: boolean; requestId: string }; seenChangesAt: number; selectedTaskId: string | null; setState(...); setOpResult(...); setHistory(...); markChangesSeen(); selectTask(id) }` — `SpecialistUI` mirrors `Specialist` (renderer imports no workspace packages, as `stores/routines.ts` says).
  - **Specialists tab:** cards as in the prototype (`.sp-card`: initials, name, agent · model · level chips, goodAt, folders, connectors, skills; enable `Switch`; Edit; Delete with the 3 s confirm pattern from `RoutinesView`); "Changed by Yuri · <reason> · Undo" line per card from `changedByYuri`; **New specialist** opens `SpecialistForm` (fields per spec §7.1, validation errors from `specialist_op_result.errors`; models/efforts from `thinker_models.agents[]`; level radios disabled with reason from the agent's capabilities; folders from `projectDirs`; connectors from the integrations store's connected ones; starter templates "Code reviewer" and "Researcher" filling instructions + goodAt).
  - **Agents tab:** one row per `thinker_models.agents[]` entry (status, version, capabilities in plain words, Refresh → `get_thinker_models {force:true}`, count of specialists on it; Codex row "not supported yet").
  - **History tab:** `get_specialist_history` on open and on filter change; rows per spec §7.1; expand shows outcome.

- [ ] **Step 1: Write the failing tests**

```ts
it('levelLabel maps readonly/ask/edits to the three spec phrases', ...)
it('costText shows $ for a cost, tokens for agy (null cost), never invents', ...)
it('store replaces specialists on specialists_state and keeps opResults by requestId', ...)
it('markChangesSeen clears the unseen count', ...)
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/desktop-ui test -- team specialists`  Expected: FAIL

- [ ] **Step 3: Implement store + socket + view + tabs + form + css (tokens only, no raw hex)**

- [ ] **Step 4: Run**  `pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui typecheck`  Expected: PASS

- [ ] **Step 5: Manual check** `pnpm dev`: Team in the rail opens beside Yuri; create "Code reviewer" from the template; it appears in Activity and the roster (ask Yuri "who's on your team?").

- [ ] **Step 6: Commit** `feat(desktop-ui): Team view with Specialists, Agents and History`

---

### Task 11: Live tab — the constellation and the side panel

**Files:**
- Create: `lib/team/constellation.ts` (pure layout + tones), `components/views/team/{LiveTab,Constellation,RunPanel}.tsx`
- Modify: `TeamView.tsx` (Live is the default tab, badge count), `styles/team.css`
- Test: `lib/team/constellation.test.ts`

**Interfaces:**
```ts
export interface NodeModel { id: string; label: string; initials: string; tone: 'working' | 'needs' | 'failed' | 'done' | 'idle'; angle: number; orbit: 1 | 2; flowing: boolean; task?: BrainProgress; specialistId?: string }
export function constellation(q: { tasks: BrainProgress[]; specialists: SpecialistUI[]; now: number }): { nodes: NodeModel[]; roster: SpecialistUI[] }
//  one node per unfinished (or finished < 10 min) task; label = specialist name when specialistId matches, else "Yuri's brain" (think) / "<Agent> job" / "Routine: <title>" / "Study: <title>";
//  tone: needs when task.needs or isWaiting; failed; done; else working; flowing = now - updatedAt < 20_000;
//  ≤ 8 nodes on orbit 1 (evenly spaced from -90°), the rest on orbit 2; roster = enabled specialists with no running task.
export function nodeTone(t: Pick<BrainProgress,'stage'|'needs'>): NodeModel['tone']
```
  `Constellation` draws Yuri at the centre (reuse `Orb` in `mode="mini"` inside a 120px box), nodes as `.const-node[data-tone]`, tethers as SVG lines with the `flow` dash animation while `flowing`; click → `RunPanel` (name, agent · model · elapsed · cost from `spend_state` when the run's spend row exists, else "—"; live log `.mlog`; the run's pending approval cards and question drawn with the existing permission/question components filtered by `task.sessionId`; **Stop** → `cancel_brain_task`). Clicking a roster chip opens the Specialists tab with that card expanded. `selectedTaskId` from the store (set by satellites, Task 12) opens the panel on mount. `prefers-reduced-motion`: no dash animation.

- [ ] **Step 1: Write the failing tests**

```ts
it('names a specialist run by its specialist and a think as Yuri\'s brain', ...)
it('three concurrent runs make three nodes keyed by taskId', ...)
it('a finished run stays as done until 10 min then drops', ...)
it('needs beats working; failed beats done', ...)
it('ninth node goes to orbit 2', ...)
it('roster lists enabled specialists not running', ...)
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/desktop-ui test -- constellation`  Expected: FAIL

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run**  `pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui typecheck`  Expected: PASS

- [ ] **Step 5: Manual check** with a running job: node appears tethered; Stop cancels; an approval card shows inside the panel.

- [ ] **Step 6: Commit** `feat(desktop-ui): Team Live constellation with run panel`

---

### Task 12: Satellites around the orb (and Mochi)

**Files:**
- Create: `lib/satellites.ts` (pure), `components/shell/Satellites.tsx`, `styles/satellites.css`
- Modify: `components/shell/Stage.tsx` (mount `<Satellites />` after `<Avatar />`, before `TopBar`), `lib/presence.ts` (export `readOrbLive(el: HTMLElement): { x: number; y: number; r: number } | null` reading `--orb-live-x/-y/-r`)
- Test: `lib/satellites.test.ts`

**Interfaces:**
```ts
export interface Satellite { id: string; initials: string; tone: 'working' | 'needs' | 'failed'; x: number; y: number; title: string; pulseAt: number }
export function satellites(q: { tasks: BrainProgress[]; specialists: SpecialistUI[]; orb: { x: number; y: number; r: number }; t: number; speaking: boolean; reduced: boolean; corner: boolean }): { dots: Satellite[]; overflow: number }
//  unfinished tasks only; ≤ 6, overflow = rest; orbit radius r + 26 (r + 14 when corner); angle = base_i + (reduced||speaking ? 0 : t / 40_000 * 2π); title "<name> · <latest log line>"; pulseAt = last log line's at.
```
  `Satellites` reads tasks + orb vars each animation frame (`requestAnimationFrame`, like `Orb.tsx`, stopped when hidden), draws `.sat[data-tone]` buttons with a tether `<line>` that gets `.pulse` for 600 ms after `pulseAt` changes; hover → `title`; click → `useUIStore.setView('team')` + `useSpecialistsStore.selectTask(id)`; pointer events only on dots; `speaking` from the connection store (`display === 'speaking'`); hidden when the window is mini/tray.

- [ ] **Step 1: Write the failing tests**

```ts
it('places ≤ 6 dots on r + 26 and reports overflow', ...)
it('does not rotate while speaking or under reduced motion', ...)
it('uses r + 14 in the corner', ...)
it('tone needs for a waiting run', ...)
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/desktop-ui test -- satellites`  Expected: FAIL

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run**  `pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui typecheck`  Expected: PASS

- [ ] **Step 5: Manual check** orb + Mochi, home and corner, speaking pause, click → Team/Live.

- [ ] **Step 6: Commit** `feat(desktop-ui): satellites orbit the orb while specialists work`

---

### Task 13: In motion rows named by specialist

**Files:**
- Modify: `lib/home/in-motion.ts` (`inMotion` takes `specialists?: SpecialistUI[]`; a task with `specialistId` gets `initials` = the specialist's, `name` = its name; `MotionRow.initials` widens to `string`), `components/home/InMotionCard.tsx` (pass the store's specialists)
- Test: `lib/home/in-motion.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
it('a specialist run shows its name and initials', () => { const rows = inMotion({ jobs: [], sessions: [], now, brain: [task({ specialistId: 'sp_1' })], specialists: [{ id: 'sp_1', name: 'Code reviewer', initials: 'CR', … }] }); expect(rows[0]).toMatchObject({ name: 'Code reviewer', initials: 'CR' }) })
```

- [ ] **Step 2: Run to verify failure**  `pnpm --filter @yuri/desktop-ui test -- in-motion`  Expected: FAIL

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run**  `pnpm --filter @yuri/desktop-ui test -- in-motion home && pnpm --filter @yuri/desktop-ui typecheck`  Expected: PASS

- [ ] **Step 5: Commit** `feat(desktop-ui): In motion names specialist runs`

---

### Task 14: Spoken start and completion by name

**Files:**
- Modify: `apps/daemon/src/server.ts` where a dispatched job is announced and where a finished job is spoken (search `recordDispatchedJob` and the job-settled speech path) so a job with `specialistId` is announced "Handing that to the <name>." and finished "The <name> is done: …".
- Test: extend the existing announcement test (`agents/job-record.test.ts` or the server's announcement helper test).

- [ ] **Step 1: Write the failing test** `it('announces a specialist job by name', ...)`
- [ ] **Step 2: Run to verify failure**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run**  `pnpm --filter @yuri/daemon test && cd apps/daemon && ../../node_modules/.bin/tsc --noEmit`  Expected: PASS
- [ ] **Step 5: Commit** `feat(daemon): specialist jobs announced by name`

---

### Task 15: Docs, full build, manual walk

**Files:**
- Modify: `CLAUDE.md` (§3 rows for `specialists/*`, `TeamView`, `Satellites`; §4 "Specialists messages" paragraph listing every type from Task 4 and the `specialist_rights` card kind; a short "Specialists" subsection under the thinker notes: pin, no fallback, roster, `yuri_delegate` non-blocking, connector filter)
- Create: `docs/TESTING-specialists.md` (the manual walk: create from template → ask Yuri to use it → watch Team/satellites/In motion → Stop → History row; Yuri creates one by voice → Undo; `edits` request → `specialist_rights` card)

- [ ] **Step 1: Write the docs**
- [ ] **Step 2: Full verification**  `pnpm typecheck && pnpm --filter @yuri/daemon test && pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/memory-engine test && pnpm --filter @yuri/shared-types test && pnpm build`  Expected: all PASS
- [ ] **Step 3: Manual walk** per `docs/TESTING-specialists.md` in `pnpm dev`; note anything that fails in the doc, plainly.
- [ ] **Step 4: Commit** `docs: specialists foundation`

---

## Plan 2 (next): judgment layer

`2026-10-29-specialists-judgment.md` will cover spec §6.7 (hard-line classifier, `specialist_policy` rules, `Brain.judge` on all three adapters with the `judge` spend source and caps, the specialist grant on the two approval paths, decision rows + `reasonType`, headless deny), §7.1 Decisions tab + policy list, §6.6 import offers with duplicate handling, the hand-back review/`flagged` chip, the `blocked` stage, and the **Claude sandbox spike** that decides whether Yuri may approve shell on Claude runs. It starts from this plan's `SpecialistRun`, `BrainProgress` fields and `RunPanel`.
