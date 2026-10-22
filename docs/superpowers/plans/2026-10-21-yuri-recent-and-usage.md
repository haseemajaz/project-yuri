# Recent Sessions + Usage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A **Recent** tab in the notch (search past Claude Code / OpenCode / agy sessions, read
them, resume one in a new iTerm2 tab) and a usage strip (Yuri's Gemini quota; Claude context %).

**Architecture:** `@yuri/agent-watch/node` gains `listRecentSessions` (read-only, bounded) and a
Claude context-% reader; the daemon answers `agent_recent_get` and lets the broker resume a past
session by pinned id; the notch renders the tab and the strip from existing + new messages.

**Tech Stack:** TypeScript, better-sqlite3 (read-only), React 19, vitest 3.2.6. No new deps.

**Spec:** `docs/superpowers/specs/2026-10-21-yuri-recent-and-usage-design.md` (written overnight;
"my call" items unconfirmed by the user). Depends on the agent-plugins plan being complete
(`docs/superpowers/plans/2026-10-21-yuri-agent-plugins.md`).

## Global Constraints

- No commits/pushes (maintainer commits). Rebuild `@yuri/agent-watch` before dependents' typecheck.
- No new Gemini `generateContent` calls; search is local substring, case-insensitive.
- Read-only on every agent file/DB; never write to agents' history; this build installs no Claude `statusLine` (the notch spec's optional chained status line is not built here; it only forbids clobbering the user's own).
- Session ids validated `^[A-Za-z0-9._-]+$` (not `.`/`..`) before any path use.
- Recent list: last **30 days**, at most **200** rows, newest first. Claude title = first user prompt from a ≤ **64 KB** head read.
- Resume of a past session = broker `resume` with a pinned `{agent, sessionId, cwd}`; confirmed first; gated by `typeIntoITerm`; opens a NEW iTerm2 tab.
- Claude limits: shown as "Claude limits aren't available" (Spike: only the status line receives `rate_limits`).
- Tests use temp HOME + fakes; never run real agents/osascript.

## Review Focus

1. **A huge `~/.claude/projects`** (thousands of jsonl, some 100 MB): listing stays bounded (stat by mtime, read only the 64 KB head of the newest ≤ 200 within 30 days). → Task 1.
2. **A past session whose folder was deleted**: Resume refuses "That folder no longer exists." (broker `gone`). → Task 2.
3. **Search with regex characters** (`(`, `*`, `\`) is a plain substring match, never a crash. → Task 3 (pure filter).
4. **OpenCode DB locked/missing / agy DB missing**: that agent's rows are just absent; the tab still loads. → Task 1.
5. **Context % for a `[1m]` model**: computed against 1,000,000 tokens, else 200,000. → Task 1.

---

### Task 1: `listRecentSessions` + Claude context %

**Files:** Create `packages/agent-watch/src/node/recent.ts` + test; Modify `src/node/adapters/claude.ts` (`readSessionInfo` adds `contextPct`) + test; export from `src/node/index.ts`.

**Interfaces (Produces):**
```ts
export interface RecentSession { agent: WatchedAgent; sessionId: string; title: string; cwd?: string; updatedAt: number }
export function listRecentSessions(opts: { home?: string; days?: number; limit?: number; openDb?: (p: string) => unknown; now?: () => number }): RecentSession[]   // never throws
export function contextPctFromUsage(model: string | undefined, usage: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | undefined): number | undefined
```
- Sources per spec §5 (OpenCode `session` WHERE `parent_id IS NULL`, agy `conversation_summaries` with the Phase 2 time parser, Claude jsonl by mtime + head read for the first `type:'user'` text and `cwd`). Titles trimmed to 120 chars.
- [ ] **Step 1:** failing tests: three-agent merge newest-first; 30-day cutoff and 200 cap (fake clock); a 5 MB Claude file only head-read (spy or size check); invalid ids skipped; missing DBs → that agent absent; `contextPctFromUsage` (200k vs `[1m]` 1M; undefined usage → undefined); Claude `readSessionInfo` returns `contextPct`.
- [ ] **Steps 2–4:** FAIL → implement → agent-watch test/build/typecheck.

### Task 2: Daemon — recent list + resume a past session

**Files:** Modify `apps/daemon/src/notch/actions.ts` (+test), the Task 9 handler module (`notch/agent-plugins.ts` or `agent-watch.ts`) (+test), `server.ts` (thin).

- `AgentAction` resume gains `{ type: 'resume'; past: { agent: WatchedAgent; sessionId: string; cwd: string } }` (validated id; folder must exist → else `gone`; agent detected → else `not_supported`).
- WS: UI → `agent_recent_get {query?}` → asker `agent_recent {sessions: RecentSession[]}` (my call: return all, filter in the UI; cache the list 30 s).
- Live Claude rows get `contextPct` via the engine's info refresh (already throttled) — no new message.
- [ ] **Step 1:** failing tests: past resume validates + confirms + builds the right command; folder gone → gone; recent handler answers the asker only; cache reuse within 30 s.
- [ ] **Steps 2–4:** FAIL → implement → daemon test/typecheck/build.

### Task 3: Notch UI — Recent tab + usage strip

**Files:** Modify `apps/desktop-ui/src/renderer/notch/*` (left-pane tab switch Live | Recent, search box, read-only transcript via `agent_transcript_get` keyed `${agent}:${sessionId}`, **Resume** → `agent_action_propose {action:{type:'resume', past}}` + confirm strip), `stores/agent-watch.ts`, `hooks/useDaemonSocket.ts` (`agent_recent`), a `UsageStrip` component reading `usage_snapshot` (subscribe on link up) and live Claude `contextPct`; `styles/notch.css` (+ tests).
- Pure helpers: `filterRecent(list, query)` (plain substring over title/folder/agent, case-insensitive), `usageStripModel(snapshot, sessions)` → rows `{label, used, limit, coolingDown}` + "Claude limits aren't available".
- [ ] **Step 1:** failing tests: `filterRecent` incl. regex characters; `usageStripModel` shapes; store reducer for `agent_recent`; CSS guard stays green.
- [ ] **Steps 2–4:** FAIL → implement → desktop-ui test/typecheck/build.

### Task 4: Verification

- [ ] `pnpm build && pnpm typecheck` + all package tests.
- [ ] Add section **C** to `docs/TESTING-notch-agents.md`: Recent tab lists recent sessions of all three agents; search; read a past transcript; Resume a past Claude session (confirm → new tab with `claude --resume <id>`); deleted-folder session → refused; usage strip shows Gemini buckets and Claude context %.
