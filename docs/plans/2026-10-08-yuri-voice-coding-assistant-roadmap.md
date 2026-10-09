# Roadmap & Implementation Plan: Voice-First AI Companion & Heavy Coding Assistant (Yuri)

> **For Gemini CLI / Sub-agents:** Execute this plan step-by-step. Follow the monorepo golden rules:
> 1. Run and verify `typecheck` -> `test` -> `build` for affected packages after each phase.
> 2. Rebuild workspace packages (`packages/*`) with `pnpm --filter <pkg> build` whenever editing them so the daemon sees updated exports in `dist/`.
> 3. Preserve existing Gemini free-tier quota mitigations (multi-key pool, circuit breakers, fallback models).

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│  Desktop UI (Electron 35 / React 19 / AudioWorklet)         │
│  • AudioWorklet (16kHz PCM stream, zero-buffer latency)      │
│  • PlaybackQueue (24kHz gapless playback, instant barge-in) │
│  • Screen capture stream (adaptive FPS diffing)             │
│  • Orb visualizer, Activity Log, Job Dock, Approval Toasts  │
└──────────────────────────────▲──────────────────────────────┘
                               │ WebSocket (ws://localhost:9600)
┌──────────────────────────────▼──────────────────────────────┐
│  Yuri Daemon (Node 22+ / Fastify / ws)                      │
│  • Tier 1: Real-time Gemini Live Session (Speech In / Out)   │
│  • Tier 2: Reasoning Brains & Sub-agents:                   │
│      ├── opencode SDK server (embedded, session-isolated)   │
│      ├── gemini-cli runner (headless streaming sub-agent)   │
│      └── claude-code runner (--print stream-json)           │
│  • Speaker Identification (WavLM WASM + Exemplar Centroids) │
│  • Hybrid Memory Engine (SQLite WAL, FTS5, Vectors, RRF)    │
│  • Background Task Scheduler (Intervals, Timers, Watchers)  │
│  • macOS System Tools & MCP Transports (stdio, SSE, HTTP)   │
└─────────────────────────────────────────────────────────────┘
```

---

## Phase 1: Ultra-Low Latency Conversational Voice & Gemini Voice Mode Fluidity

**Objective:** Upgrade Yuri's voice pipeline from discrete utterance-chunked playback to full-duplex conversational audio streaming with sub-150ms response latency, natural interruption (barge-in), and personality tuning matching Gemini Voice Mode.

### Task 1.1: AudioWorklet Audio Streamer (Replacing ScriptProcessorNode)
- **Problem:** `AudioStreamer` in `apps/desktop-ui/src/renderer/lib/audio.ts` uses deprecated `ScriptProcessorNode` with buffer size 4096 (~256ms latency) running on the main UI thread.
- **Files to touch:**
  - Create: `apps/desktop-ui/src/renderer/lib/audio-worklet-processor.ts`
  - Modify: `apps/desktop-ui/src/renderer/lib/audio.ts`
  - Modify: `apps/desktop-ui/vite.config.ts` (ensure audio worklet asset bundling)
- **Implementation:**
  1. Write an `AudioWorkletProcessor` that captures 16kHz mono audio, converts `Float32` directly to `Int16` in chunks of 512 or 1024 samples (~32-64ms), and posts PCM buffers via `MessagePort`.
  2. In `AudioStreamer`, register the worklet node via `audioContext.audioWorklet.addModule()`.
  3. Stream PCM chunks immediately to `useDaemonSocket` when active.
- **Verification:**
  ```bash
  pnpm --filter @yuri/desktop-ui typecheck
  pnpm --filter @yuri/desktop-ui build
  ```

### Task 1.2: Instant Client-Side Barge-In & Interruption
- **Problem:** When Yuri is talking, if the user starts speaking, echo or delayed detection can cause Yuri to talk over the user or cut off prematurely.
- **Files to touch:**
  - Modify: `apps/desktop-ui/src/renderer/lib/audio.ts` (`PlaybackQueue`)
  - Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts`
  - Modify: `apps/daemon/src/server.ts`
- **Implementation:**
  1. In `PlaybackQueue`, ensure `stopAll()` completely clears audio scheduled on the Web Audio timeline, flushes the source array, and dispatches an immediate `{ type: 'user_interrupted' }` message to the daemon.
  2. In `server.ts`, upon receiving `user_interrupted` while Yuri is generating speech, send Gemini Live client interruption:
     ```ts
     this.activeSession?.send({ clientContent: { turns: [], turnComplete: true } });
     ```
  3. Update `selfEchoUntilMs`: enforce a dynamic acoustic echo suppression window (400ms) after playback stops to prevent Yuri from hearing her own output from speakers.
- **Verification:**
  ```bash
  pnpm --filter @yuri/daemon test
  pnpm --filter @yuri/daemon typecheck
  ```

### Task 1.3: Continuous Voice Session & Zero-Delay Gate
- **Problem:** When in `classifier` mode, every utterance triggers an extra Gemini Flash `generateContent` call to judge "addressed to Yuri?", causing 800ms-1500ms delay.
- **Files to touch:**
  - Modify: `packages/shared-types/src/config.ts`
  - Modify: `apps/daemon/src/server.ts`
- **Implementation:**
  1. Add `'continuous'` mode to `EngagementConfig.gateMode`:
     ```ts
     export interface EngagementConfig {
       gateMode: 'classifier' | 'wakeword' | 'continuous';
       // ...
     }
     ```
  2. When `gateMode === 'continuous'` or when `engagedUntilMs > Date.now()` (within active conversational window):
     - Bypass the gate LLM call entirely.
     - Pipe microphone PCM buffers directly into the Gemini Live session.
     - Leverage Gemini Live's built-in conversational turn detection for zero-latency back-and-forth.
- **Verification:**
  ```bash
  pnpm --filter @yuri/shared-types build
  pnpm --filter @yuri/daemon typecheck
  ```

### Task 1.4: Personality & Conversational Pacing Prompt
- **Files to touch:**
  - Modify: `packages/shared-types/src/config.ts` (`DEFAULT_SYSTEM_PROMPT`)
  - Modify: `apps/daemon/src/system-instruction.ts`
- **Implementation:**
  1. Add strict speech cadence rules to `DEFAULT_SYSTEM_PROMPT`:
     - Spoken sentence length: 1 to 3 sentences maximum unless explicitly asked for a long explanation.
     - Conversational rhythm: Use natural verbal signposts ("Got it", "On it", "Let's see").
     - Formatting prohibition: Zero markdown, bullet points, asterisks, URLs, or raw code blocks in spoken audio turns.
     - For code generation or file inspection: Explain the high-level logic in 1 spoken sentence, then perform the file edits or display the card in the UI dock.
- **Verification:**
  ```bash
  pnpm --filter @yuri/shared-types build
  pnpm --filter @yuri/daemon test
  ```

---

## Phase 2: Heavy Coding Subagents (Gemini CLI, OpenCode, Claude Code)

**Objective:** Equip Yuri to act as a voice-driven technical lead that delegates heavy, multi-file coding and refactoring tasks to autonomous background CLI agents.

### Task 2.1: Register Gemini CLI in Known Agents
- **Files to touch:**
  - Modify: `packages/shared-types/src/config.ts`
- **Implementation:**
  1. Add `gemini` (Gemini CLI) to `KNOWN_AGENTS`:
     ```ts
     export const KNOWN_AGENTS = [
       {
         id: 'opencode',
         label: 'opencode',
         description: 'Your opencode CLI, through the same server as her thinking. Uses your opencode providers and models.',
         takesModel: false,
       },
       {
         id: 'gemini',
         label: 'Gemini CLI',
         description: 'Google Gemini CLI agent for code generation, workspace indexing, and refactoring.',
         takesModel: true,
         defaultModel: 'gemini-2.5-pro',
       },
       {
         id: 'claude',
         label: 'Claude Code',
         description: 'Your Claude Code CLI (`claude --print`), with your Claude login. Uses your Claude usage.',
         takesModel: true,
         defaultModel: 'sonnet',
       },
     ] as const;
     ```
  2. Rebuild `@yuri/shared-types`.
- **Verification:**
  ```bash
  pnpm --filter @yuri/shared-types build
  ```

### Task 2.2: Implement Gemini CLI Execution Runner in JobManager
- **Files to touch:**
  - Modify: `apps/daemon/src/job-manager.ts`
  - Modify: `apps/daemon/src/job-progress.ts`
- **Implementation:**
  1. In `job-manager.ts`, add dispatch branch for `agent === 'gemini'`:
     - Check if `gemini` executable exists using `findExecutable('gemini')`.
     - Spawn `gemini` in headless execution mode with streaming JSON/text output:
       ```ts
       const cmd = 'gemini';
       const args = ['--prompt', task, '--output-format', 'stream-json'];
       if (opts.model) args.push('--model', opts.model);
       if (opts.resume) args.push('--session', opts.resume.sessionId);
       ```
     - Attach `LineSplitter` to stdout to stream formatted logs directly into the UI Job Dock via `onOutput(id, text, 'append')`.
     - Record process errors and completion status in `~/.yuri/jobs/job_<id>.log`.
  2. In `job-progress.ts`, add event parser `formatGeminiEvent()` to format file edits, terminal commands, and tool calls into clean readable progress lines.
- **Verification:**
  ```bash
  pnpm --filter @yuri/daemon test
  pnpm --filter @yuri/daemon typecheck
  pnpm --filter @yuri/daemon build
  ```

### Task 2.3: Voice Co-Pilot Hand-off & Spoken Check-ins
- **Files to touch:**
  - Modify: `apps/daemon/src/agents/tool-agent.ts`
  - Modify: `apps/daemon/src/server.ts`
- **Implementation:**
  1. Ensure `dispatch_subagent` allows Yuri to target `gemini`, `opencode`, or `claude` with target project directory `cwd`.
  2. Add `check_agent_progress` tool returning the last 5 action lines of a running job, enabling Yuri to answer "How's the coding going?" while the job is running.
  3. When a coding job completes, Yuri summarizes the outcome in natural spoken voice:
     - Mention which files were changed and whether unit tests passed.
     - Offer to run or review the changes.
- **Verification:**
  ```bash
  pnpm --filter @yuri/daemon test
  ```

### Task 2.4: Code Inspection, Diffing, and Test Tools
- **Files to touch:**
  - Create: `apps/daemon/src/tools/git-tools.ts`
  - Modify: `apps/daemon/src/agents/tool-agent.ts`
- **Implementation:**
  1. Implement `gitDiff(repoPath: string, staged?: boolean)` tool.
  2. Implement `runProjectTests(projectPath: string, testCmd?: string)` tool that executes `pnpm test`, `npm test`, or `pytest`, returning concise exit codes and failure summaries.
  3. Register these tools under `category: 'developer'` in `tool-agent.ts`.
- **Verification:**
  ```bash
  pnpm --filter @yuri/daemon build
  ```

---

## Phase 3: Deep Memory & Project-Aware Knowledge Architecture

**Objective:** Implement a hybrid semantic + keyword memory search, persistent per-project memory profiles, and proactive turn injection so Yuri knows context without needing manual prompts.

### Task 3.1: Hybrid Search (RRF: FTS5 + Vector Cosine + Temporal Decay)
- **Files to touch:**
  - Modify: `packages/memory-engine/src/conversation-store.ts`
  - Modify: `packages/memory-engine/src/embeddings.ts`
  - Modify: `apps/daemon/src/brain/recall.ts`
- **Implementation:**
  1. Implement Reciprocal Rank Fusion (RRF) algorithm:
     ```ts
     score = (w_fts / (60 + rank_fts)) + (w_vec / (60 + rank_vec)) * recencyMultiplier
     ```
     where `recencyMultiplier = Math.exp(-ageInDays / 30)`.
  2. Query `messages_fts` using SQLite FTS5 for exact keywords, variable names, and error strings.
  3. Query `embeddings` table with cosine similarity for semantic intent.
  4. Merge and re-rank the top K results.
- **Verification:**
  ```bash
  pnpm --filter @yuri/memory-engine test
  pnpm --filter @yuri/memory-engine build
  ```

### Task 3.2: Project-Level Context Files (`~/.yuri/projects/<slug>.md`)
- **Files to touch:**
  - Create: `packages/memory-engine/src/project-store.ts`
  - Modify: `packages/memory-engine/src/db.ts`
  - Modify: `apps/daemon/src/system-instruction.ts`
- **Implementation:**
  1. In `project-store.ts`, manage project summary markdown files stored at `~/.yuri/projects/<slug>.md`.
  2. Maintain metadata: project root path, tech stack, package manager, active branch, key architectural rules, and open tasks.
  3. Automatically load the active project's markdown file into the system prompt when the user is working in that directory.
- **Verification:**
  ```bash
  pnpm --filter @yuri/memory-engine test
  pnpm --filter @yuri/daemon typecheck
  ```

### Task 3.3: Proactive Context Injection
- **Files to touch:**
  - Modify: `apps/daemon/src/server.ts`
  - Modify: `apps/daemon/src/system-instruction.ts`
- **Implementation:**
  1. In `server.ts`, extract keywords from the user's turn (e.g. project name, tech topic).
  2. Run a non-blocking background lookup against hybrid memory.
  3. Inject the top 2-3 recalled facts directly into the next turn context (`activeMemory` section) so Yuri naturally recalls past decisions without requiring an explicit `think` call.
- **Verification:**
  ```bash
  pnpm --filter @yuri/daemon test
  pnpm --filter @yuri/daemon build
  ```

---

## Phase 4: macOS Deep System Integration & Background Automation

**Objective:** Expand Yuri's control over macOS desktop workflows, editor deep-linking, window management, and scheduled background monitors.

### Task 4.1: IDE & Terminal Deep-Linking Tools
- **Files to touch:**
  - Modify: `apps/daemon/src/tools/open-path.ts`
  - Modify: `apps/daemon/src/tools/app-manager.ts`
  - Modify: `apps/daemon/src/agents/tool-agent.ts`
- **Implementation:**
  1. In `open-path.ts`, add support for opening files directly at specific line numbers:
     - VS Code: `code -g <path>:<line>`
     - Cursor: `cursor -g <path>:<line>`
     - Terminal: `open -a Terminal <dir>` or Ghostty/iTerm
  2. Register `openInEditor(filePath: string, line?: number, editor?: string)` in `tool-agent.ts`.
- **Verification:**
  ```bash
  pnpm --filter @yuri/daemon build
  ```

### Task 4.2: Enhanced Background Task Watchers
- **Files to touch:**
  - Modify: `apps/daemon/src/tasks/task-scheduler.ts`
  - Modify: `apps/daemon/src/tasks/stop-when.ts`
- **Implementation:**
  1. Add support for "watch-until-condition" on git repositories:
     - Example: "Watch this repo and announce when the PR build passes" or "Check every 5 minutes if the deployment URL is returning 200 OK".
  2. Wire automatic desktop notification (`this.sendToPrimary({ type: 'notify', ... })`) + queued spoken announcement when condition triggers.
- **Verification:**
  ```bash
  pnpm --filter @yuri/daemon test
  ```

### Task 4.3: Tiered Safety & Approvals
- **Files to touch:**
  - Modify: `apps/daemon/src/tools/types.ts`
  - Modify: `apps/daemon/src/brain/permissions.ts`
  - Modify: `apps/desktop-ui/src/renderer/components/ui/Toast.tsx`
- **Implementation:**
  1. Ensure all file mutations outside `YURI_PROJECT_DIRS` require spoken or UI approval (`permissionTier: 'approval'`).
  2. Shell commands with destructive patterns (`rm -rf`, `git push --force`, `kill`) must trigger `permissionTier: 'sensitive'`, showing a confirmation dialog in the Electron window before execution.
- **Verification:**
  ```bash
  pnpm --filter @yuri/daemon test
  pnpm --filter @yuri/desktop-ui typecheck
  ```

---

## Phase 5: Verification & Quality Assurance Checklist

Every task execution must conclude with full verification:

```bash
# 1. Typecheck all packages and applications
pnpm typecheck

# 2. Run all unit tests across the monorepo
pnpm -r test

# 3. Build workspace packages and daemon bundle
pnpm build

# 4. Packaging smoke check (verifies Electron ABI native bindings & externals)
pnpm package
```

---

## File Manifest & Change Plan

| Subsystem | File Path | Action | Description |
|---|---|---|---|
| **Audio Engine** | `apps/desktop-ui/src/renderer/lib/audio-worklet-processor.ts` | Create | 16kHz PCM zero-latency AudioWorklet processor |
| **Audio Engine** | `apps/desktop-ui/src/renderer/lib/audio.ts` | Modify | Hook AudioWorklet into AudioStreamer & refine PlaybackQueue |
| **Shared Types** | `packages/shared-types/src/config.ts` | Modify | Add `gemini` to `KNOWN_AGENTS`, add `continuous` gate mode |
| **Daemon Brain** | `apps/daemon/src/job-manager.ts` | Modify | Implement `gemini-cli` runner, stream JSON event logs |
| **Daemon Brain** | `apps/daemon/src/job-progress.ts` | Modify | Event formatter for Gemini CLI progress updates |
| **Developer Tools** | `apps/daemon/src/tools/git-tools.ts` | Create | Git diff and test runner tools for coding workflows |
| **Memory Engine** | `packages/memory-engine/src/conversation-store.ts` | Modify | Hybrid search with Reciprocal Rank Fusion (FTS5 + vector) |
| **Memory Engine** | `packages/memory-engine/src/project-store.ts` | Create | Per-project contextual memory tracking (`~/.yuri/projects/`) |
| **Orchestrator** | `apps/daemon/src/system-instruction.ts` | Modify | Conversational speech pacing rules & project context injection |
| **Server** | `apps/daemon/src/server.ts` | Modify | Instant barge-in handling & continuous streaming mode |
