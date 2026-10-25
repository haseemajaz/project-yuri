# Pluggable Brain — Lane: Claude Code (C1–C4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `ClaudeBrain implements Brain` on top of Phase A, so Claude Code can run every kind of Yuri's work with opencode's behaviour.

**Architecture:** One `claude -p --output-format stream-json` process per run, Yuri-chosen `--session-id`, profiles mapped to flags, the brief via a system-prompt file, Yuri's tools + `approval_prompt` through the per-run MCP config (Phase A F5), approvals and questions through `RunApprovals`/`RunQuestions` (F6), `always` kept in a Yuri-owned settings file.

**Tech Stack:** TypeScript, Node child_process, vitest.

**Spec:** `docs/superpowers/specs/2026-10-25-pluggable-brain-design.md` (sections "ClaudeBrain", "Capabilities", "Model tiers")
**Master plan:** `docs/superpowers/plans/2026-10-25-pluggable-brain.md` — its Global Constraints and Review Focus apply here.
**Spikes:** `docs/superpowers/specs/2026-10-25-brain-spikes.md` (F0) — use its rulings; **Learnings:** `docs/thinkers/adapter-playbook.md`.

**Branch:** `feat/pluggable-brain-claude` in its own worktree, from the end of Phase A.
**Lane rule:** edit only `apps/daemon/src/brain/claude/**` and the playbook's Claude entries. Do not register the brain (I1 does).

## Lane constants

- Capabilities: `{toolFreeRuns: true, approvals: 'cards', yuriTools: true, chooseSessionId: true, reportsCost: true, persistsAlways: <F0 (a)>}`.
- Approvals prefix `cperm_`; shell tools `['Bash']`; sub-agent tools `['Task']`.
- `always` file: `~/.yuri/claude-brain/settings.json` (`permissions.allow`), passed with `--settings` on every run.
- Env: `ECC_GATEGUARD=off`, `YURI_JOB_ID` for jobs; `AGENT_WATCH_SKIP` inherited. Never `--bare`.

---

### Task C1: Stream parser and run primitive

**Files:**
- Create: `apps/daemon/src/brain/claude/stream.ts`, `stream.test.ts`, `brain/claude/run.ts`, `run.test.ts`

**Interfaces — Produces:**
```ts
export type ClaudeEvent =
  | { type: 'init'; sessionId: string; model: string; tools: string[] }
  | { type: 'assistant'; text: string; toolUses: Array<{ id: string; name: string; input: unknown }> }
  | { type: 'tool_result'; id: string; isError: boolean }
  | { type: 'result'; ok: boolean; subtype: string; text: string | null; errors: string[]; usage: Usage | null; sessionId: string };
export function parseClaudeLine(line: string): ClaudeEvent | null;
export function classifyFailure(r: Extract<ClaudeEvent, { type: 'result' }>, stderr: string): 'unavailable' | 'model_unavailable' | 'error';
export interface ClaudeRunOptions { argv: string[]; cwd: string; env: Record<string, string>; hardMs: number; idleMs?: number; signal?: AbortSignal; onEvent?(e: ClaudeEvent): void; spawn?: typeof import('node:child_process').spawn }
export interface ClaudeRunResult { kind: 'done' | 'timeout' | 'stalled' | 'aborted' | 'spawn_error'; result: Extract<ClaudeEvent, { type: 'result' }> | null; exitCode: number | null; stderr: string }
export function runClaude(o: ClaudeRunOptions): { done: Promise<ClaudeRunResult>; interrupt(): void };
```

- [ ] **Step 1: Tests** (fake spawn replaying the F0 fixtures):
  - `parses init/assistant/result from stream-think.jsonl`; `usage equals fromClaudeResult`.
  - `classifyFailure: usage limit / not logged in → unavailable; "model not available" → model_unavailable; else error`.
  - `hardMs → SIGINT to -pid, SIGTERM 5000 ms later if alive, kind timeout`; `idle cap counts only after the first assistant event`.
  - `abort → kind aborted`; `ENOENT → kind spawn_error, no throw`; `non-JSON stdout ignored`.
- [ ] **Step 2:** `pnpm --filter @yuri/daemon test -- brain/claude/stream brain/claude/run` → FAIL.
- [ ] **Step 3:** Implement (`detached: true`, `LineSplitter` from `job-progress.ts`).
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** Playbook entries; commit `feat(brain/claude): stream parser and run primitive`.

### Task C2: Profiles and argv

**Files:**
- Create: `brain/claude/argv.ts`, `argv.test.ts`

**Interfaces — Produces:**
```ts
export function claudeProfileArgs(profile: Profile, mcpConfig: string | null): string[];
export function claudeArgv(i: { prompt: string; sessionId: string; resume?: boolean; model: TierModel; profile: Profile; mcpConfig: string | null; briefFile?: string; settingsFile: string }): string[];
```

- [ ] **Step 1: Tests:**
  - `readonly → --permission-mode default, --disallowedTools Edit Write MultiEdit NotebookEdit Task AskUserQuestion, --allowedTools mcp__yuri, --permission-prompt-tool mcp__yuri__approval_prompt, --mcp-config <path>`.
  - `summary → --tools "" --strict-mcp-config --max-turns 1; no --mcp-config, no prompt tool, no brief`.
  - `routine-allow → no Edit/Write deny; Task and AskUserQuestion denied`; `default → AskUserQuestion denied (Task too if F0 (b) is no)`.
  - `claudeArgv: -p <prompt> --output-format stream-json --verbose --model sonnet --session-id <uuid> --settings <file> --append-system-prompt-file <brief>`; `resume → --resume <id> instead of --session-id, full argv otherwise identical`; `effort high → --effort high; default → no --effort`.
  - `never contains --bare; prompt never contains a token`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(brain/claude): profiles and argv`.

### Task C3: Always-file

**Files:**
- Create: `brain/claude/always.ts`, `always.test.ts`

**Interfaces — Produces:**
```ts
export function claudeAllowRule(toolName: string, input: unknown): string | null;   // Bash(cmd) · Edit(path) · Write(path) · mcp__server__tool
export function persistClaudeAlways(file: string): (toolName: string, input: unknown) => void;   // for RunApprovals.persistAlways
```

- [ ] **Step 1: Tests:** `Bash {command:"git status"} → "Bash(git status)"`; `Edit {file_path:"/a/b.ts"} → "Edit(/a/b.ts)"`; `mcp__yuri__x → "mcp__yuri__x"`; `unknown shape → null (answered as once)`; `persist appends deduped to permissions.allow, creates the file 0600, keeps other keys`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** Commit `feat(brain/claude): keep "Always" answers in Yuri's own Claude settings file`. (If F0 (a) is "no", skip this task and record it in the playbook.)

### Task C4: ClaudeBrain

**Files:**
- Create: `brain/claude/claude-brain.ts`, `claude-brain.test.ts`, `brain/claude/claude-brain.integration.test.ts` (`YURI_CLAUDE_IT=1`)

**Interfaces — Consumes:** C1–C3; Phase A `BrainRuns`, `writeRunFiles`, `RunApprovals`, `RunQuestions`, `Brain`. **Produces:** `export class ClaudeBrain implements Brain` (`id = 'claude'`), constructor `({ runs, approvals, questions, endpoint: () => { url: string } | null, dirs: { runFiles: string; settingsFile: string }, briefFor(run: BrainRun): Promise<string>, run?: typeof runClaude, exec?: (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }> })`, and `formatEvent(e: ClaudeEvent): string | null` for job logs.

- [ ] **Step 1: Tests** (fake `runClaude`):
  - `attemptThink → run started with kind think, argv per C2 with the requested TierModel, returns result text; run files cleaned and token ended`.
  - `result unavailable → BrainUnavailable; model_unavailable → BrainUnavailable(modelUnavailable=true); timeout → BrainTimeout; reject via approvals → "You declined, so I stopped."`.
  - `summarise → summary profile, no MCP, no brief, throws on empty`.
  - `runJob: onSession(uuid) before spawn; resumeSessionId → --resume; routine → kind routine + routineRunId; abort → AbortError; reject → JobDeclined; failed result → Error(errors)`; `onProgress gets formatEvent lines`.
  - `usage from result → takeUsage once; reopenUsage clears tombstone; killed before result → null`.
  - `status: claude --version ok → ready with version (cached 10 min); ENOENT → failed "Claude Code isn't installed"`.
  - `openInTerminalCommand → "claude --resume '<id>'"; invalid id → null`.
  - `digestSession → final reply + Edit/Write paths from readTranscript('claude', …)`.
  - `listModels → sonnet, opus, haiku, fable, opusplan (+ configured), efforts low…max`.
  - `onStage: assistant text → thinking (writing once no tool_use follows), tool_use Read/Edit/Bash → using_tool "Reading <path>" / "Editing <path>" / "Running: <cmd>", approval_prompt pending → waiting_approval, yuri_ask_user → waiting_answer; no tool output in any log line`.
  - `capabilities match the lane constants`.
- [ ] **Step 2–4:** FAIL → implement → PASS; `cd apps/daemon && ../../node_modules/.bin/tsc --noEmit && pnpm --filter @yuri/daemon test` green.
- [ ] **Step 5:** Write the live test (haiku: one quick think; one summary whose `init` lists no tools; one Bash approval answered `once` through a fake card). Playbook final Claude section. Commit `feat(brain/claude): ClaudeBrain`. **Lane done** — ready to merge into `feat/pluggable-brain`.
