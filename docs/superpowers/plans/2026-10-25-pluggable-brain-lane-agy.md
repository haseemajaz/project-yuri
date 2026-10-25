# Pluggable Brain — Lane: Antigravity CLI / agy (A1–A4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `AgyBrain implements Brain` on top of Phase A, so Antigravity CLI (latest agy, ≥ 1.4.7) can be Yuri's free Google brain — for every kind of work its capabilities make safe, and skipped (with a reason) for the rest.

**Architecture:** One `agy -p --output-format stream-json` process per run; the conversation id is captured from the stream and bound late; profiles map to `--mode`; the brief is prepended to the prompt; shell approvals go through Yuri's existing `yuri-approvals` agy hook and `/agy/approve` into `RunApprovals` (F6); tiers map to `--model` + `--effort`.

**Tech Stack:** TypeScript, Node child_process, vitest.

**Spec:** `docs/superpowers/specs/2026-10-25-pluggable-brain-design.md` (sections "AgyBrain", "Capabilities", "Model tiers")
**Master plan:** `docs/superpowers/plans/2026-10-25-pluggable-brain.md` — its Global Constraints and Review Focus apply here.
**Spikes:** `docs/superpowers/specs/2026-10-25-brain-spikes.md` (F0 step 2, (i)–(o)) — use its rulings; **Learnings:** `docs/thinkers/adapter-playbook.md` (read its "Google side" section first).

**Branch:** `feat/pluggable-brain-agy` in its own worktree, from the end of Phase A.
**Lane rule:** edit only `apps/daemon/src/brain/agy/**`, `apps/daemon/src/agy/**` (Yuri's existing agy hook module) and the playbook's agy entries. Do not register the brain or touch `server.ts`/`endpoint.ts` (I1 wires them).

## Lane constants

- Capabilities: `{toolFreeRuns: <F0 (k), default false>, approvals: 'shell-only' (or 'none' when the yuri-approvals hook isn't installed), yuriTools: <F0 (j), default false>, chooseSessionId: false, reportsCost: false, persistsAlways: false}`.
- Approvals prefix `aperm_`; shell tools `['run_command']`; sub-agent tools: whatever F0 shows agy calls them (deny if unknown).
- Minimum version `1.4.7`; older → status `failed` "Update Antigravity CLI (agy update)".
- Tier defaults: fast `gemini-3.8-flash-low`/low, deep `gemini-3.8-flash-high`, max `claude-opus-4-6-thinking`/high.
- Never read `~/.gemini/antigravity*` credential files, never `agy mcp add`, never write agy's `settings.json`.
- Success is `result.status === 'SUCCESS'`, never the exit code alone; a soft-denied tool (stderr notice) is recorded in the run trace.

---

### Task A1: Stream parser and run primitive

**Files:**
- Create: `apps/daemon/src/brain/agy/stream.ts`, `stream.test.ts`, `brain/agy/run.ts`, `run.test.ts`

**Interfaces — Produces:**
```ts
export type AgyEvent =
  | { type: 'init'; conversationId: string | null; model: string; tools: string[] }
  | { type: 'step'; conversationId: string; kind: 'user_input' | 'agent_response' | 'tool' | 'checkpoint'; state: 'ACTIVE' | 'DONE'; textDelta?: string; tool?: { name: string; parameters: unknown; output?: string; error?: string } }
  | { type: 'result'; conversationId: string; status: 'SUCCESS' | 'ERROR' | 'CANCELED' | 'INTERRUPTED' | 'INVALID' | 'WAITING' | 'RUNNING'; response: string | null; error: string | null; usage: Usage | null };
export function parseAgyLine(line: string): AgyEvent | null;
export function classifyAgyFailure(r: Extract<AgyEvent, { type: 'result' }> | null, exitCode: number | null, stderr: string): 'unavailable' | 'model_unavailable' | 'error';
export function softDenials(stderr: string): string[];   // the tools agy soft-denied in this run
export interface AgyRunOptions { argv: string[]; cwd: string; env: Record<string, string>; hardMs: number; idleMs?: number; signal?: AbortSignal; onEvent?(e: AgyEvent): void; onConversation?(id: string): void; spawn?: typeof import('node:child_process').spawn }
export interface AgyRunResult { kind: 'done' | 'timeout' | 'stalled' | 'aborted' | 'spawn_error'; result: Extract<AgyEvent, { type: 'result' }> | null; exitCode: number | null; stderr: string; softDenied: string[] }
export function runAgy(o: AgyRunOptions): { done: Promise<AgyRunResult>; interrupt(): void };
```

- [ ] **Step 1: Tests** (fake spawn replaying the F0 agy fixtures):
  - `parses init/step_update/result; usage tokens incl. thinking; cost absent → Usage.costUsd null` (same semantics as `fromAgyResult`).
  - `onConversation fires once, on the first event that carries conversation_id`.
  - `exit 0 with status ERROR → not ok`; `exit 3 + AGY_ERROR quota line → unavailable`; `"not signed in" → unavailable`; `unknown model → model_unavailable`.
  - `softDenials picks the tools named in agy's stderr soft-deny notices`.
  - `hardMs → SIGINT to -pid (status INTERRUPTED when agy reports it), SIGTERM after 5000 ms, kind timeout`; `abort → aborted`; `ENOENT → spawn_error, no throw`.
- [ ] **Step 2:** `pnpm --filter @yuri/daemon test -- brain/agy/stream brain/agy/run` → FAIL.
- [ ] **Step 3:** Implement (`detached: true`, `LineSplitter`).
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** Playbook entries; commit `feat(brain/agy): stream parser and run primitive`.

### Task A2: Modes and argv

**Files:**
- Create: `brain/agy/argv.ts`, `argv.test.ts`

**Interfaces — Produces:**
```ts
export function agyMode(profile: Profile): 'plan' | 'accept-edits' | null;   // summary → null (unsupported unless F0 (k))
export function agyArgv(i: { prompt: string; brief?: string; conversationId?: string; model: TierModel; profile: Profile; hardMs: number }): string[];
export function agyEnv(i: { runId: string; url: string; token: string }): Record<string, string>;   // YURI_AGY_JOB=brain_<runId>, YURI_AGY_URL, YURI_AGY_TOKEN
```

- [ ] **Step 1: Tests:**
  - `readonly → --mode plan`; `default → --mode accept-edits`; `routine-allow → --mode accept-edits`; `summary → null`.
  - `agyArgv → -p <brief + "\n\n## Your task\n" + prompt> --output-format stream-json --model gemini-3.8-flash-high --mode plan --print-timeout <hardMs/1000>s`; `resume → --conversation <id>`; `effort low → --effort low; default → no --effort`.
  - `never --dangerously-skip-permissions; never a token in argv or prompt`.
  - `agyEnv job id is "brain_<runId>" so the /agy/approve handler can tell brain runs from agy worker jobs`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(brain/agy): modes and argv`.

### Task A3: Approvals through the existing agy hook

**Files:**
- Create: `brain/agy/approve.ts`, `approve.test.ts`
- Modify: `apps/daemon/src/agy/approval-hook.ts` only if F0 (o) shows 1.4.7 needs a format change (the user's other hooks stay untouched; existing tests must pass)

**Interfaces — Produces:**
```ts
export function isBrainJob(jobId: string): boolean;                       // "brain_" prefix
export function agyBrainApprove(d: { runs: BrainRuns; approvals: RunApprovals }): (jobId: string, hookInput: unknown) => Promise<{ decision: 'auto_approve' | 'deny'; reason?: string }>;
export function agyApprovalsInstalled(hooksFile: string): boolean;        // reads ~/.gemini/config/hooks.json for "yuri-approvals"
```
The `<runId>` in `brain_<runId>` is `BrainRun.id` (F5), looked up with `BrainRuns.byId`; the token never leaves the daemon.

- [ ] **Step 1: Tests:**
  - `brain_<id> of a live run, run_command "git status" → RunApprovals.ask(run, 'run_command', {command}) → once → {decision:'auto_approve'}`.
  - `reject → {decision:'deny', reason:"The user declined."} and the run is interrupted`.
  - `unknown or ended run → deny "This Yuri run has ended."`; `malformed hook input → deny`.
  - `routine-allow run: run_command still asks (shell never auto-approved)`.
  - `agyApprovalsInstalled: entry present → true; missing file / no entry → false`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Playbook (hook timeout 150 s vs the 2-minute card); commit `feat(brain/agy): shell approvals on Yuri's cards via the existing agy hook`.

### Task A4: AgyBrain

**Files:**
- Create: `brain/agy/agy-brain.ts`, `agy-brain.test.ts`, `brain/agy/agy-brain.integration.test.ts` (`YURI_AGY_IT=1`)

**Interfaces — Consumes:** A1–A3; Phase A `BrainRuns`, `RunApprovals`, `Brain`. **Produces:** `export class AgyBrain implements Brain` (`id = 'agy'`), constructor `({ runs, approvals, endpoint: () => { url: string; token: string } | null, hooksFile: string, briefFor(run: BrainRun): Promise<string>, run?: typeof runAgy, exec?: (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }> })`, plus `formatEvent(e: AgyEvent): string | null` for job logs.

- [ ] **Step 1: Tests** (fake `runAgy`):
  - `attemptThink → run kind think, argv per A2 (plan mode), returns result.response; conversation bound to the run when captured; run ended after`.
  - `SUCCESS with soft-denied tools → answer returned and the trace lists the denied tools`; `ERROR → Error(error)`; `unavailable → BrainUnavailable`; `model_unavailable → BrainUnavailable(modelUnavailable=true)`; `timeout → BrainTimeout`.
  - `summarise → throws BrainUnavailable("agy has no tool-free mode") when toolFreeRuns is false (the router skips it anyway)`.
  - `runJob: onSession fires on capture (late), not before spawn; resumeSessionId → --conversation; abort → AbortError; reject (approvals) → JobDeclined; ERROR → Error`; `onProgress gets formatEvent lines`.
  - `usage tokens booked, costUsd null; takeUsage once; reopenUsage clears tombstone`.
  - `status: agy --version ≥ 1.4.7 → ready; 1.4.6 → failed "Update Antigravity CLI"; ENOENT → failed "Antigravity CLI isn't installed"`.
  - `onStage: step_update agent_response → thinking/writing, tool steps → using_tool "Running: <cmd>" / "Editing <path>", a pending hook approval → waiting_approval; no tool output in any log line`.
  - `capabilities.approvals 'shell-only' with the hook installed, 'none' without`.
  - `listModels from "agy models" (cached 1 h), efforts low…max`; `openInTerminalCommand → "agy --conversation '<id>'"; invalid id → null`.
  - `digestSession → final response + files from tool steps (write/edit tool names per F0)`.
  - `no file under ~/.gemini is read except config/hooks.json; nothing is written there`.
- [ ] **Step 2–4:** FAIL → implement → PASS; `cd apps/daemon && ../../node_modules/.bin/tsc --noEmit && pnpm --filter @yuri/daemon test` green.
- [ ] **Step 5:** Live test (`gemini-3.8-flash-low`: one quick think; one `run_command` approval answered `once` through a fake card; record tokens). Playbook final agy section. Commit `feat(brain/agy): AgyBrain`. **Lane done** — ready to merge into `feat/pluggable-brain`.
