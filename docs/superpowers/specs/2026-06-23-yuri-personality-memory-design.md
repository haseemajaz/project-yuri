# Yuri Core Personality + Federated Memory (v1) — Design

**Date:** 2026-06-23
**Status:** Approved (pending spec review)
**Scope:** Restructure Yuri's personality into layered, hot-loaded instruction files, and make persistent memory actually feed back into the model's context each session ("federated memory").

## Background / Problem

Yuri is a voice-first companion: Electron UI ⇄ WebSocket daemon ⇄ Gemini Live, with a rich tool layer (~25 native tools + `dispatch_subagent` + memory CRUD + MCP servers). The tools ("hands") are well developed; the deciding layer ("brain") is thin.

Two concrete defects motivate this work:

1. **No tool-selection / behavior policy.** The system instruction is `base prompt + soul.md + user.md + MCP list` (assembled in `apps/daemon/src/server.ts` ~lines 86–123). `soul.md` mixes voice/emotion rules with a loose "Orchestrator Protocol" and never states *which tool for which situation* or *when to act vs. confirm*. The base prompt just says "take autonomous and smart decisions." This is why the user must narrate steps ("use this to do this").

2. **Memory is written but never read back automatically.** `memory.json` (see `packages/memory-engine/src/persistent-store.ts`) is loaded and pushed to the **UI** only (`server.ts` ~line 38). It is **not** injected into the system instruction — only `soul.md` and `user.md` are. So the model only sees a stored memory if it explicitly calls `get_memories`. The "Federated Context Memory" goal is effectively non-functional: Yuri stores preferences (e.g. "open links in Chrome") that she then cannot see.

This design fixes both with small, localized, testable changes.

## Goals

- Yuri behaves correctly without step-by-step instruction, driven by an explicit, editable behavior policy and tool playbook.
- Stored preferences and open tasks/jobs are automatically in the model's context every session — no tool call required.
- The personality is editable in focused files that can be changed independently.

## Non-Goals (explicit follow-ups, not built here)

- Expanding the shell whitelist (git/npm/node) so "do it herself" is genuinely capable — **recommended next**, tracked separately.
- Relevance-ranked `fact` injection (recency + keyword, embeddings later) — "Step 2.5".
- Proactivity loop (background heartbeat / triggers) — "Step 4".
- Fixing the `dispatch_subagent` working-directory bug (task text concatenated into `cd` path; see `~/.yuri/jobs/job_8ffd03ed.log`) — separate small bugfix.
- Mid-session live refresh of injected memory into a long-lived Gemini Live session.

## Design

### 1. Personality file layout (`~/.yuri/`)

Replace the single `soul.md` with three focused files, each loaded by the daemon at session connect. `soul.md` is retired — kept on disk as a backup but no longer loaded.

- **`identity.md`** — Who she is. The existing Emotion Engine / vocal expressiveness rules + the "you are Yuri, a living companion (never 'an AI language model')" framing.
- **`policy.md`** — The tiered autonomy rules (see §2).
- **`playbook.md`** — The tool decision table (see §3).

### 2. `policy.md` — Tiered autonomy

- **Tier 1 — just do it:** reversible, single actions. Examples: open app/path, read file, list/search files, web search, capture screen, read clipboard, write clipboard, show a dashboard modal, save a memory. No confirmation.
- **Tier 2 — plan first, then go:** anything multi-step or that builds/changes things. Examples: writing code, multi-file edits, a UI-automation sequence, dispatching a background job. Yuri states a short plan, waits for a quick go-ahead, then executes.
- **Tier 3 — always confirm (regardless of step count):** destructive, irreversible, or sensitive actions. Examples: delete/overwrite files, shutdown/restart, send a message/email, run a non-whitelisted shell command, anything affecting external state.

### 3. `playbook.md` — Tool decision table

A compact "situation → tool" mapping, plus standing rules:

- Show code / long docs / formatted info → `show_dashboard_modal`.
- Open a link → open in **Google Chrome** (user preference), via `open_path`/`open_app`.
- Before any UI automation (`click_at`, `type_text`, `press_key`) → first `capture_screen` and `get_mouse_position`; read context before acting.
- Recall something → check the injected ACTIVE MEMORY first; only call `get_memories` for facts not present.
- **Delegate line:** handle quick reads, explanations, one-off scripts, and small file changes herself; dispatch to a sub-agent (`dispatch_subagent`) only for genuinely large multi-file builds or long-running tasks. (Caveat: today the shell whitelist lacks git/npm/node, so "herself" is currently limited — expansion is a flagged follow-up.)
- After dispatching, save the Job ID and use `check_agent_status`; summarize logs, never read them verbatim.

### 4. System-instruction assembly

In the daemon, build the instruction in this top→bottom order:

```
base prompt
identity.md
policy.md
playbook.md
--- USER PROFILE (user.md) ---
--- ACTIVE MEMORY ---
--- CONNECTED MCP SERVERS ---
```

Each `.md` file is read if present and skipped if missing (same defensive pattern as the current `soul.md`/`user.md` loading). Missing files must never crash session connect.

### 5. Federated memory injection (ACTIVE MEMORY block)

Build an `ACTIVE MEMORY` section at session connect from the persistent store:

- **Standing preferences:** all memories with `type === 'preference'`.
- **Open tasks & jobs:** all memories with `type` of `task` or `job` AND `status` of `pending` or `active`, each rendered with its `id` so Yuri can call `update_memory_status`.
- **`fact` memories are NOT auto-injected** — retrieved on demand via `get_memories`.

Rendering is plain text headed by `--- ACTIVE MEMORY ---`. If there are no qualifying memories, the block is omitted.

### 6. Refresh model

The ACTIVE MEMORY block is built **once per session connect** (`connectLiveSession`). Sessions are short, so this is sufficient for v1. Mid-session refresh into a live session is a flagged follow-up.

## Components & Interfaces

Extract prompt building out of the socket path into pure, testable functions in the daemon (e.g. a new `apps/daemon/src/system-instruction.ts`):

- `buildActiveMemoryBlock(memories: MemoryEntry[]): string`
  - Pure. Returns the ACTIVE MEMORY text (or `''` when nothing qualifies). No I/O.
- `buildSystemInstruction(opts): string`
  - Inputs: base prompt, the loaded file contents (identity/policy/playbook/user), the active-memory block, and the connected-MCP context string.
  - Pure assembly + ordering. No I/O.
- A thin loader in `server.ts` reads the four `.md` files (tolerating missing ones), pulls memories from `persistentMemory`, and calls the two functions. This keeps `server.ts` orchestration-only and the logic unit-testable.

## Data Flow

1. Client connects → `connectLiveSession`.
2. Loader reads `identity.md`, `policy.md`, `playbook.md`, `user.md` (skip missing).
3. `persistentMemory.getMemories()` → `buildActiveMemoryBlock`.
4. MCP status → connected-servers context string (unchanged logic).
5. `buildSystemInstruction(...)` → `systemInstruction` passed to `ai.live.connect`.

## Error Handling

- Any unreadable/missing personality file is skipped with a logged warning; session still connects.
- Empty memory store → ACTIVE MEMORY block omitted, no error.
- Behavior matches the existing try/catch around dynamic-context loading.

## Testing

- **Unit (pure functions):**
  - `buildActiveMemoryBlock`: only `preference` + open (`pending`/`active`) `task`/`job` appear; `fact` and `completed`/`failed` excluded; IDs present for tasks/jobs; empty input → `''`.
  - `buildSystemInstruction`: correct section ordering; missing files tolerated (omitted, not blank-labeled); MCP and memory blocks placed correctly.
- **Manual:**
  - Start daemon; logs confirm all three personality files loaded.
  - With the existing "open links in Chrome" preference stored, ask Yuri to open a link → it opens in Chrome without being told.
  - Confirm an open task appears in context (Yuri can reference it without calling `get_memories`).

## Rollout

- Create the three `~/.yuri/*.md` files from the current `soul.md` content, reorganized per §1–§3.
- Land the daemon changes (extract + inject) behind the same code path; no config flag needed.
- Keep `soul.md` as a backup; remove its loading.
