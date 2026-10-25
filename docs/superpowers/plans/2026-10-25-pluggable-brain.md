# Pluggable Brain — Master Plan (foundation → parallel lanes → integration)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user pick opencode, Claude Code or Antigravity CLI (agy) as Yuri's whole brain — thinks, roll-ups, her jobs, routines, project studies — with today's opencode behaviour, capability-aware cross-agent fallbacks, and fast/deep/max models with a reasoning effort per tier.

**Architecture:** A `Brain` interface (today's opencode surface + `capabilities`); `OpencodeBrain` implements it unchanged; shared run plumbing for CLI brains (per-run token registry, approvals on Yuri's cards, questions as forms, Yuri's tools on the loopback MCP); a `BrainRouter` that resolves `ai.brain`, picks the tier, skips brains that can't do a kind of work safely, falls back, and routes ids. `ClaudeBrain` and `AgyBrain` are built in parallel lanes on top.

**Tech Stack:** TypeScript, Node child_process, vitest, existing loopback MCP endpoint and agent-watch hook bridge, React renderer.

**Spec:** `docs/superpowers/specs/2026-10-25-pluggable-brain-design.md`
**Lanes:** `docs/superpowers/plans/2026-10-25-pluggable-brain-lane-claude.md`, `docs/superpowers/plans/2026-10-25-pluggable-brain-lane-agy.md`
**Learnings log:** `docs/thinkers/adapter-playbook.md` — read before starting; every task's last step appends what it learned.

## How to run it

```
Phase A  Foundation  F0 → F6        one branch, in order            feat/pluggable-brain
Phase B  Lanes       Claude C1–C4  ║  agy A1–A4   in parallel     feat/pluggable-brain-claude, feat/pluggable-brain-agy
                                                                    (each a worktree branched from the end of Phase A)
Phase C  Integration I1 → I4        in order, after both lanes are merged back into feat/pluggable-brain
```

- **Lane rule:** a lane edits only its own folder (`apps/daemon/src/brain/claude/**` or `apps/daemon/src/brain/agy/**`), its
  playbook section, and — agy only — `apps/daemon/src/agy/**` (Yuri's existing agy approval hook). Anything else a lane
  needs is a foundation gap: stop, add it to Phase A on the main branch, and rebase the lane.
- **Lanes do not register their brain** with the router; I1 does (one line each), so the lanes never touch a shared file.
- Each lane ends green on its own: its tests, `cd apps/daemon && ../../node_modules/.bin/tsc --noEmit`, full daemon suite.
- Merge order into `feat/pluggable-brain`: whichever lane finishes first, then the other (rebase if needed), then Phase C.

## Global Constraints

- With no `ai.brain` in config, behaviour is byte-for-byte today's opencode path; existing tests pass unedited except import paths.
- No new npm dependency; no new `generateContent` call (CLAUDE.md §6).
- Never write to the user's own agent configs (`~/.claude/settings.json`, agy's `settings.json`, `agy mcp add`); per-run flags/files or Yuri-owned files only.
- Never read or reuse an agent's stored credentials/OAuth tokens; only spawn the official binary.
- Thinks never edit files or spawn sub-agents; summaries run with no tools at all (or not on that brain); shell and sub-agents always ask on screen, grant or not.
- Per-run bearer + config + brief files are 0600 and removed at run end; no secret in argv or logs; one bearer per run, revoked at the end.
- Spawn: `detached: true`, kill the process group, always `.on('error')`; `AGENT_WATCH_SKIP=1` inherited, `ECC_GATEGUARD=off` for Claude.
- Exit code alone never means success (agy soft-denies with exit 0): read the agent's status/result.
- Ids: Claude permissions `cperm_<uuid>`, agy permissions `aperm_<uuid>`, CLI-brain forms `yuri-form-cq_<uuid>`; `handlePermissionReply` order stays `aw-` → `yuri-` → brain.
- Tiers: fast/deep required per brain, max optional (→ deep); a think reaches max only by explicit `depth: 'max'`; max steps down to deep when unavailable; each tier has a reasoning effort (`default|low|medium|high|xhigh|max`), unsupported → ignored with an Activity note, never a failure.
- Defaults — Claude: haiku/low, sonnet/default, opus/high. agy: gemini-3.8-flash-low/low, gemini-3.8-flash-high, claude-opus-4-6-thinking/high. Minimum agy 1.4.7.
- Live progress: every brain emits `BrainProgress` stages from its own stream (no model call); log lines are user-safe (tool + path/one-line command ≤ 120 chars, never output/contents/tokens/prompts); `brain_tasks` broadcast throttled to 4/s, finished tasks kept 10 min.
- Tests inject `spawn`; no test runs a real agent except opt-in live tests (`YURI_CLAUDE_IT=1`, `YURI_AGY_IT=1`).
- Verify per package: `typecheck` → `test` → `build` (CLAUDE.md §1); rebuild `@yuri/shared-types` after editing it.

## Review Focus

1. Agent not installed / not logged in / too old → status `failed` with a readable detail; a think falls back to the next brain instead of a raw error.
2. Usage or quota limit mid-day (Claude usage limit; agy weekly cap, exit 3) → `BrainUnavailable` → next brain answers; the Activity trace names every agent tried.
3. A roll-up configured with agy first → agy skipped ("no tool-free mode"), next brain summarises; a routine in allow mode with an agy brain lacking approvals → skipped, not run unguarded.
4. Daemon restart while a CLI-brain job runs → marked interrupted, token revoked, temp files removed, its cards expired.
5. A big coding job in a project folder → max model; max unavailable → steps down to deep instead of failing.
6. A short but hard question ("why is the build slow?") → deep; a quick think that fails → retried once on deep before another agent.
7. A Bash/run_command in a routine-allow run → card on screen, never auto-approved; an edit in the same run → auto-approved and recorded on the grant.

---

## Phase A — Foundation (in order, branch `feat/pluggable-brain`)

### Task F0: Spikes against the real CLIs + recorded fixtures

**Files:**
- Create: `apps/daemon/src/brain/claude/__fixtures__/stream-think.jsonl`, `stream-tool.jsonl`, `stream-error.jsonl`
- Create: `apps/daemon/src/brain/agy/__fixtures__/stream-think.jsonl`, `stream-tool.jsonl`, `stream-error.jsonl`
- Create: `docs/superpowers/specs/2026-10-25-brain-spikes.md`
- Modify: `docs/thinkers/adapter-playbook.md`

- [ ] **Step 1 (Claude, `--model haiku`):** record `claude -p "say hi" --output-format stream-json --verbose --permission-mode default --session-id <uuid>`; a run that calls one tool through `--permission-prompt-tool` against the dev endpoint. Answer: (a) `--settings <file>` `permissions.allow` honoured alongside the user's settings; (b) `Task` sub-agent calls reach the prompt tool; (c) SIGINT mid-turn still emits `result`; (d) `--tools "" --strict-mcp-config` → no tools in `init`; (e) `--resume` after `-p` keeps history; (f) not-logged-in / usage-limit output; (g) `--append-system-prompt-file` exists; (h) `--effort low` with haiku in `-p`: accepted, ignored or error; `--effort max` with opus.
- [ ] **Step 2 (agy, `--model gemini-3.8-flash-low`):** `agy --version` and confirm latest; record `agy -p "say hi" --output-format stream-json`; a run that wants `run_command`. Answer: (i) does a PreToolUse hook fire headless, and can it hold for a human decision (timeout ≥ 120 s)? (j) is there any per-run or workspace-scoped MCP config Yuri can own (temp cwd `.agents/…`?) without touching the user's settings — and does an MCP tool then need an allow rule; (k) any tool-free run switch; (l) `--effort` names accepted per model; (m) quota-hit / not-signed-in output (exit 3, `AGY_ERROR`); (n) SIGINT → `status: INTERRUPTED`; (o) the existing `yuri-approvals` hook (`apps/daemon/src/agy/approval-hook.ts`, verified on 1.4.3) still fires for `-p` runs on 1.4.7 with `YURI_AGY_JOB` set.
- [ ] **Step 3 (opencode):** does v2 `session.prompt` accept `model.variant`, and where `provider.list` lists variants.
- [ ] **Step 4:** Write every answer (command + observed output) in the spikes doc, and append each to the playbook (Symptom → Cause → Rule). Record the rulings the plans use when an answer is "no": Claude (a) no → `persistsAlways:false`; (b) no → `Task` denied in every profile; (g) no → brief in the prompt; agy (i) no → `approvals:'none'`; (j) no → `yuriTools:false`; (k) no → `toolFreeRuns:false`.
- [ ] **Step 5:** Commit `docs(brain): CLI spikes and stream fixtures for Claude Code and agy`.

### Task F1: Config types and brain choice resolution

**Files:**
- Modify: `packages/shared-types/src/config.ts` (AiConfig)
- Create: `apps/daemon/src/brain/brain-choice.ts`, `brain-choice.test.ts`
- Modify: `apps/daemon/src/settings.ts` (validate `brain` in `update_settings`)

**Interfaces — Produces:**
```ts
export type BrainId = 'opencode' | 'claude' | 'agy';
export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface TierModel { model: string; effort?: ReasoningEffort }   // opencode: "provider/model"
export interface BrainChoice { agent: BrainId; tiers: { fast?: TierModel; deep?: TierModel; max?: TierModel } }
// AiConfig.brain?: { primary: RawBrainChoice; fallbacks?: RawBrainChoice[]; smartTiers?: boolean }
export function resolveBrainChoices(config: YuriConfig): { choices: BrainChoice[]; smartTiers: boolean };
export function parseBrainSetting(v: unknown): { ok: true; brain: AiConfig['brain'] | null } | { ok: false; error: string };
export const BRAIN_DEFAULTS: Record<'claude' | 'agy', { fast: TierModel; deep: TierModel; max: TierModel }>;
```
Raw config accepts the flat forms from the spec (`model`, `fastModel`, `maxModel`; opencode `providerID/modelID`, `fast`, `max`) and `tiers`; all normalise to `BrainChoice`.

- [ ] **Step 1: Tests:**
  - `no ai.brain → [{agent:'opencode', tiers:{deep:{model:'<provider>/<model>'}}}] from ai.thinker, smartTiers false` (and deep absent with no thinker).
  - `ai.brain claude with no models → BRAIN_DEFAULTS.claude (haiku/low, sonnet, opus/high)`; `agy → gemini-3.8-flash-low/low, gemini-3.8-flash-high, claude-opus-4-6-thinking/high`.
  - `flat {agent:'claude', model:'opus', fastModel:'haiku'} → tiers.deep opus, tiers.fast haiku`.
  - `unknown agent dropped; more than 4 entries → first 4; smartTiers defaults true when ai.brain is set`.
  - `parseBrainSetting(null) → clears`; `{primary:{agent:'gemini'}} → ok:false`; `effort 'turbo' → ok:false`.
- [ ] **Step 2:** `pnpm --filter @yuri/daemon test -- brain-choice` → FAIL.
- [ ] **Step 3:** Implement; `update_settings` saves `config.ai.brain` (null deletes); `settings_config` includes it.
- [ ] **Step 4:** `pnpm --filter @yuri/shared-types build && pnpm --filter @yuri/daemon test -- brain-choice settings` → PASS.
- [ ] **Step 5:** Commit `feat(brain): ai.brain choice with tiers, efforts and cross-agent fallbacks`.

### Task F2: `Brain` interface; OpencodeBrain implements it unchanged

**Files:**
- Create: `apps/daemon/src/brain/brain.ts`, `brain.test.ts`
- Modify: `apps/daemon/src/brain/opencode-brain.ts` (extract `attemptThink` from `consult`; tier model + variant; `implements Brain`)

**Interfaces — Produces** (`brain.ts`):
```ts
export class BrainUnavailable extends Error { constructor(msg: string, readonly modelUnavailable = false) { super(msg) } }
export class BrainTimeout extends Error {}
export type Tier = 'fast' | 'deep' | 'max';
export interface BrainCapabilities { toolFreeRuns: boolean; approvals: 'cards' | 'shell-only' | 'none'; yuriTools: boolean; chooseSessionId: boolean; reportsCost: boolean; persistsAlways: boolean }
export interface ThinkRequest { task: string; prompt: string; timeoutMs: number; cwd?: string; profile: Profile; workers: Worker[]; model: TierModel; trace: string[]; onStage?: (s: StageEvent) => void }
export type BrainStage = 'queued' | 'starting' | 'thinking' | 'using_tool' | 'waiting_approval' | 'waiting_answer' | 'writing' | 'retrying' | 'done' | 'failed' | 'cancelled';
export interface StageEvent { stage: BrainStage; detail?: string; logLine?: string }   // a brain reports these; the router adds taskId/kind/title/agent/model/tier/timing
// RunJobOptions also gains onStage?: (s: StageEvent) => void (summarise takes it too)
export type BrainStatus = ThinkerStatus & { agent: BrainId; version?: string };   // ThinkerStatus moves here
export interface Brain {
  readonly id: BrainId; readonly capabilities: BrainCapabilities; readonly status: BrainStatus;
  setOnStatusChange(fn: (s: BrainStatus) => void): void; warm(): Promise<void>; shutdown(): Promise<void>;
  attemptThink(req: ThinkRequest): Promise<{ text: string; sessions: string[] }>;
  summarise(text: string, maxChars: number, opts: { timeoutMs?: number; model: TierModel }): Promise<string>;
  runJob(task: string, cwd: string, opts: RunJobOptions & { model: TierModel }): Promise<string>;   // RunJobOptions moves here unchanged
  takeUsage(ids: string[]): Usage | null; reopenUsage(id: string): void;
  onSpend: ((r: SpendInput) => void) | null;
  onPermission: ((p: PermissionRequest) => void) | null; onPermissionResolved: ((id: string, reply: string) => void) | null;
  listPermissions(): PermissionRequest[]; replyPermission(id: string, reply: 'once' | 'always' | 'reject'): Promise<{ ok: boolean; error?: string }>;
  ownsPermission(id: string): boolean; ownsForm(id: string): boolean; ownsSession(id: string): boolean;
  onForm: ((f: YuriForm) => void) | null; onFormResolved: ((id: string) => void) | null;
  listForms(): YuriForm[]; replyForm(id: string, answers: Record<string, unknown>): Promise<boolean>;
  sessionInfo(sid: string): Promise<{ directory?: string; title?: string } | null>;
  sessionKind(sid: string): Promise<string | undefined>; sessionWorkers(sid: string): Promise<Worker[]>;
  digestSession(sid: string, dir: string): Promise<SessionDigest | null>;
  openInTerminalCommand(sid: string, dir: string): Promise<{ command: string; env: Record<string, string> } | null>;
  listModels(): Promise<Array<{ model: string; label: string; efforts: ReasoningEffort[] }> | null>;
}
export function spokenFailure(err: unknown): string;   // today's consult sentences, word for word
```
OpencodeBrain capabilities: `{toolFreeRuns:true, approvals:'cards', yuriTools:true, chooseSessionId:true, reportsCost:true, persistsAlways:true}`.

- [ ] **Step 1: Tests:** `opencode stages: step.started → thinking, a tool part → using_tool with "Reading <path>" / "Running: <cmd>", permission.asked → waiting_approval, form → waiting_answer, text delta → writing; log lines never include tool output`; `attemptThink throws BrainUnavailable when every model failed with a provider error`; `consult still returns the exact provider-unavailable sentence`; `spokenFailure(new BrainTimeout()) equals today's timeout sentence`; `TierModel 'openrouter/x' with effort 'high' and a listed variant 'high' → prompt model.variant 'high'`; `variant not listed → no variant + Activity info`; `listModels includes each model's variants as efforts`.
- [ ] **Step 2:** Run `pnpm --filter @yuri/daemon test -- opencode-brain brain` → FAIL.
- [ ] **Step 3:** Refactor; `consult` = `attemptThink` + today's catch/finally. Behaviour with no `ai.brain` unchanged.
- [ ] **Step 4:** Same command → PASS with existing opencode tests unedited.
- [ ] **Step 5:** Commit `refactor(brain): Brain interface; opencode implements it with no behaviour change`.

### Task F3: Tiers

**Files:**
- Create: `apps/daemon/src/brain/tiers.ts`, `tiers.test.ts`

**Interfaces — Produces:**
```ts
export type Depth = 'quick' | 'deep' | 'max';
export function thinkTier(task: string): 'fast' | 'deep';   // never 'max'
export function jobTier(task: string, cwd: string | undefined, projectDirs: string[]): 'deep' | 'max';
export function pickTier(i: { kind: 'think' | 'summary' | 'job' | 'routine' | 'bootstrap'; depth?: Depth; task: string; cwd?: string; projectDirs: string[]; smart: boolean }): Tier;
export function tierModel(choice: BrainChoice, tier: Tier, effortOverride?: ReasoningEffort): { tier: Tier; model: TierModel } | null; // missing tier → deep; no deep → null
export function describeTier(agent: BrainId, tier: Tier, m: TierModel): string;   // "claude/opus (max, effort high)"
```

- [ ] **Step 1: Tests:**
  - `thinkTier("what's 15% of 240") → fast`; `thinkTier("why is the build slow?") → deep`; `200-char plain request → deep`.
  - `pickTier: summary → fast; bootstrap/routine → deep; think depth quick/deep/max → fast/deep/max; no depth → thinkTier; smart false → deep`.
  - `think "refactor the whole auth module" without depth → deep`.
  - `jobTier("refactor the auth module across the app", projectDir) → max`; `cwd outside projectDirs → deep`; `"fix the typo in README", projectDir → deep`.
  - `job depth max → max; routine without depth → deep even with a heavy-coding task`.
  - `tierModel: max absent → deep; fast absent → deep; effort override replaces the tier's effort for that run`.
  - `describeTier → "claude/opus (max, effort high)"; effort default → "claude/sonnet (deep)"`.
- [ ] **Step 2–4:** `pnpm --filter @yuri/daemon test -- tiers` FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(brain): fast/deep/max tier choice with reasoning effort`.

### Task F4: BrainRouter, capabilities, caller wiring

**Files:**
- Create: `apps/daemon/src/brain/brain-router.ts`, `brain-router.test.ts`
- Modify: `agents/tool-agent.ts` (`think`/`dispatch_subagent` gain optional `depth` and `effort` params + one-line rules; call `brain`), `thread/period-roller.ts`, `job-manager.ts` (`dispatchViaSdk`, `reportSpend`), `orchestrator.ts`, `server.ts` (every `opencodeBrain.` call in the spec inventory except `webAccess`/`ensureServer`/`setBrainEndpoint`), `connectors/endpoint.ts` (`sessionKind`)

**Interfaces — Produces:**
```ts
export class BrainRouter {
  constructor(deps: { activity: ActivityLog; projectDirs(): string[] });
  register(b: Brain): void;                                     // I1 registers claude and agy
  configure(r: { choices: BrainChoice[]; smartTiers: boolean }): void;
  consult(task: string, context?: string, opts?: ConsultOptions & { depth?: Depth; effort?: ReasoningEffort }): Promise<string>; // never throws
  summarise(text: string, maxChars: number, opts?: { timeoutMs?: number }): Promise<string>;   // throws the last error
  runJob(task: string, cwd: string, opts: RunJobOptions & { depth?: Depth; effort?: ReasoningEffort; kind?: 'job' | 'routine' | 'bootstrap' }): Promise<string>;
  readonly statuses: BrainStatus[]; brainFor(id: string): Brain | null;
  /* + the remaining Brain surface, delegating by ownership */
}
export interface BrainProgress { taskId: string; kind: 'think' | 'job' | 'routine' | 'bootstrap' | 'summary'; title: string; stage: BrainStage; detail?: string; agent: BrainId; model: string; tier: Tier; startedAt: number; updatedAt: number; log: Array<{ at: number; text: string }> }
export class BrainTasks { constructor(o: { onChange(tasks: BrainProgress[]): void; now?: () => number }); begin(i: Omit<BrainProgress, 'stage' | 'startedAt' | 'updatedAt' | 'log'>): string; stage(taskId: string, e: StageEvent & { agent?: BrainId; model?: string; tier?: Tier }): void; end(taskId: string, stage: 'done' | 'failed' | 'cancelled'): void; list(): BrainProgress[] }   // log capped 50 lines, line ≤ 120 chars, onChange throttled 250 ms, finished kept 10 min
export function canRun(b: Brain, kind: 'think' | 'summary' | 'job' | 'routine-allow' | 'routine' | 'bootstrap'): boolean;
export const brain: BrainRouter;   // singleton; opencode registered at construction
```

- [ ] **Step 1: Tests** (fake brains with configurable capabilities):
  - `default config → only opencode called, consult result identical`.
  - `claude BrainUnavailable → opencode answers; trace "claude/sonnet (deep) failed → opencode/…"`; `every brain unavailable → today's sentence`.
  - `quick think fails → retried once on the same brain's deep model, then the next brain`.
  - `max run, modelUnavailable → same brain deep, then next brain`.
  - `canRun: toolFreeRuns false → skipped for summary with trace "agy skipped: no tool-free mode"`; `approvals 'none' → skipped for job and routine-allow, allowed for think`.
  - `runJob: no fallback after start; skips status failed; no capable brain → opencode if ready, else today's failure`.
  - `ids: replyPermission routes by ownsPermission; replyForm by ownsForm; sessionInfo by ownsSession`.
  - `onPermission/onForm/onSpend from any brain reach one handler`; `takeUsage sums per owning brain`.
  - `the over-budget gate runs before any brain is tried (a max think included)`.
  - `spend label and Activity detail carry describeTier`.
  - `BrainTasks: a think → queued → starting → (brain stages) → done, one taskId across a fallback with a "retrying" stage naming the next agent; log capped at 50, lines cut at 120 chars; onChange throttled to ≤ 4/s; finished tasks dropped after 10 min`.
  - `router.consult/summarise/runJob create a BrainTasks entry per call and forward every StageEvent from the brain`.
- [ ] **Step 2–4:** FAIL → implement, switch callers to `brain`; `applyModelSwitch` → `brain.configure(resolveBrainChoices(config))`; `thinker_status` → `{status: primary, statuses}` → PASS; `cd apps/daemon && ../../node_modules/.bin/tsc --noEmit && pnpm --filter @yuri/daemon test` all green.
- [ ] **Step 5:** Commit `feat(brain): BrainRouter with tiers, capabilities and cross-agent fallback`.

### Task F5: Shared CLI-brain run plumbing (registry, per-run files, Yuri tools on the endpoint)

**Files:**
- Create: `apps/daemon/src/brain/runs.ts`, `runs.test.ts`, `brain/run-files.ts`, `run-files.test.ts`, `connectors/brain-tools.ts`, `brain-tools.test.ts`
- Modify: `connectors/plugin-routes.ts` (export `pluginHandlers(deps)` shared by `/plugin/*` and MCP), `connectors/endpoint.ts` (+ consumer `Yuri (<agent>)` by run token), `connectors/endpoint.test.ts`

**Interfaces — Produces:**
```ts
export interface BrainRun { id: string; agent: BrainId; sessionId: string | null; kind: 'think' | 'job' | 'routine' | 'bootstrap' | 'summary'; cwd: string; title: string; jobId?: string; routineRunId?: string; workers: Worker[]; token: string; state: 'running' | 'done' | 'interrupted'; startedAt: number }
export class BrainRuns {
  constructor(file: string);                        // persisted 0600, last 500 (tokens never persisted)
  start(r: Omit<BrainRun, 'id' | 'token' | 'state' | 'startedAt'>): BrainRun;   // mints a short id (safe in URLs/env) and a random token
  byId(id: string): BrainRun | undefined;
  bindSession(token: string, sessionId: string): void; // for agents that report the id late
  byToken(token: string): BrainRun | undefined; bySession(id: string): BrainRun | undefined;
  end(token: string, state: 'done' | 'interrupted'): void; sweepInterrupted(): BrainRun[];
}
export function writeRunFiles(dir: string, i: { brief?: string; mcp?: { endpointUrl: string; token: string; consumer: string } }): { briefFile?: string; mcpConfig?: string; cleanup(): void };
export const BRAIN_TOOLS: McpTool[];   // yuri_recall, yuri_remember, yuri_person, yuri_notes_search, yuri_note_read, yuri_note_update, yuri_notify, yuri_ask_user, yuri_delegate
export function callBrainTool(name: string, args: Record<string, unknown>, run: BrainRun, h: PluginHandlers, signal?: AbortSignal): Promise<McpResult>;
// endpoint deps gain: brainRun(token): BrainRun | undefined; approveBrainTool(run, toolName, input, signal): Promise<ApprovalAnswer> (Claude's approval_prompt)
```

- [ ] **Step 1: Tests:**
  - `start mints a unique token; byToken undefined after end(); file 0600, tokens absent from it; sweepInterrupted marks running → interrupted`.
  - `bindSession before any approval → bySession finds it`.
  - `run files 0600; MCP config has Authorization Bearer <token> and X-Yuri-Consumer "Yuri (claude)"; cleanup removes all`.
  - `live run token → consumer "Yuri (<agent>)"; tools/list = hub tools + meta + approval_prompt + BRAIN_TOOLS`; `ended token → 401`; `X-Yuri-Consumer "Yuri (claude)" with the shared bearer → "Claude Code"`.
  - `yuri_remember tags "(via Claude Code)" / "(via Antigravity)"`; `yuri_delegate refused unless the run lists the worker`; `summary run → every tools/call refused`.
  - `connector write from a routine run with a live grant → auto-approved by the run's session`; `yuri_session / yuri_grant stripped`.
  - Existing `/plugin/*` and endpoint tests pass unedited.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(brain): per-run tokens and Yuri's tools for CLI brains on the loopback endpoint`.

### Task F6: Approvals and questions for CLI brains

**Files:**
- Create: `apps/daemon/src/brain/run-approvals.ts`, `run-approvals.test.ts`, `brain/run-questions.ts`, `run-questions.test.ts`
- Modify: `connectors/claude-approval.ts` (export its target builder for reuse)

**Interfaces — Produces:**
```ts
export interface ApprovalAnswer { allow: boolean; updatedInput?: unknown; message?: string }
export class RunApprovals {
  constructor(d: { prefix: 'cperm_' | 'aperm_'; runs: BrainRuns; grants: RoutineGrants; activity: ActivityLog;
                   interrupt(token: string): void; persistAlways?: (toolName: string, input: unknown) => void;
                   shellTools: string[]; subagentTools: string[] });   // e.g. ['Bash'] / ['run_command'], ['Task']
  onPermission: ((p: PermissionRequest) => void) | null; onResolved: ((id: string, reply: string) => void) | null;
  ask(run: BrainRun, toolName: string, input: unknown, signal: AbortSignal): Promise<ApprovalAnswer>;
  reply(id: string, reply: 'once' | 'always' | 'reject'): { ok: boolean; error?: string };
  list(): PermissionRequest[]; owns(id: string): boolean; expireRun(token: string): void;
}
export class RunQuestions {
  onForm: ((f: YuriForm) => void) | null; onResolved: ((id: string) => void) | null;
  ask(run: BrainRun, question: string, options: string[] | undefined, signal: AbortSignal): Promise<string>;   // 5 min cap
  reply(id: string, answers: Record<string, unknown>): boolean; list(): YuriForm[]; owns(id: string): boolean; expireRun(token: string): void;
}
```
`yuri_ask_user` (F5) calls `RunQuestions.ask`, not `ReachLimiter` (her own run, like opencode forms).

- [ ] **Step 1: Tests:**
  - `shell tool → card {id: <prefix>…, kind 'bash', target command, sessionId, directory cwd}`; `once → allow, input unchanged`; `reject → deny + interrupt(token) once`.
  - `always with persistAlways → allow + persistAlways called; without → answered as once, cards carry no always patterns`.
  - `granted routine run: edit → auto-allowed, recorded on the grant, Activity "auto-approved"; shell and sub-agent tools → card`.
  - `target > 2000 chars → deny, no card`; `abort → card "expired"`; `reply to unknown id → {ok:false}`; `expireRun clears its cards`.
  - `an ask before the run's session is bound waits until bindSession, then shows the card with the session`.
  - Questions: `ask → YuriForm yuri-form-cq_…, one field (choice with options, else text)`; `reply resolves with the answer`; `5 min → "No answer from the user."`; `abort → resolved`; `list for the join snapshot`.
- [ ] **Step 2–4:** FAIL → implement → PASS; daemon typecheck + full suite green.
- [ ] **Step 5:** Commit `feat(brain): approvals and questions for CLI brains on Yuri's cards`. **End of Phase A** — lanes branch from here.

---

## Phase B — Lanes (parallel)

- Claude Code: `docs/superpowers/plans/2026-10-25-pluggable-brain-lane-claude.md` (C1–C4)
- Antigravity (agy): `docs/superpowers/plans/2026-10-25-pluggable-brain-lane-agy.md` (A1–A4)

---

## Phase C — Integration (in order, after both lanes merge)

### Task I1: Register brains; jobs, routines and studies on the chosen brain

**Files:**
- Modify: `apps/daemon/src/server.ts` (construct `ClaudeBrain`, `AgyBrain` with `~/.yuri/claude-brain/`, `~/.yuri/agy-brain/`; `brain.register(...)`; `BrainRuns.sweepInterrupted()` on start; the `/agy/approve` handler delegates `brain_` job ids to the agy lane's `agyBrainApprove`), `job-manager.ts` (her own jobs via `brain.runJob`; `Job.agent` = the brain that ran it; CLI-brain job lines via the lane's event formatter), `routines/runner.ts`, project study `runBooked`
- Test: `job-manager.test.ts`, `routines/runner.test.ts`

- [ ] **Step 1: Tests:** `brain=claude → dispatch_subagent without a named worker runs ClaudeBrain.runJob, job.agent 'claude', spend agent 'claude'`; `brain=agy → job.agent 'agy', spend cost null with tokens`; `named worker "Claude Code" / "agy" still runs the plain worker job (existing argv tests pass)`; `a routine run binds its grant to the brain's session (agy: on capture)`; `a project study books spend on the brain that ran it`; `restart sweep expires cards of interrupted runs`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(brain): register Claude Code and agy; her jobs, routines and studies follow the chosen brain`.

### Task I2: Live progress — "Yuri is cooking"

**Files:**
- Modify: `apps/daemon/src/server.ts` (`BrainTasks.onChange` → broadcast `brain_tasks`; join snapshot; `cancel_brain_task` → abort the think/job), `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts` (`brain_tasks` case)
- Create: `apps/desktop-ui/src/renderer/stores/brainTasks.ts`, `apps/desktop-ui/src/renderer/lib/brain-progress.ts`, `brain-progress.test.ts`
- Modify: `apps/desktop-ui/src/renderer/lib/home/in-motion.ts` (+ test) and `components/home/InMotionCard.tsx` (her tasks first: stage chip, elapsed, tier/model label, latest log line, expandable live log, cancel), `components/shell/Doing.tsx` (live stage text for `think`), `styles/home.css`
- Modify: `CLAUDE.md` §4 (`brain_tasks`, `cancel_brain_task`)

- [ ] **Step 1: Tests:** `stageLabel: thinking → "Thinking", using_tool + detail → "Reading server.ts", waiting_approval → "Waiting for your OK", retrying → its detail`; `elapsed "12s" / "3m 05s"`; `in-motion rows: her running tasks first, newest first; finished ones fade after 10 min`; `Doing think pill text = the live stage text when a brain task is running, else today's label`; daemon: `brain_tasks broadcast on change and in the join snapshot`; `cancel_brain_task aborts that think/job and ends it cancelled`.
- [ ] **Step 2–4:** FAIL → implement → PASS; daemon + desktop-ui typecheck/test/build.
- [ ] **Step 5:** Commit `feat(desktop-ui): live progress for Yuri's thinks and jobs`.

### Task I3: Settings → Her brain

**Files:**
- Modify: `apps/desktop-ui/src/renderer/components/views/SettingsSections.tsx` (thinker section → brain section), `stores/settings.ts`, `stores/thinker.ts`, `hooks/useDaemonSocket.ts` (`thinker_status.statuses`), `components/shell/JobPanel.tsx` (Open in terminal for every brain that returns a command; opencode window only for opencode jobs)
- Create: `apps/desktop-ui/src/renderer/lib/brain-choice.ts`, `brain-choice.test.ts`
- Modify: `apps/daemon/src/server.ts` (`get_thinker_models` answers per agent with efforts)

- [ ] **Step 1: Tests:** `toSetting(form) → {primary, fallbacks, smartTiers}` with fast/deep/max models and an effort each; `agents with status failed listed but disabled with their detail`; `capability notes shown ("agy: no roll-ups", "no approvals → thinks only")`; `effort options = the model's efforts`; `max "none" allowed; clearing → null`.
- [ ] **Step 2–4:** FAIL → implement → PASS; `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui build`.
- [ ] **Step 5:** Commit `feat(desktop-ui): choose Yuri's brain, tiers, efforts and fallbacks`.

### Task I4: Docs, live tests, parity walk

**Files:**
- Modify: `CLAUDE.md` (§3 rows for `brain/brain*.ts`, `brain/runs.ts`, `brain/run-*.ts`, `brain/tiers.ts`, `brain/claude/*`, `brain/agy/*`, `connectors/brain-tools.ts`; §4 `thinker_status.statuses`, `update_settings.brain`, `/agy/approve` `brain_` ids; a "The brain (pluggable)" section with the invariants; fix the agy-headless-MCP note per the F0 spike)
- Create: `docs/TESTING-pluggable-brain.md` (manual parity walk per brain: think, quick vs deep vs max, fallback to opencode, roll-up skip on agy, job with approval + reject, routine in allow mode, project study, question card, open in terminal, spend pill, live progress card + Doing pill for a think and a job)
- Modify: `docs/thinkers/adapter-playbook.md` (final pass into the checklist for Codex and later agents)

- [ ] **Step 1:** Run both live tests: `YURI_CLAUDE_IT=1 pnpm --filter @yuri/daemon test -- claude-brain.integration` and `YURI_AGY_IT=1 pnpm --filter @yuri/daemon test -- agy-brain.integration` → PASS (note cost/tokens).
- [ ] **Step 2:** `pnpm typecheck && pnpm test && pnpm build` → green.
- [ ] **Step 3:** Docs; commit `docs(brain): pluggable brain in CLAUDE.md, parity walk, playbook`.
