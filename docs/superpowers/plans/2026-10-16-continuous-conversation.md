# One Continuous Conversation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace per-session conversations with one `main` conversation that spans every session and restart: today and yesterday reach Yuri verbatim, older days as one dated summary each, and compacting a day also tidies the memories that day made stale.

**Architecture:** memory-engine gains a `day`/`archived` message model, `day_summaries`, `session_summaries`, a `kv` table and a `ThreadStore`, plus a one-time migration that folds old conversations into `main`. The daemon keeps its per-session extraction, now over a persisted watermark window. A new `DayCompactor` makes one Gemini text call per old day on the existing serial memory queue, capped at 5 calls a day. The connect-time prompt gets one budgeted CONVERSATION SO FAR block. The Chat view becomes one thread with inline day cards, over two new WS messages. The graph shows day nodes.

**Tech Stack:** TypeScript, better-sqlite3 (FTS5), vitest, React 19 + zustand, Electron 35, `@google/genai` through the daemon's pooled `TextProvider`.

**Spec:** `docs/superpowers/specs/2026-10-16-continuous-conversation-design.md`. Its final section, "Decisions from the builder check", overrides earlier sections where they conflict.

## Global Constraints

- **No commits** (CLAUDE.md §1.2). Every task ends with "Checkpoint: run the task's verification; do not commit unless the maintainer asks". No `git commit`, `git push` or PRs.
- **Verify before claiming done** (CLAUDE.md §1.1): run `typecheck` → `test` → `build` for every package the task touches, and show the output.
  - For desktop-ui, use `pnpm --filter @yuri/desktop-ui typecheck`. Its script checks `tsconfig.web.json` and `tsconfig.node.json`. A bare `tsc --noEmit` checks nothing.
- **Rebuild memory-engine after editing it** (CLAUDE.md §1.3): `pnpm --filter @yuri/memory-engine build`. Run it before any daemon typecheck or test.
- **Migrations are idempotent** (CLAUDE.md §9): `CREATE TABLE IF NOT EXISTS` and `addColumnIfMissing` only. Never assume a fresh DB.
- **Stores stay synchronous**, with no network or model dependencies (CLAUDE.md §9).
- **The main conversation id is exactly `main`.**
- **Day keys** are `YYYY-MM-DD` in the user's **local time zone**.
- **Schemas, verbatim from the spec:**
  - `day_summaries(day TEXT PK, summary TEXT NOT NULL, message_count INTEGER, compacted_at INTEGER, source TEXT)`
    - `source` is `'compaction'` or `'migrated'`.
  - `session_summaries(id, day, from_ts, to_ts, summary)`
  - kv key `memory_extracted_until` (a timestamp)
- **Quota** (CLAUDE.md §6). Free tier allows 20 requests/day per model.
  - Compaction makes at most **one text call per compacted day**.
  - Compaction is capped at **5 calls per calendar day across all reasons**: daily rollover, size cap and migration backlog together.
  - Compaction is skipped while the text pool is cooling down on quota.
  - Session-end extraction always comes first.
  - Migration makes **no** Gemini call for days it can stitch from existing summaries.
- **Retries:**
  - A 503 is retried at 1 / 5 / 15 min (`memoryRetryDelayMs`), then at the next trigger.
  - A daily-quota 429 is **never retried**.
- **Migration threshold:** a partly summarized day is queued for real compaction when its unsummarized part has **≥ 10 messages**.
- **Prompt budgets** are code constants, not settings:
  - older-day summaries ≈ **8,000** chars
  - raw yesterday + today ≈ **40,000** chars
- **Nothing is deleted.** Archived messages stay in `messages` and `messages_fts`.
- **WS messages are handled on both sides** (CLAUDE.md §4): `get_thread` → `thread`, and `get_day_archive` → `day_archive`. `get_conversations` / `conversations` are retired.
- **User-visible failures** go through `activityLog.record`, de-duplicated (CLAUDE.md §7).

## Decisions made while planning (the spec left these open)

1. **Project links per day.** `conversation_projects` keeps its primary key `(conversation_id, project_slug)`.
   - **Problem:** with every message in `main`, a second day's link to the same project would be ignored.
   - **New rows:** written as `(conversation_id = 'day:<day>', project_slug, day)`.
   - **Old rows:** `day` is backfilled from their conversation's `started_at`.
2. **`messages.origin_conversation_id`** (new column) records each message's pre-migration conversation. It keeps traceability and lets the migration be re-planned after an interruption.
3. **`day_summaries.recompact INTEGER NOT NULL DEFAULT 0`** (new column) marks migrated days that still need real compaction (decision 4 in the spec).
4. **Compaction budget counter.**
   - It lives in kv `compaction_calls` as `<day>:<n>`.
   - A call that ends in a 503 overload is not counted, because it costs no quota. Every other attempt is counted.
5. **Choosing and ordering compaction days.**
   - The 5-call budget is spent on the **newest** candidate days.
   - The chosen days then run **oldest first**, so continuity flows forward.
   - Each day is its own job on the serial `memoryQueue`, so a session-end extraction can run between two days.
6. **The extraction watermark.**
   - **Initial value:** the latest message `ts` of any old conversation that already had a summary, or 0 if none did.
   - **Window size:** one extraction reads at most the newest **200** messages after the watermark.
   - **Advancing:** the watermark moves to the `ts` of the last message read, not to `Date.now()`.
   - **When it does not advance:** after a 503 or a 429. Both are retried later.
   - **When it still advances:** when the reply cannot be parsed, or the window is empty or too short.
7. **A session summary's `day`** is the day of the window's first message. This matches "counts toward the day it started".
8. **Recall exclusion.** Recall leaves out messages already in her context by timestamp: `inContextSince`, the `ts` of the oldest raw message placed in the prompt, or the session start.
9. **Days with no user/assistant dialogue** are archived with an empty `summary` and no Gemini call. The prompt and the Chat view skip empty summaries.
10. **The `thread` reply carries extra fields:** `today`, `yesterday`, `hasMore` and an echoed `before`. Each message carries `id` and `day`. The renderer needs these to label days and page.
11. **Yesterday in Chat vs. in the prompt.**
    - **In Chat:** yesterday is always shown as messages.
    - **In the prompt:** a yesterday that was compacted early under the size cap appears as its summary.
12. **Trimming today in the prompt** keeps only the newest messages. It does not also keep the first few messages of the day.
13. **Tuned values:**
    - Chat pages by **14 days**.
    - The compaction input is capped at **80,000** chars of dialogue, keeping the newest.
14. **Graph day nodes.**
    - They reuse node type `'conversation'`, which the renderer already styles.
    - Their ids are `day:<YYYY-MM-DD>` and `day:recent`.
    - The node-id kind `conv` is retired.
15. **`memoryUpdates` edge cases.** `complete` on a fact or preference is ignored, and so is `update` with empty or unchanged content.
16. **The compaction call always asks for `state`.** The daemon writes it only when the state rule (spec decision 1) passes.
17. **Running the migration.** It runs synchronously in `DaemonServer.start()` before the WS server listens, and is guarded by kv `thread_migrated = '1'`.
18. **Old `conversations` rows** get `ended_at = COALESCE(ended_at, started_at)`. There is no new "superseded" column, and nothing lists those rows any more.

## Review Focus

| Input or condition | Expected behaviour | Pinned in |
|---|---|---|
| The app was closed for a week, then opened | Startup makes one extraction call over the newest 200 messages after the watermark. Compaction then spends at most 5 calls, on the newest days. The other old days still reach Yuri through their session summaries, or as raw messages within the leftover budget | Task 6, Task 7, Task 11 |
| A voice session runs across local midnight | Each message keeps its own `day`. The session summary goes to the day the window started. Both days appear raw in the prompt and as messages in Chat | Task 2, Task 6 |
| The model returns `memoryUpdates` with unknown ids, ids of memories newer than the day, `complete` on a fact, or an empty `update` | Each one is ignored and counted as `ignored`. Nothing else changes | Task 8 |
| `state.md` was hand-edited, or rewritten by a later session, after the compacted day ended | Compaction leaves `state.md` unchanged | Task 7, Task 10 |
| A past day has only tool rows, or one-word replies | The day is archived with an empty summary and no Gemini call. No card summary or prompt line is empty-but-present | Task 10, Task 11 |

---

## File Structure

**memory-engine (`packages/memory-engine/src/`)**
- `day-key.ts` (create): `localDayKey`, `addDays`, `localDayBounds` and `msUntilNextLocalMidnight`. Pure and time-zone aware.
- `db.ts` (modify): adds
  - the `day`, `archived` and `origin_conversation_id` columns on `messages`
  - the `day` column on `conversation_projects`
  - the `day_summaries` (plus `recompact`), `session_summaries` and `kv` tables
  - the day indexes
- `conversation-store.ts` (modify):
  - `MAIN_CONVERSATION_ID`, `ensureMain` and `messagesAfter`
  - `addMessage` writes `day`
  - retires `listUnsummarized`, `closeOrphans`, `getRecentSummaries`, `listConversations` and `conversationPersons`
- `thread-store.ts` (create): `ThreadStore`, covering day stats, day summaries, session summaries, kv, the archive, thread pages and day persons.
- `thread-migration-plan.ts` (create): the pure `planThreadMigration`.
- `thread-migration.ts` (create): `migrateToMainThread(db, opts)`, which applies the plan.
- `persistent-store.ts` (modify): `updateContent`.
- `vault-index.ts` (modify): `linkDayProject`, `projectsForDays` and `dayProjects`, replacing the per-conversation trio.
- `index.ts` (modify): exports.
- Tests: `day-key.test.ts`, `thread-store.test.ts`, `thread-migration.test.ts` (create). `memory-db.test.ts`, `work-log-store.test.ts`, `vault-index.test.ts` and `hybrid-search.test.ts` (modify).

**daemon (`apps/daemon/src/`)**
- `thread/extraction-window.ts` (create): pure watermark and session-summary decisions.
- `thread/compaction-plan.ts` (create): pure `planCompaction` and `shouldApplyState`.
- `thread/memory-updates.ts` (create): `memoriesOfferedFor` and `applyMemoryUpdates`.
- `thread/compact-day.ts` (create): the single structured compaction call.
- `thread/day-compactor.ts` (create): `DayCompactor`, with its triggers, budget, apply order, retry and midnight timer.
- `thread/conversation-so-far.ts` (create): `buildConversationSoFar`, the budget assembler.
- `brain/extract-memory.ts` (modify): `ok`/`quota` on the result, and export `withRetry`.
- `brain/proactive-recall.ts` (modify): `inContextSince` replaces `currentConversationId`.
- `system-instruction.ts` (modify): `conversationSoFar` replaces `recentConversations` and `workingState`. `buildRecentConversationsBlock` is deleted.
- `memory-graph/graph.ts` and `memory-graph/node-markdown.ts` (modify): day nodes and `dayMarkdown`.
- `server.ts` (modify): wiring. The line numbers below are as of `b087a83`.
- Tests next to each new file, plus the modified `*.test.ts`.

**desktop-ui (`apps/desktop-ui/src/renderer/`)**
- `lib/thread.ts` (create): `buildThreadItems`, `dayLabel` and `mergeThreadPage`.
- `stores/chat-history.ts` (rewrite): the thread store.
- `hooks/useDaemonSocket.ts` (modify): handles `thread` and `day_archive`.
- `components/views/ChatView.tsx` (rewrite): one thread with day cards.
- `components/shell/Stage.tsx` and `components/Dashboard.tsx` (modify): drop `onRequestConversations` and pass `onSend` to ChatView.
- `styles/views.css` (modify): `.daycard` and `.daydiv`.
- Tests: `lib/thread.test.ts` and `stores/chat-history.test.ts`.

**docs:** `CLAUDE.md` (modify, Task 18).

---

## Phase 1 — Store and migration

### Task 1: Local day keys

**Files:**
- Create: `packages/memory-engine/src/day-key.ts`
- Test: `packages/memory-engine/src/day-key.test.ts`
- Modify: `packages/memory-engine/src/index.ts`

**Interfaces:**
- Produces:
  - `localDayKey(ts: number, timeZone?: string): string`. When `timeZone` is omitted, it defaults to `Intl.DateTimeFormat().resolvedOptions().timeZone`.
  - `addDays(day: string, n: number): string`. Pure calendar arithmetic, never ms arithmetic.
  - `localDayBounds(day: string, timeZone?: string): { startMs: number; endMs: number }`. `endMs` is the next day's `startMs`.
  - `msUntilNextLocalMidnight(now: number, timeZone?: string): number`

- [ ] **Step 1: Write the failing tests**

```ts
const NY = 'America/New_York';
it('keys by local date at the midnight edge', () => {
  expect(localDayKey(Date.UTC(2026, 9, 16, 3, 59, 59, 999), NY)).toBe('2026-10-15');
  expect(localDayKey(Date.UTC(2026, 9, 16, 4, 0), NY)).toBe('2026-10-16');
  expect(localDayKey(Date.UTC(2026, 9, 15, 18, 30), 'Asia/Kolkata')).toBe('2026-10-16');
});
it('adds calendar days across month/year ends', () => {
  expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
  expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
  expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
});
it('has 23h and 25h days at DST changes', () => {
  const spring = localDayBounds('2026-03-08', NY);
  const fall = localDayBounds('2026-11-01', NY);
  expect(spring.endMs - spring.startMs).toBe(23 * 3_600_000);
  expect(fall.endMs - fall.startMs).toBe(25 * 3_600_000);
  expect(localDayKey(spring.startMs, NY)).toBe('2026-03-08');
  expect(localDayKey(spring.startMs - 1, NY)).toBe('2026-03-07');
});
it('counts down to the next local midnight, DST included', () => {
  expect(msUntilNextLocalMidnight(Date.UTC(2026, 9, 16, 3, 0), NY)).toBe(3_600_000);
  const sat = localDayBounds('2026-03-07', NY).startMs;
  expect(msUntilNextLocalMidnight(sat, NY)).toBe(24 * 3_600_000);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/memory-engine test -- day-key`
Expected: FAIL, cannot resolve `./day-key`.

- [ ] **Step 3: Implement `day-key.ts`**

- `localDayKey` uses an `en-CA` `Intl.DateTimeFormat`, as in `usageDayKey` (`usage-store.ts:28`). Cache one formatter per time zone.
- `addDays` goes through `Date.UTC`, then back with `toISOString().slice(0, 10)`.
- `localDayBounds` binary-searches for the first ms of the day:

```ts
// Local midnight is within ±14h of UTC midnight of the same date.
// Invariant: key(lo) < day <= key(hi).
let lo = Date.parse(`${day}T00:00:00Z`) - 14 * 3_600_000, hi = lo + 28 * 3_600_000;
while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if (localDayKey(mid, tz) >= day) hi = mid; else lo = mid; }
return hi;
```

- Export all four from `index.ts`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/memory-engine test -- day-key`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: `pnpm --filter @yuri/memory-engine typecheck && pnpm --filter @yuri/memory-engine test && pnpm --filter @yuri/memory-engine build`

---

### Task 2: Schema, `ThreadStore`, and store changes

**Files:**
- Modify: `packages/memory-engine/src/db.ts:34-196` (the `migrate` body)
- Modify: `packages/memory-engine/src/conversation-store.ts`
- Modify: `packages/memory-engine/src/persistent-store.ts:125-143`
- Modify: `packages/memory-engine/src/vault-index.ts:168-178`
- Modify: `packages/memory-engine/src/index.ts`
- Create: `packages/memory-engine/src/thread-store.ts`
- Test: `packages/memory-engine/src/thread-store.test.ts` (create). Modify `memory-db.test.ts`, `vault-index.test.ts:42-50` and `work-log-store.test.ts:34-62`.

**Interfaces:**
- Consumes: `localDayKey` (Task 1).
- Produces:
  - `ConversationStore`:
    - `MAIN_CONVERSATION_ID = 'main'` (exported const)
    - `ensureMain(): void`: `INSERT OR IGNORE` with `started_at = now`
    - `messagesAfter(ts: number, limit: number): StoredMessage[]`: messages with `ts > ts`, the newest `limit` of them, returned oldest first
  - `StoredMessage` gains `day?: string; archived?: boolean`.
  - `PersistentMemory.updateContent(id: string, content: string, embedding?: Float32Array | null): boolean`. It notifies on change, and stores `embedding` (or `NULL` when omitted).
  - `VaultIndex`:
    - `linkDayProject(day: string, slug: string): void`
    - `projectsForDays(days: string[]): string[]`
    - `dayProjects(): Array<{ day: string; projectSlug: string }>`
  - `ThreadStore` (`constructor(db: DB = getDb())`):
    - `getKv(key: string): string | undefined` and `setKv(key: string, value: string): void`
    - `getWatermark(): number` (kv `memory_extracted_until`, default 0) and `setWatermark(ts: number): void`
    - `dayStats(): DayStat[]`: one row per message day, ascending
    - `dayMessages(day: string): StoredMessage[]`: user/assistant only, oldest first
    - `archiveDay(day: string): number`
    - `putDaySummary(s: { day: string; summary: string; messageCount: number; source: 'compaction' | 'migrated'; recompact?: boolean; compactedAt?: number }): void`: upsert
    - `getDaySummary(day: string): DaySummary | undefined` and `listDaySummaries(): DaySummary[]`
    - `addSessionSummary(s: { day: string; fromTs: number; toTs: number; summary: string }): string`: returns the id
    - `sessionSummariesFor(days: string[]): SessionSummary[]`: ordered by `from_ts`
    - `dayPersons(): Array<{ day: string; personId: string }>`
    - `compactionCallsUsed(day: string): number` and `noteCompactionCall(day: string): void`: kv `compaction_calls`
  - Types:
    - `DaySummary { day; summary; messageCount; compactedAt; source: 'compaction' | 'migrated'; recompact: boolean }`
    - `SessionSummary { id; day; fromTs; toTs; summary }`
    - `DayStat { day: string; total: number; unarchived: number; dialogueChars: number }`

  `total`, `unarchived` and `dialogueChars` count user/assistant rows only.

- [ ] **Step 1: Write the failing tests** (`thread-store.test.ts`). Use timestamps from local constructors, e.g. `new Date(2026, 9, 14, 12).getTime()`, so the day keys don't depend on the machine's time zone.

```ts
it('stamps each message with its local day, unarchived', () => {
  conv.ensureMain(); const id = conv.addMessage(MAIN_CONVERSATION_ID, 'user', 'hi');
  const [m] = thread.dayMessages(localDayKey(Date.now()));
  expect(m.id).toBe(id); expect(m.archived).toBe(false);
});
it('day stats count dialogue only and track archiving', () => {
  // two user/assistant messages + one tool row on D1
  expect(thread.dayStats()).toEqual([{ day: D1, total: 2, unarchived: 2, dialogueChars: 11 }]);
  expect(thread.archiveDay(D1)).toBe(3);
  expect(thread.dayStats()[0].unarchived).toBe(0);
  expect(conv.searchKeyword('hello')).toHaveLength(1); // archive stays searchable
});
it('upserts a day summary and reads recompact', () => {
  thread.putDaySummary({ day: D1, summary: 'a', messageCount: 3, source: 'migrated', recompact: true });
  thread.putDaySummary({ day: D1, summary: 'b', messageCount: 3, source: 'compaction' });
  expect(thread.getDaySummary(D1)).toMatchObject({ summary: 'b', source: 'compaction', recompact: false });
});
it('keeps session summaries per day in order, and a watermark', () => {
  thread.addSessionSummary({ day: D1, fromTs: 2, toTs: 3, summary: 'second' });
  thread.addSessionSummary({ day: D1, fromTs: 1, toTs: 2, summary: 'first' });
  expect(thread.sessionSummariesFor([D1]).map((s) => s.summary)).toEqual(['first', 'second']);
  expect(thread.getWatermark()).toBe(0); thread.setWatermark(42); expect(thread.getWatermark()).toBe(42);
});
it('counts compaction calls per calendar day', () => {
  thread.noteCompactionCall('2026-10-16'); thread.noteCompactionCall('2026-10-16');
  expect(thread.compactionCallsUsed('2026-10-16')).toBe(2);
  expect(thread.compactionCallsUsed('2026-10-17')).toBe(0);
});
it('messagesAfter returns the newest N after a ts, oldest first', () => { /* 5 msgs, ts after #1, limit 3 → #3,#4,#5 */ });
it('re-opening an existing DB adds the new columns without losing rows', () => { /* openDb(file) twice */ });
```

Also make these test changes:
- `memory-db.test.ts`: add `updateContent changes content and clears a stale embedding`.
- `vault-index.test.ts`: add `linkDayProject` twice → `projectsForDays([D1])` returns `['a']`, and `dayProjects()` includes `{ day: D1, projectSlug: 'a' }`. The old conversation-project asserts at `:47-49` are removed in Task 6.

Test removals that follow method deletions:
- The `getRecentSummaries` case in `memory-db.test.ts:72` goes in Task 12.
- The `ConversationStore catch-up` block in `work-log-store.test.ts:34-62` goes in Task 6.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/memory-engine test`
Expected: FAIL, because `ThreadStore`, `ensureMain` and `updateContent` are undefined.

- [ ] **Step 3: Implement the schema in `db.ts migrate()`**

- New tables:
  - `CREATE TABLE IF NOT EXISTS day_summaries (... as in Global Constraints)`
  - `session_summaries (id TEXT PRIMARY KEY, day TEXT NOT NULL, from_ts INTEGER NOT NULL, to_ts INTEGER NOT NULL, summary TEXT NOT NULL)`
  - `kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)`
- New columns, each through `addColumnIfMissing`:
  - `messages.day TEXT`
  - `messages.archived INTEGER NOT NULL DEFAULT 0`
  - `messages.origin_conversation_id TEXT`
  - `conversation_projects.day TEXT`
  - `day_summaries.recompact INTEGER NOT NULL DEFAULT 0`
- After the columns exist: `CREATE INDEX IF NOT EXISTS` for `idx_messages_day ON messages(day)`, `idx_session_summaries_day` and `idx_conv_projects_day`.
- The `day` backfill is **not** done here, because it needs the time zone. Task 4 does it.

- [ ] **Step 4: Implement the store changes**

- `addMessage` writes `day = localDayKey(ts)`.
- `rowToMessage` maps `day` and `archived` (as `!!r.archived`).
- **Delete nothing yet.** The daemon still calls the old methods, and each one is deleted by the task that removes its last caller:
  - `listUnsummarized`, `closeOrphans`, `linkConversationProject`, `projectsForConversation` and `conversationProjects`: Task 6
  - `getRecentSummaries` and `ConversationSummary`: Task 12
  - `listConversations`, `conversationPersons` and `ConversationMeta`: Task 16
- `linkDayProject` inserts `('day:' + day, slug, day)` with `INSERT OR IGNORE`.
- `projectsForDays` returns `SELECT DISTINCT project_slug … WHERE day IN (…)`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/memory-engine test`
Expected: PASS.

- [ ] **Step 6: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: memory-engine `typecheck && test && build`, then `pnpm --filter @yuri/daemon typecheck`. The daemon must still compile, because Step 4 kept the methods it uses.

---

### Task 3: Migration planner (pure)

**Files:**
- Create: `packages/memory-engine/src/thread-migration-plan.ts`
- Test: `packages/memory-engine/src/thread-migration.test.ts` (the planner `describe`)

**Interfaces:**
- Consumes: `addDays`, `localDayKey` (Task 1).
- Produces:

```ts
export const PARTIAL_DAY_RECOMPACT_MIN = 10;
export interface MigrationConversation { id: string; startedAt: number; summary: string | null }
export interface MigrationMessageCount { conversationId: string; day: string; count: number } // user/assistant rows
export interface PlannedDay { day: string; summary: string | null; archive: boolean; recompact: boolean; messageCount: number }
export function planThreadMigration(i: {
  conversations: MigrationConversation[]; counts: MigrationMessageCount[]; today: string; timeZone?: string;
}): PlannedDay[]; // only days < addDays(today, -1), ascending
```

**Rules:**
- A conversation's summary counts toward `localDayKey(startedAt)`.
- A day with ≥ 1 non-empty summary:
  - `summary` is those summaries ordered by `startedAt` and joined with `' '`.
  - `archive = true`.
  - `recompact` is true when (messages that day from conversations without a summary) ≥ 10.
- A day with no summary gets `summary: null`, `archive: false` and `recompact: false`. It stays raw, so compaction finds it as a candidate.
- Yesterday and today are never planned.

- [ ] **Step 1: Write the failing tests**

```ts
it('stitches summaries onto the day each conversation started, no call needed', () => {
  const out = planThreadMigration({ conversations: [c('a', D10, 'Built graph.'), c('b', D10, 'Fixed login.')], counts: [n('a', D10, 6), n('b', D10, 4)], today: D13 });
  expect(out).toEqual([{ day: D10, summary: 'Built graph. Fixed login.', archive: true, recompact: false, messageCount: 10 }]);
});
it('queues a partly summarized day for recompaction at >= 10 unsummarized messages', () => {
  const plan = (k: number) => planThreadMigration({ conversations: [c('a', D10, 'S'), c('b', D10, null)], counts: [n('a', D10, 3), n('b', D10, k)], today: D13 })[0];
  expect(plan(9).recompact).toBe(false);
  expect(plan(10).recompact).toBe(true);
  expect(plan(10).archive).toBe(true);
});
it('leaves days with no summary raw for normal compaction', () => {
  expect(planThreadMigration({ conversations: [c('x', D10, null)], counts: [n('x', D10, 4)], today: D13 })[0]).toMatchObject({ summary: null, archive: false });
});
it('never plans yesterday or today', () => {
  expect(planThreadMigration({ conversations: [c('y', D12, 'S'), c('t', D13, 'S')], counts: [n('y', D12, 2), n('t', D13, 2)], today: D13 })).toEqual([]);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/memory-engine test -- thread-migration`
Expected: FAIL, the module is missing.

- [ ] **Step 3: Implement `planThreadMigration`** with exactly these signatures.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/memory-engine test -- thread-migration`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: memory-engine `typecheck && test && build`.

---

### Task 4: Migration runner and the daemon on `main`

**Files:**
- Create: `packages/memory-engine/src/thread-migration.ts`
- Test: `packages/memory-engine/src/thread-migration.test.ts` (the runner `describe`)
- Modify: `packages/memory-engine/src/index.ts`
- Modify: `apps/daemon/src/server.ts`:
  - `:163` (`currentConversationId`)
  - `:635` and `:1566` (project links)
  - `:862-887` (`start()`)
  - `:1509-1516` (fresh-session branch)

**Interfaces:**
- Consumes: `planThreadMigration` (Task 3), `ThreadStore` (Task 2), `localDayKey` (Task 1).
- Produces: `migrateToMainThread(db: DB, opts?: { now?: number; timeZone?: string }): { ran: boolean; days: number; stitched: number; queued: number }`

**Runner order:** one transaction, skipped entirely when kv `thread_migrated` is `'1'`.
1. Backfill `messages.day` where it is `NULL`, in JS with `localDayKey`, batched.
2. Load the conversations other than `main` and the per-(conversation, day) user/assistant counts, then `planThreadMigration`.
3. Initialise the watermark if it is unset: the max `ts` of messages whose conversation had a non-empty summary, or 0.
4. Stamp `origin_conversation_id = conversation_id` where it is `NULL`, then `UPDATE messages SET conversation_id = 'main'`. `ensureMain` uses `started_at = min(ts)`.
5. For each planned day with a summary:
   - `putDaySummary({ source: 'migrated', recompact, messageCount })` with `INSERT OR IGNORE` semantics, so an existing compaction row is never overwritten.
   - Then `archiveDay(day)`.
6. Backfill `conversation_projects.day` from `localDayKey(conversations.started_at)`.
7. Set `ended_at = COALESCE(ended_at, started_at)` on old conversations.
8. Set kv `thread_migrated = '1'`.

**The returned counts:**
- `days`: the number of planned days
- `stitched`: the days with a summary
- `queued`: the days with `summary === null || recompact`

- [ ] **Step 1: Write the failing tests**

```ts
it('folds old conversations into main, stitches summarized days, keeps origins', () => {
  // conv a (D10, summary 'S', 3 msgs), conv b (D11, no summary, 4 msgs), conv t (today, 2 msgs); now = D13 noon
  const r = migrateToMainThread(db, { now });
  expect(r).toMatchObject({ ran: true, stitched: 1 });
  expect(db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation_id != 'main'").get()).toEqual({ n: 0 });
  expect(thread.getDaySummary(D10)).toMatchObject({ summary: 'S', source: 'migrated' });
  expect(thread.dayStats().find((d) => d.day === D10)!.unarchived).toBe(0);
  expect(thread.dayStats().find((d) => d.day === D11)!.unarchived).toBe(4); // raw → compaction later
  expect(db.prepare("SELECT COUNT(*) n FROM messages WHERE origin_conversation_id = 'a'").get()).toEqual({ n: 3 });
  expect(thread.getWatermark()).toBe(lastTsOfA);
  expect(vault.dayProjects()).toContainEqual({ day: D10, projectSlug: 'app' });
});
it('is idempotent: a second run changes nothing', () => {
  migrateToMainThread(db, { now }); const before = snapshot(db);
  expect(migrateToMainThread(db, { now }).ran).toBe(false);
  expect(snapshot(db)).toEqual(before);
});
it('never overwrites a compaction summary that already exists', () => { /* put compaction row for D10, clear kv flag, rerun */ });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/memory-engine test -- thread-migration`
Expected: FAIL, `migrateToMainThread` is not exported.

- [ ] **Step 3: Implement `migrateToMainThread`**, export it, then run the tests to verify they pass.

Run: `pnpm --filter @yuri/memory-engine test && pnpm --filter @yuri/memory-engine build`
Expected: PASS.

- [ ] **Step 4: Wire the daemon onto `main`**

- **`start()`:** before `new WebSocketServer`, call `migrateToMainThread(getDb())` inside `try`. When `ran && days > 0`, record:

  ```ts
  activityLog.record({ kind: 'system', status: 'ok', title: 'memory · history merged', detail: `${stitched} past day(s) became summaries; ${queued} wait for compaction` })
  ```

  On a thrown error, record `{ kind: 'error', status: 'failed', title: 'memory · history merge failed' }` and continue.

  Then call `conversationStore.ensureMain()`.
- **The constructor** sets `currentConversationId = MAIN_CONVERSATION_ID`.
- **The fresh-session branch (`:1509-1516`)** stops calling `enqueueSummary(replaced)` and `startConversation()`.
- **Add a field** `private sessionOpen = false`, set `true` in that branch.
- **`endSessionIfUnowned`** passes `hasConversation: this.sessionOpen`.
- **Project links:** both `linkConversationProject` calls become `this.vaultIndex.linkDayProject(localDayKey(Date.now()), slug)`.
- **Interim behaviour:** `finalizeConversation` (`:3035-3041`) keeps summarizing until Task 6, so memory keeps working. It summarizes `main`'s last 200 messages. It must **stop setting `currentConversationId = undefined`** and set `sessionOpen = false` instead. Otherwise, after the first session ends, no later message would be persisted, because the per-session `startConversation` is gone.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: `pnpm --filter @yuri/memory-engine build && pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon test && pnpm --filter @yuri/daemon build`

Manual: run the migration against a copy of the real DB, never the original.

```bash
mkdir -p /tmp/yuri-home/.yuri && cp ~/.yuri/yuri.db* /tmp/yuri-home/.yuri/
cd packages/memory-engine && node --input-type=module -e "import { openDb, migrateToMainThread } from './dist/index.js'; console.log(migrateToMainThread(openDb('/tmp/yuri-home/.yuri/yuri.db')))"
```

Expect `ran: true` with plausible `stitched`/`queued` counts. A second run prints `ran: false`. Then `sqlite3 /tmp/yuri-home/.yuri/yuri.db "SELECT DISTINCT conversation_id FROM messages"` → `main`.

---

## Phase 2 — Per-session extraction over the watermark

### Task 5: Extraction result tells success from failure

**Files:**
- Modify: `apps/daemon/src/brain/extract-memory.ts:6-17` (`ExtractionResult`), `:26` (export `withRetry`) and `:144-148`
- Test: `apps/daemon/src/brain/extract-memory.test.ts`

**Interfaces:**
- Produces:
  - `ExtractionResult` gains `ok: boolean` and `quota?: boolean`.
  - `ok: true` covers a parsed reply, and also a dialogue under 20 chars (nothing to do).
  - `quota: true` is set when the error matches `/RESOURCE_EXHAUSTED|\b429\b|PerDay|PerProject/i`.
  - `export async function withRetry<T>(fn: () => Promise<T>, attempts?: number): Promise<T>` (unchanged body)

- [ ] **Step 1: Write the failing tests**

```ts
it('reports ok on a parsed reply and on too-short input', async () => {
  expect((await extractAndStoreMemories(okProvider, 'm', twoMsgs)).ok).toBe(true);
  expect((await extractAndStoreMemories(okProvider, 'm', [msg('user', 'hi')])).ok).toBe(true);
});
it('reports quota (not busy) on a daily 429, busy on a 503', async () => {
  const q = await extractAndStoreMemories(throwing('429 RESOURCE_EXHAUSTED'), 'm', twoMsgs);
  expect(q).toMatchObject({ ok: false, quota: true, busy: false });
  const b = await extractAndStoreMemories(throwing('503 UNAVAILABLE'), 'm', twoMsgs);
  expect(b).toMatchObject({ ok: false, busy: true });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test -- extract-memory`
Expected: FAIL, `ok` is undefined.

- [ ] **Step 3: Implement it.** `empty` gets `ok: true`. The `catch` returns `{ ...empty, ok: false, busy, quota }`. A reply that cannot be parsed (`!parsed`) returns `ok: false`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test -- extract-memory`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: daemon `typecheck && test`.

---

### Task 6: Watermark extraction, session summaries, crash-gap catch-up

**Files:**
- Create: `apps/daemon/src/thread/extraction-window.ts`
- Test: `apps/daemon/src/thread/extraction-window.test.ts`
- Modify: `apps/daemon/src/server.ts`:
  - `:94` (`MEMORY_CATCHUP_MAX` → `MEMORY_WINDOW_MAX = 200`)
  - `:884-887` (startup catch-up)
  - `:1418-1438` (`finalizeConversation` → `finalizeSession`)
  - `:3035-3155` (memory pass)
- Modify: `packages/memory-engine/src/vault-index.ts`, `packages/memory-engine/src/conversation-store.ts`: delete `linkConversationProject`, `projectsForConversation`, `conversationProjects`, `listUnsummarized` and `closeOrphans`.
- Modify their tests:
  - delete `work-log-store.test.ts:34-62` (the catch-up block)
  - delete the conversation-project asserts in `vault-index.test.ts:47-49`
- Graph wiring: `server.ts:490` (`conversationProjects`) becomes `[]` until Task 16 supplies day projects.

**Interfaces:**
- Consumes:
  - `ThreadStore.getWatermark/setWatermark/addSessionSummary` and `ConversationStore.messagesAfter` (Task 2)
  - `VaultIndex.projectsForDays` (Task 2)
  - `ExtractionResult.ok/quota/busy` (Task 5)
- Produces:
  - `nextWatermark(window: StoredMessage[], result: Pick<ExtractionResult, 'ok' | 'busy' | 'quota'>): number | null`. It returns `null` to mean "do not advance": an empty window, or a busy or quota failure. Otherwise it returns the last message's `ts`.
  - `sessionSummaryRow(window: StoredMessage[], summary: string): { day: string; fromTs: number; toTs: number; summary: string } | null`. It returns `null` when the summary is blank. `day` is the first message's `day ?? localDayKey(ts)`.
  - `DaemonServer`:
    - `private extractSessionMemory(): Promise<void>`
    - `private enqueueMemory(job: () => Promise<void>): Promise<void>`: replaces `enqueueSummary`
    - `private scheduleMemoryRetry(key: string, rerun: () => void): void`: keyed by `'extract'` or `'compact:<day>'`

- [ ] **Step 1: Write the failing tests**

```ts
it('advances to the last message read on success or a parse/empty result', () => {
  expect(nextWatermark([m(5), m(9)], { ok: true })).toBe(9);
  expect(nextWatermark([m(5), m(9)], { ok: false })).toBe(9); // unparseable → don't loop forever
});
it('holds the watermark on overload, quota, or an empty window', () => {
  expect(nextWatermark([m(5)], { ok: false, busy: true })).toBeNull();
  expect(nextWatermark([m(5)], { ok: false, quota: true })).toBeNull();
  expect(nextWatermark([], { ok: true })).toBeNull();
});
it('files a session summary under the day the window started (midnight-spanning)', () => {
  expect(sessionSummaryRow([m(1, '2026-10-15'), m(2, '2026-10-16')], ' Talked graph. ')).toEqual({ day: '2026-10-15', fromTs: 1, toTs: 2, summary: 'Talked graph.' });
  expect(sessionSummaryRow([m(1, '2026-10-15')], '  ')).toBeNull();
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test -- extraction-window`
Expected: FAIL, the module is missing.

- [ ] **Step 3: Implement `extraction-window.ts`**, then run the tests to verify they pass.

Run: `pnpm --filter @yuri/daemon test -- extraction-window`
Expected: PASS.

- [ ] **Step 4: Rewrite the memory pass in `server.ts`**

- **`finalizeSession()`:**
  - `flushTurn()`, then `sessionOpen = false`, then `enqueueMemory(() => this.extractSessionMemory())`.
  - It must not clear `currentConversationId`.
  - It is called from `abandonSession` and `endSessionIfUnowned`.
- **`extractSessionMemory()`:**
  1. `window = conversationStore.messagesAfter(threadStore.getWatermark(), MEMORY_WINDOW_MAX)`. Return if the window is empty or there are no keys.
  2. Get the touched projects from `vaultIndex.projectsForDays(distinct window days)`.
  3. Call `extractAndStoreMemories` with the same `ctx` as today.
  4. Apply project notes with source `day:<first day>`.
  5. Write `state.md` when `result.state` is non-empty, as today.
  6. Write the `sessionSummaryRow`, if any.
  7. `updatePersonProfiles(window)`.
  8. Then the watermark:
     - when `nextWatermark` is not `null`: `setWatermark`, and `memoryRetries.delete('extract')`
     - when `busy`: `scheduleMemoryRetry('extract', …)`
     - when `quota`: record `{ kind: 'system', status: 'info', title: 'memory · quota', detail: '…will catch up at the next session end or start' }`, at most once per local day
  9. `memoryGraphChanged()` if a summary was written.
- **`scheduleMemoryRetry`:** the same delays and activity copy as `:3105-3121`, keyed per job. The skip-if-done check becomes the caller's `rerun` closure.
- **Startup (`:884-887`):** `setTimeout(() => void this.enqueueMemory(() => this.extractSessionMemory()), 15_000)`. This is the crash gap. Delete `catchUpMemory`, `summarizeConversation` and `MEMORY_CATCHUP_MAX`.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: memory-engine `typecheck && test && build`, then daemon `typecheck && test && build`.

Manual:
1. Talk, then disconnect. Confirm a `session_summaries` row exists and `kv.memory_extracted_until` moved.
2. Kill the daemon mid-session and restart it. Confirm the gap is extracted about 15 s later.

---

## Phase 3 — Daily compaction

### Task 7: Compaction planner (pure)

**Files:**
- Create: `apps/daemon/src/thread/compaction-plan.ts`
- Test: `apps/daemon/src/thread/compaction-plan.test.ts`

**Interfaces:**
- Consumes: the `DayStat` type and `addDays` (memory-engine).
- Produces:

```ts
export const COMPACTION_DAILY_CAP = 5;
export interface CompactionPlanInput {
  today: string; stats: DayStat[]; summaries: Array<{ day: string; recompact: boolean }>;
  rawBudget: number; callsUsedToday: number; coolingDown: boolean;
}
export interface CompactionPlan { days: string[] /* run order: oldest first */; newestCandidate: string | null; earlyYesterday: boolean }
export function planCompaction(i: CompactionPlanInput): CompactionPlan;
export function shouldApplyState(o: { day: string; newestCandidate: string | null; stateUpdatedAt?: number; dayEndMs: number }): boolean;
```

**Rules:**
- **Candidates:** days before yesterday with `unarchived > 0` or `recompact`.
- **Yesterday** is also a candidate (`earlyYesterday`) when `dialogueChars(yesterday) + dialogueChars(today) > rawBudget` and yesterday has `unarchived > 0`. Today is never a candidate.
- **`newestCandidate`** is the newest of all candidates, before the budget is applied.
- **Budget selection:**
  - `days` holds up to `COMPACTION_DAILY_CAP - callsUsedToday` candidates, taken newest-first, then sorted ascending.
  - `days` is `[]` when `coolingDown` is set.
- **`shouldApplyState`** is `day === newestCandidate && (stateUpdatedAt === undefined || stateUpdatedAt < dayEndMs)`.

- [ ] **Step 1: Write the failing tests**

```ts
const T = '2026-10-16', Y = '2026-10-15';
it('compacts days older than yesterday that still have raw messages, oldest first', () => {
  const p = planCompaction(input({ stats: [st('2026-10-12', 4), st('2026-10-14', 2), st(Y, 3), st(T, 1)] }));
  expect(p.days).toEqual(['2026-10-12', '2026-10-14']); expect(p.newestCandidate).toBe('2026-10-14');
});
it('spends at most 5 calls a day across all reasons, newest days first', () => {
  const back = Array.from({ length: 9 }, (_, i) => st(`2026-10-0${i + 1}`, 3));
  expect(planCompaction(input({ stats: back })).days).toEqual(['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09']);
  expect(planCompaction(input({ stats: back, callsUsedToday: 4 })).days).toEqual(['2026-10-09']);
  expect(planCompaction(input({ stats: back, callsUsedToday: 5 })).days).toEqual([]);
});
it('includes migrated days flagged for recompaction even though archived', () => {
  expect(planCompaction(input({ stats: [st('2026-10-10', 0)], summaries: [{ day: '2026-10-10', recompact: true }] })).days).toEqual(['2026-10-10']);
});
it('compacts yesterday early only when yesterday+today overflow the raw budget; never today', () => {
  expect(planCompaction(input({ stats: [st(Y, 3, 30_000), st(T, 3, 15_000)], rawBudget: 40_000 }))).toMatchObject({ days: [Y], earlyYesterday: true });
  expect(planCompaction(input({ stats: [st(Y, 3, 20_000), st(T, 3, 15_000)], rawBudget: 40_000 })).days).toEqual([]);
  expect(planCompaction(input({ stats: [st(T, 3, 90_000)], rawBudget: 40_000 })).days).toEqual([]);
});
it('skips everything while the text pool cools down on quota', () => {
  expect(planCompaction(input({ stats: [st('2026-10-12', 4)], coolingDown: true })).days).toEqual([]);
});
it('rewrites state.md only for the newest candidate, and only if the note predates its end', () => {
  expect(shouldApplyState({ day: 'D', newestCandidate: 'D', stateUpdatedAt: 5, dayEndMs: 10 })).toBe(true);
  expect(shouldApplyState({ day: 'D', newestCandidate: 'D', stateUpdatedAt: 11, dayEndMs: 10 })).toBe(false); // hand-edited / newer
  expect(shouldApplyState({ day: 'C', newestCandidate: 'D', stateUpdatedAt: 5, dayEndMs: 10 })).toBe(false); // backlog day
  expect(shouldApplyState({ day: 'D', newestCandidate: 'D', dayEndMs: 10 })).toBe(true);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test -- compaction-plan`
Expected: FAIL.

- [ ] **Step 3: Implement both functions** per the rules above.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test -- compaction-plan`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: daemon `typecheck && test`.

---

### Task 8: Memory-update applier

**Files:**
- Create: `apps/daemon/src/thread/memory-updates.ts`
- Test: `apps/daemon/src/thread/memory-updates.test.ts`

**Interfaces:**
- Consumes: `MemoryEntry` (memory-engine).
- Produces:

```ts
export type MemoryAction = 'keep' | 'update' | 'complete' | 'drop';
export interface MemoryUpdate { id: string; action: MemoryAction; content?: string }
export interface MemoryUpdateOps { complete(id: string): boolean; drop(id: string): boolean; update(id: string, content: string): Promise<boolean> }
export interface MemoryUpdateCounts { completed: number; updated: number; dropped: number; ignored: number }
/** Open tasks/jobs (pending|active), facts and preferences created on or before dayEndMs. */
export function memoriesOfferedFor(all: MemoryEntry[], dayEndMs: number): MemoryEntry[];
export function applyMemoryUpdates(updates: MemoryUpdate[], offered: MemoryEntry[], ops: MemoryUpdateOps): Promise<MemoryUpdateCounts>;
```

**Rules:**
- An id that is not in `offered` is ignored.
- A duplicate id: the first one wins, and later ones are ignored.
- `keep` does nothing and is not counted.
- `update` needs content that is non-empty after trimming and different from the current content. Otherwise it is ignored.
- `complete` applies only to `task` and `job` entries. Otherwise it is ignored.
- When an op returns `false`, the update counts as `ignored`.

- [ ] **Step 1: Write the failing tests**

```ts
it('offers only memories created by the end of the day, and only open tasks', () => {
  const out = memoriesOfferedFor([fact('f1', 5), fact('f2', 20), task('t1', 5, 'pending'), task('t2', 5, 'completed')], 10);
  expect(out.map((m) => m.id)).toEqual(['f1', 't1']);
});
it('applies complete/update/drop and ignores the rest', async () => {
  const ops = fakeOps();
  const c = await applyMemoryUpdates([
    { id: 't1', action: 'complete' }, { id: 'f1', action: 'update', content: 'moved to Pune' },
    { id: 'f3', action: 'drop' }, { id: 'f1', action: 'drop' } /* dup */, { id: 'zzz', action: 'drop' } /* unknown */,
    { id: 'f2', action: 'complete' } /* fact */, { id: 'f4', action: 'update', content: '  ' }, { id: 'f5', action: 'keep' },
  ], offered, ops);
  expect(c).toEqual({ completed: 1, updated: 1, dropped: 1, ignored: 4 });
  expect(ops.calls).toEqual(['complete:t1', 'update:f1:moved to Pune', 'drop:f3']);
});
it('never touches a memory newer than the day even if the model names it', async () => {
  const c = await applyMemoryUpdates([{ id: 'newer', action: 'drop' }], memoriesOfferedFor([fact('newer', 20)], 10), fakeOps());
  expect(c.ignored).toBe(1);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test -- memory-updates`
Expected: FAIL.

- [ ] **Step 3: Implement both functions** per the rules above. `created` is `Date.parse(entry.timestamp)`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test -- memory-updates`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: daemon `typecheck && test`.

---

### Task 9: The compaction call

**Files:**
- Create: `apps/daemon/src/thread/compact-day.ts`
- Test: `apps/daemon/src/thread/compact-day.test.ts`

**Interfaces:**
- Consumes: `withRetry` (Task 5), `isOverloaded` (`brain/transient.ts`), `TextProvider` (`providers/text-provider`), and `MemoryUpdate` (Task 8).
- Produces:

```ts
export const COMPACT_INPUT_MAX_CHARS = 80_000;
export interface CompactDayInput {
  day: string; messages: StoredMessage[]; sessionSummaries: string[]; previousSummary?: string;
  memories: Array<{ id: string; type: MemoryEntry['type']; status?: string; content: string; created: string /* YYYY-MM-DD */ }>;
  workingNote?: string;
}
export type CompactDayResult =
  | { ok: true; summary: string; memoryUpdates: MemoryUpdate[]; state: string }
  | { ok: false; busy: boolean; quota: boolean };
export function compactDay(provider: TextProvider, model: string, input: CompactDayInput): Promise<CompactDayResult>;
```

**The request:**
- **Schema:** `summary` string, `memoryUpdates` array of `{ id, action: enum['keep','update','complete','drop'], content }`, and `state` string. All three are required.
- **The prompt must contain:**
  - the day
  - `PREVIOUS DAY SUMMARY`
  - `SESSION SUMMARIES`
  - `MEMORIES`, one line each: `[id] (type, status, created YYYY-MM-DD) content`
  - `WORKING NOTE`
  - `TRANSCRIPT`, user/assistant only, trimmed to the newest `COMPACT_INPUT_MAX_CHARS`
- **What it asks for:**
  - `summary`: 2–6 sentences covering the concrete projects, files, decisions and what is still open.
  - `memoryUpdates`: only for memories the day shows to be done, changed or wrong.
  - `state`: the same four-section format as extract-memory, under 250 words.

  The exact wording is the builder's call.
- **The reply:**
  - `memoryUpdates` entries with an action not in the enum are filtered out.
  - When parsing fails, it returns `{ ok: false, busy: false, quota: false }`.

- [ ] **Step 1: Write the failing tests**

```ts
it('sends the day, its memories with created dates, prior summary and session summaries', async () => {
  let req: any; const p = provider((r) => { req = r; return { summary: 'S', memoryUpdates: [{ id: 'f1', action: 'drop' }], state: 'N' }; });
  const r = await compactDay(p, 'm', input({ memories: [{ id: 'f1', type: 'fact', content: 'uses Vite 5', created: '2026-10-10' }] }));
  expect(req.userText).toContain('[f1] (fact, created 2026-10-10) uses Vite 5');
  expect(req.userText).toContain('PREVIOUS DAY SUMMARY'); expect(req.userText).toContain('SESSION SUMMARIES');
  expect(req.schema.required).toEqual(['summary', 'memoryUpdates', 'state']);
  expect(r).toEqual({ ok: true, summary: 'S', memoryUpdates: [{ id: 'f1', action: 'drop' }], state: 'N' });
});
it('drops update entries with an unknown action', async () => { /* action: 'archive' → filtered */ });
it('keeps the newest transcript when the day is too long', async () => { /* 100k chars → last line present, first absent */ });
it('maps 503 to busy and 429 to quota without retrying the 429', async () => {
  const calls = { n: 0 }; const q = await compactDay(throwing('429 RESOURCE_EXHAUSTED', calls), 'm', input());
  expect(q).toEqual({ ok: false, busy: false, quota: true }); expect(calls.n).toBe(1);
  expect(await compactDay(throwing('503 UNAVAILABLE'), 'm', input())).toEqual({ ok: false, busy: true, quota: false });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test -- compact-day`
Expected: FAIL.

- [ ] **Step 3: Implement `compactDay`.** Wrap the provider call in `withRetry`, with `temperature: 0.2`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test -- compact-day`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: daemon `typecheck && test`.

---

### Task 10: `DayCompactor` and its triggers

**Files:**
- Create: `apps/daemon/src/thread/day-compactor.ts`
- Test: `apps/daemon/src/thread/day-compactor.test.ts`. It uses `openDb(':memory:')` and real `ThreadStore`/`ConversationStore`, with fakes for everything else.
- Modify: `apps/daemon/src/server.ts`:
  - the constructor (build the compactor)
  - `start()` (startup trigger after the gap extraction)
  - the fresh-session branch (session trigger, after the system instruction is built)
  - `stop()` (`:3241`)

**Interfaces:**
- Consumes:
  - Tasks 2, 7, 8 and 9
  - `localDayBounds`, `localDayKey`, `addDays`
  - `memoryRetryDelayMs`
- Produces:

```ts
export type CompactionTrigger = 'startup' | 'session' | 'midnight' | 'retry';
export interface DayCompactorDeps {
  thread: ThreadStore;
  memories: { list(): MemoryEntry[]; updateStatus(id: string, s: MemoryEntry['status']): boolean; deleteMemory(id: string): boolean; updateContent(id: string, c: string, e?: Float32Array | null): boolean };
  compact: (input: CompactDayInput) => Promise<CompactDayResult>;
  embed: (text: string) => Promise<Float32Array | null>;
  readState: () => { text?: string; updatedAt?: number };
  writeState: (md: string) => void;
  enqueue: (job: () => Promise<void>) => Promise<void>; // the daemon's serial memoryQueue
  canCall: () => boolean;      // keys configured
  coolingDown: () => boolean;  // keyPool.isExhausted(modelGroups().text)
  scheduleRetry: (key: string, rerun: () => void) => void;
  clearRetry: (key: string) => void;
  record: (e: { kind: 'system' | 'error'; status: 'ok' | 'info' | 'failed'; title: string; detail?: string }) => void;
  onChanged: () => void;
  now?: () => number; timeZone?: string;
}
export class DayCompactor {
  constructor(deps: DayCompactorDeps);
  run(trigger: CompactionTrigger): void;     // plans, then enqueues ONE day; each finished day enqueues the next
  startMidnightTimer(): void;                // setTimeout(msUntilNextLocalMidnight) → run('midnight'), re-armed
  stop(): void;
}
```

**Per-day job:**
1. Re-read the stats.
2. If the day has no user/assistant messages: write `putDaySummary({ summary: '', source: 'compaction' })`, `archiveDay`, and make no call.
3. Otherwise build the input:
   - `memoriesOfferedFor(..., localDayBounds(day).endMs)`
   - `previousSummary`: the day summary of `addDays(day, -1)`
   - the day's session summaries
4. `compact`.
5. On `busy`: `scheduleRetry('compact:'+day, () => this.run('retry'))`. Not counted against the budget.
6. On `quota`: record info once per local day. Counted. Stop the run.
7. On `ok`:
   - count the call
   - `putDaySummary({ source: 'compaction', recompact: false, messageCount })`
   - `archiveDay`
   - `applyMemoryUpdates`. `ops.update` embeds the new content, then calls `updateContent`.
   - `writeState` only if `shouldApplyState`
   - record: `title: n > 0 ? \`memory · tidied ${n} stale item${n === 1 ? '' : 's'}\` : 'memory · day summarized'`, `detail: dayLabel + counts`
   - `onChanged()`
   - `clearRetry`
8. Enqueue the next planned day.

`run()` while a run is in flight sets a `rerun` flag instead of starting a second chain.

- [ ] **Step 1: Write the failing tests**

```ts
it('summarizes an old day, archives it, tidies memory, and logs it', async () => {
  seed(D12, 4); const fx = harness({ compact: ok('Built X.', [{ id: 't1', action: 'complete' }], 'NOTE') });
  await fx.runAndDrain('startup');
  expect(fx.thread.getDaySummary(D12)).toMatchObject({ summary: 'Built X.', source: 'compaction' });
  expect(fx.thread.dayStats().find((d) => d.day === D12)!.unarchived).toBe(0);
  expect(fx.memCalls).toContain('status:t1:completed');
  expect(fx.records.map((r) => r.title)).toContain('memory · tidied 1 stale item');
});
it('writes state.md only for the newest day and only if the note predates its end', async () => {
  seed(D11, 2); seed(D12, 2); const fx = harness({ compact: ok('S', [], 'NOTE'), stateUpdatedAt: localDayBounds(D12).endMs + 1 });
  await fx.runAndDrain('startup'); expect(fx.stateWrites).toEqual([]);
  const fx2 = harness({ compact: ok('S', [], 'NOTE'), stateUpdatedAt: 0 }); /* same seed */ await fx2.runAndDrain('startup');
  expect(fx2.stateWrites).toEqual(['NOTE']); // once — D11 (backlog) never wrote it
});
it('archives a dialogue-less day with no Gemini call', async () => { seedToolOnly(D12); const fx = harness(); await fx.runAndDrain('startup'); expect(fx.compactCalls).toBe(0); expect(fx.thread.getDaySummary(D12)!.summary).toBe(''); });
it('leaves a day raw and schedules a retry on 503, without spending budget', async () => {
  seed(D12, 2); const fx = harness({ compact: busy() }); await fx.runAndDrain('startup');
  expect(fx.thread.dayStats().find((d) => d.day === D12)!.unarchived).toBe(2);
  expect(fx.retries).toEqual(['compact:' + D12]); expect(fx.thread.compactionCallsUsed(TODAY)).toBe(0);
});
it('stops for the day on quota and never exceeds 5 calls', async () => { /* 8 backlog days, ok → 5 calls; quota on first → 1 call, rest untouched */ });
it('does nothing while cooling down or with no keys', async () => { /* compactCalls 0 */ });
it('lets an extraction queued mid-run go before the next day', async () => { /* enqueue order: day1, extract, day2 */ });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test -- day-compactor`
Expected: FAIL.

- [ ] **Step 3: Implement `DayCompactor`** per the interface and the job order above.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test -- day-compactor`
Expected: PASS.

- [ ] **Step 5: Wire it into `server.ts`**

- `compact` is `(i) => compactDay(provider, model, i)` from `resolveTextProvider()`.
- `enqueue` is `enqueueMemory`.
- `embed` is `pooledEmbed`.
- **Startup:** chain `compactor.run('startup')` after the gap extraction promise from Task 6, then call `compactor.startMidnightTimer()`.
- **Session start:** `compactor.run('session')` in the fresh-session branch, after `buildSystemInstruction`. It must never be awaited before connecting.
- **`stop()`:** `compactor.stop()`.

- [ ] **Step 6: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: memory-engine `build`, then daemon `typecheck && test && build`.

Manual: with a migrated DB copy, start the daemon. The Activity log shows at most 5 `memory · day summarized`/`tidied` entries. The `model_usage` rows rise by at most 5 for the text models.

---

## Phase 4 — CONVERSATION SO FAR

### Task 11: Prompt budget assembler (pure)

**Files:**
- Create: `apps/daemon/src/thread/conversation-so-far.ts`
- Test: `apps/daemon/src/thread/conversation-so-far.test.ts`

**Interfaces:**
- Consumes: `buildWorkingStateBlock` and `ago` (`system-instruction.ts:56-79`).
- Produces:

```ts
export const SUMMARY_BUDGET_CHARS = 8_000;
export const RAW_BUDGET_CHARS = 40_000;
export interface OlderDay { day: string; summary?: string; sessionSummaries: string[]; messages: StoredMessage[] }
export interface SoFarInput {
  today: string; yesterday: string;
  olderDays: OlderDay[];        // every day with messages that is not shown raw, ascending
  recent: StoredMessage[];      // unarchived user/assistant messages of yesterday + today, ascending
  workingNote?: { text?: string; updatedAt?: number };
  now: number; summaryBudget?: number; rawBudget?: number;
}
export function buildConversationSoFar(i: SoFarInput): { text: string; inContextSince: number | null };
export function dayLabel(day: string): string; // 'Oct 14'
```

**Layout:**
- The header is `--- CONVERSATION SO FAR ---` plus one line saying this is one continuous conversation across sessions, older days are summarized, and yesterday and today are word for word, so she should never ask the user to repeat any of it.
- **1. Older days.** Each is one line: `- Oct 14: <summary>`.
  - **Fallback:** a day with no day summary uses its joined session summaries, as `- Oct 14 (not yet summarized): …`. A day with neither gives no line here.
  - **Empty summaries** are skipped.
  - **Budget:** lines are kept newest-first until `summaryBudget`, then printed oldest first.
- **2. Raw recent.** Under `Yesterday` and `Today` sub-headers, as `[HH:MM] You: …` / `[HH:MM] Yuri: …`.
  - **Budget:** messages are kept newest-first until `rawBudget`.
  - **When cut:** the first line is `[… N earlier message(s) trimmed — use think to search them]`.
- **3. Raw fallback days.** Older days with no summary and no session summaries go in the leftover raw budget, newest day first, each under a `Oct 13 (not yet summarized):` sub-header.
- **4. The working note.** `buildWorkingStateBlock(text, updatedAt, now)`, appended last.
- **Return values:**
  - `text` is `''` when every part is empty.
  - `inContextSince` is the `ts` of the oldest **recent** message kept, or `null`.

- [ ] **Step 1: Write the failing tests**

```ts
it('puts dated summaries before the verbatim recent days, newest summary last', () => {
  const { text } = buildConversationSoFar(inp({ olderDays: [od('2026-10-12', 'A'), od('2026-10-13', 'B')], recent: [u(Y, 'yo'), a(T, 'hey')] }));
  expect(text.indexOf('Oct 12: A')).toBeLessThan(text.indexOf('Oct 13: B'));
  expect(text.indexOf('Oct 13: B')).toBeLessThan(text.indexOf('Yesterday'));
  expect(text).toMatch(/\[\d\d:\d\d\] You: yo/);
});
it('drops the oldest summaries past the summary budget', () => {
  const { text } = buildConversationSoFar(inp({ summaryBudget: 60, olderDays: [od('2026-10-01', 'x'.repeat(40)), od('2026-10-02', 'keep me')] }));
  expect(text).toContain('keep me'); expect(text).not.toContain('Oct 1:');
});
it('falls back to session summaries, then raw messages in the leftover raw budget', () => {
  const { text } = buildConversationSoFar(inp({ olderDays: [od('2026-10-10', undefined, ['s1', 's2']), od('2026-10-11', undefined, [], [u('2026-10-11', 'raw old')])] }));
  expect(text).toContain('Oct 10 (not yet summarized): s1 s2');
  expect(text).toContain('Oct 11 (not yet summarized):'); expect(text).toContain('raw old');
});
it('trims the oldest raw messages first and marks the cut; reports inContextSince', () => {
  const msgs = [u(T, 'first', 1), u(T, 'x'.repeat(50), 2), u(T, 'last', 3)];
  const r = buildConversationSoFar(inp({ recent: msgs, rawBudget: 80 }));
  expect(r.text).toContain('[… 1 earlier message(s) trimmed'); expect(r.text).not.toContain('first');
  expect(r.inContextSince).toBe(2);
});
it('skips empty day summaries and returns empty text when nothing exists', () => {
  expect(buildConversationSoFar(inp({ olderDays: [od('2026-10-10', '')] })).text).toBe('');
});
it('appends the working note with its age', () => { /* contains 'WHERE WE LEFT OFF (updated 3h ago)' */ });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test -- conversation-so-far`
Expected: FAIL.

- [ ] **Step 3: Implement it.** `HH:MM` comes from `new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })`. `dayLabel` uses `toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })` on `Date.parse(day + 'T00:00:00Z')`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test -- conversation-so-far`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: daemon `typecheck && test`.

---

### Task 12: Wire the block into the system instruction

**Files:**
- Modify: `apps/daemon/src/system-instruction.ts:44-53` (delete `buildRecentConversationsBlock`), `:290-345` (parts and order)
- Modify: `apps/daemon/src/system-instruction.test.ts:189-252` (drop the old block's tests and update the order test)
- Modify: `apps/daemon/src/server.ts:1536-1545` and `:1572-1589`
- Modify: `packages/memory-engine/src/conversation-store.ts` and `index.ts` (delete `getRecentSummaries` and the `ConversationSummary` export), and `memory-db.test.ts:72` (its test)

**Interfaces:**
- Consumes: `buildConversationSoFar` (Task 11), `ThreadStore.dayStats/dayMessages/listDaySummaries/sessionSummariesFor` (Task 2).
- Produces:
  - `SystemInstructionParts.conversationSoFar?: string` replaces `recentConversations` and `workingState`. It sits where `workingState` sat: after the user profile, before the active project.
  - `DaemonServer`:
    - `private conversationSoFar(): { text: string; inContextSince: number | null }`
    - `private recallFloorTs: number`: set at a fresh session to `inContextSince ?? Date.now()`. Task 17 consumes it.

- [ ] **Step 1: Write the failing test** (`system-instruction.test.ts`)

```ts
it('places CONVERSATION SO FAR after the user profile and before the active project', () => {
  const out = buildSystemInstruction({ basePrompt: 'B', userProfile: 'U', conversationSoFar: '--- CONVERSATION SO FAR ---\nx', activeProject: 'P', activeMemory: 'M' });
  expect(out.indexOf('USER PROFILE')).toBeLessThan(out.indexOf('CONVERSATION SO FAR'));
  expect(out.indexOf('CONVERSATION SO FAR')).toBeLessThan(out.indexOf('P'));
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @yuri/daemon test -- system-instruction`
Expected: FAIL, because `conversationSoFar` is not an accepted key.

- [ ] **Step 3: Implement it**

- **`system-instruction.ts`:** replace the two parts with `conversationSoFar`.
- **`conversationSoFar()` in `server.ts`:**
  - `today = localDayKey(now)` and `yesterday = addDays(today, -1)`.
  - `recent` is the unarchived messages of `yesterday` and `today` from `dayMessages`.
  - `olderDays` is every `dayStats` day before today that is not in `recent`, i.e. older than yesterday, or a yesterday with `unarchived === 0`. Each gets its day summary and its session summaries.
  - `messages` are fetched **only** for days with neither a day summary nor session summaries.
  - The working note comes from `readWorkingState()`.
- **Removals:** `buildRecentConversationsBlock`, `getRecentSummaries` and the old `workingState` variable.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/memory-engine build && pnpm --filter @yuri/daemon test`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: memory-engine `typecheck && test && build`, then daemon `typecheck && test && build`.

Manual:
1. Talk about a topic, then restart the daemon and reconnect. The log line `System instruction assembled (N chars…)` grows by roughly the transcript length.
2. Ask "what were we just talking about?". She continues the topic.

---

## Phase 5 — Chat view: one thread with day cards

### Task 13: `get_thread` and `get_day_archive` on the daemon

**Files:**
- Modify: `packages/memory-engine/src/thread-store.ts` (add `threadPage`)
- Modify: `packages/memory-engine/src/thread-store.test.ts`
- Modify: `apps/daemon/src/server.ts:2341-2355` (replace `get_conversations`)

**Interfaces:**
- Consumes: Task 2's `ThreadStore`.
- Produces:
  - `ThreadStore.threadPage(o: { before?: string; limit: number; recentDays: [string, string] }): ThreadPage`
    - `ThreadPage { days: ThreadDay[]; messages: StoredMessage[]; hasMore: boolean }`
    - `ThreadDay { day: string; summary?: string; messageCount: number; archived: boolean }`
  - **WS, daemon side:**
    - `get_thread { before?: string; limit?: number }` → `thread { days, messages: Array<{ id, role, content, ts, day }>, hasMore, today, yesterday, before? }`
    - `get_day_archive { day }` → `day_archive { day, messages }`

**`threadPage` rules:**
- `days` holds up to `limit` distinct days (from messages ∪ day summaries) that are strictly before `before` when it is given. The newest ones are chosen, then returned ascending.
- **Per day:**
  - `summary` is the day summary text, or the joined session summaries, or absent.
  - `archived` is true when a `day_summaries` row exists.
  - `messageCount` counts user/assistant rows.
- `messages` are the user/assistant messages of the `recentDays` that fall inside the page, regardless of `archived`.
- `hasMore` is true when an older day exists.

**Daemon side:**
- `limit` defaults to 14 and is clamped to 1–60.
- `get_day_archive` validates `day` against `/^\d{4}-\d{2}-\d{2}$/`. A bad `day` gets `{ type: 'error', message: 'Bad day' }`.
- Both handlers filter to user/assistant messages and send only `{ id, role, content, ts, day }`.

- [ ] **Step 1: Write the failing tests** (`thread-store.test.ts`)

```ts
it('pages days newest-first, returned oldest-first, with recent messages and hasMore', () => {
  // days D1..D5 with messages, D2 has a day summary, D4 has only a session summary; recent = [D4, D5]
  const p = thread.threadPage({ limit: 3, recentDays: [D4, D5] });
  expect(p.days.map((d) => d.day)).toEqual([D3, D4, D5]);
  expect(p.days.find((d) => d.day === D4)).toMatchObject({ summary: 'sess', archived: false });
  expect(new Set(p.messages.map((m) => m.day))).toEqual(new Set([D4, D5]));
  expect(p.hasMore).toBe(true);
  const older = thread.threadPage({ before: D3, limit: 3, recentDays: [D4, D5] });
  expect(older.days.map((d) => d.day)).toEqual([D1, D2]); expect(older.messages).toEqual([]); expect(older.hasMore).toBe(false);
  expect(older.days[1]).toMatchObject({ summary: 'day sum', archived: true });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @yuri/memory-engine test -- thread-store`
Expected: FAIL.

- [ ] **Step 3: Implement `threadPage` and the two `handleMessage` cases.** Delete `case 'get_conversations'`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/memory-engine test && pnpm --filter @yuri/memory-engine build && pnpm --filter @yuri/daemon typecheck`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: memory-engine `typecheck && test && build`, then daemon `typecheck && test && build`.

---

### Task 14: Renderer thread model and socket handling

**Files:**
- Create: `apps/desktop-ui/src/renderer/lib/thread.ts`
- Test: `apps/desktop-ui/src/renderer/lib/thread.test.ts`
- Rewrite: `apps/desktop-ui/src/renderer/stores/chat-history.ts`
- Test: `apps/desktop-ui/src/renderer/stores/chat-history.test.ts`
- Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts:18`, `:501-503`

**Interfaces:**
- Consumes: the WS shapes from Task 13.
- Produces:

```ts
// lib/thread.ts
export interface ThreadDay { day: string; summary?: string; messageCount: number; archived: boolean }
export interface ThreadMessage { id: string; role: 'user' | 'assistant'; content: string; ts: number; day: string }
export type ThreadItem =
  | { kind: 'card'; day: string; label: string; summary?: string; messageCount: number }
  | { kind: 'divider'; day: string; label: 'Yesterday' | 'Today' }
  | { kind: 'message'; message: ThreadMessage };
export function dayLabel(day: string): string; // 'Oct 14'
export function buildThreadItems(days: ThreadDay[], messages: ThreadMessage[], today: string, yesterday: string): ThreadItem[];
export function mergeThreadPage(prev: { days: ThreadDay[]; messages: ThreadMessage[] }, page: { days: ThreadDay[]; messages: ThreadMessage[] }, mode: 'replace' | 'prepend'): { days: ThreadDay[]; messages: ThreadMessage[] };

// stores/chat-history.ts
export const useChatHistoryStore: UseBoundStore<{
  days: ThreadDay[]; messages: ThreadMessage[]; hasMore: boolean; loaded: boolean; loadingOlder: boolean;
  today?: string; yesterday?: string; archives: Record<string, ThreadMessage[] | 'loading'>;
  applyThread(p: { days: ThreadDay[]; messages: ThreadMessage[]; hasMore: boolean; today: string; yesterday: string; before?: string }): void; // before → prepend
  requestOlder(): void;           // sets loadingOlder
  markArchiveLoading(day: string): void;
  applyArchive(day: string, messages: ThreadMessage[]): void;
  collapse(day: string): void;    // drops archives[day]
}>;
```

**Rules:**
- `buildThreadItems`:
  - Days older than yesterday become cards.
  - Yesterday and today each become a divider followed by their messages in `ts` order.
  - A divider is emitted only when that day has messages.
- `mergeThreadPage` de-duplicates by `day` and by message `id`, and keeps days ascending.

- [ ] **Step 1: Write the failing tests**

```ts
it('cards for older days, dividers + messages for yesterday and today', () => {
  const items = buildThreadItems([d('2026-10-13', 'Built X'), d(Y), d(T)], [m('1', Y), m('2', T)], T, Y);
  expect(items.map((i) => i.kind)).toEqual(['card', 'divider', 'message', 'divider', 'message']);
  expect(items[0]).toMatchObject({ label: 'Oct 13', summary: 'Built X' });
  expect(items[1]).toMatchObject({ label: 'Yesterday' });
});
it('omits a divider for a recent day with no messages', () => { expect(buildThreadItems([d(T)], [], T, Y)).toEqual([]); });
it('prepends an older page without duplicating days or messages', () => {
  const out = mergeThreadPage({ days: [d('2026-10-13')], messages: [m('1', Y)] }, { days: [d('2026-10-12'), d('2026-10-13')], messages: [] }, 'prepend');
  expect(out.days.map((x) => x.day)).toEqual(['2026-10-12', '2026-10-13']); expect(out.messages).toHaveLength(1);
});
// chat-history.test.ts
it('replaces on a first page, prepends when before is set, and tracks archives', () => {
  const s = useChatHistoryStore.getState(); s.applyThread(page({ days: [d(T)] }));
  s.applyThread(page({ days: [d('2026-10-01')], before: T, hasMore: false }));
  expect(useChatHistoryStore.getState().days.map((x) => x.day)).toEqual(['2026-10-01', T]);
  s.markArchiveLoading('2026-10-01'); expect(useChatHistoryStore.getState().archives['2026-10-01']).toBe('loading');
  s.applyArchive('2026-10-01', [m('9', '2026-10-01')]); s.collapse('2026-10-01');
  expect(useChatHistoryStore.getState().archives['2026-10-01']).toBeUndefined();
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/desktop-ui test -- thread chat-history`
Expected: FAIL.

- [ ] **Step 3: Implement `lib/thread.ts` and the store.** In `useDaemonSocket.ts`, replace `case 'conversations'` with:
  - `case 'thread'` → `applyThread(payload)`
  - `case 'day_archive'` → `applyArchive(payload.day, payload.messages ?? [])`

  `dayLabel` is the same formula as Task 11.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/desktop-ui test`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: `pnpm --filter @yuri/desktop-ui test`. Typecheck runs in Task 15, because `ChatView.tsx` still imports the old `ChatSession` type until then. Tasks 14 and 15 ship together.

---

### Task 15: `ChatView` thread UI

**Files:**
- Rewrite: `apps/desktop-ui/src/renderer/components/views/ChatView.tsx`
- Modify: `apps/desktop-ui/src/renderer/components/shell/Stage.tsx:48`, `:92`
- Modify: `apps/desktop-ui/src/renderer/components/Dashboard.tsx:237` (remove `onRequestConversations`)
- Modify: `apps/desktop-ui/src/renderer/styles/views.css` (add `.daycard` and `.daydiv`, reusing `.tx`/`.tx-turn` for messages and the existing tokens only)

**Interfaces:**
- Consumes: `useChatHistoryStore` and `buildThreadItems` (Task 14), and Stage's existing `onSend`.
- Produces: `export default function ChatView({ send }: { send: (msg: Record<string, unknown>) => void })`. Stage renders `<ChatView send={props.onSend} />`.

**Behaviour:**
- **On mount, and whenever the link comes up:** `send({ type: 'get_thread', limit: 14 })`. Keep the existing `linkUp` effect and its comment about not depending on the callback.
- **Day cards:**
  - Each is a `<button aria-expanded>` showing the date label, the summary (or `Not summarized yet`) and `N messages`.
  - A click on a collapsed card calls `markArchiveLoading(day)` then `send({ type: 'get_day_archive', day })`. The card shows `Loading…` until the archive arrives, then its messages appear in place.
  - A click on an expanded card calls `collapse(day)`.
- **Scrolling:**
  - A top sentinel watched by an `IntersectionObserver` (with `root` = the closest `.vpanel`) calls `requestOlder()` + `send({ type: 'get_thread', before: days[0].day, limit: 14 })` when `hasMore && !loadingOlder`.
  - Before a prepend, keep the scroll position with `useLayoutEffect`: record `scrollHeight` and restore `scrollTop += newHeight - oldHeight`.
  - On first load, scroll to the bottom (newest).
- **Copy:**
  - The title stays `Conversations`.
  - The sub-line becomes `One conversation with Yuri, kept locally.`
  - The empty state stays as it is.

- [ ] **Step 1: Implement the view and the prop changes.** The logic under test is the pure model in Task 14. This step is UI wiring.

- [ ] **Step 2: Run the typecheck, tests and build**

Run: `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui build`
Expected: all PASS, with no reference to `get_conversations` left. Confirm with `grep -rn "get_conversations\|onRequestConversations" apps/` → no output.

- [ ] **Step 3: Manual check in the running app** (`pnpm dev`):
  1. The Chat view shows older days as cards and yesterday/today under dividers.
  2. Expanding a card shows its messages, and a second click collapses it.
  3. Scrolling to the top loads earlier cards with no jump.

- [ ] **Step 4: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

---

## Phase 6 — Graph day nodes and recall

### Task 16: Day nodes in the memory graph

**Files:**
- Modify: `apps/daemon/src/memory-graph/graph.ts:15-29` (sources), `:84-90` (conversation nodes)
- Modify: `apps/daemon/src/memory-graph/node-markdown.ts:3-21`
- Modify: `apps/daemon/src/memory-graph/graph.test.ts:20-30`, `apps/daemon/src/memory-graph/node-markdown.test.ts:12-22`
- Modify: `apps/daemon/src/server.ts:480-495` (`buildGraphPayload`), `:532-535` (`memoryNodeMessage`)
- Modify: `packages/memory-engine/src/conversation-store.ts` and `index.ts`: delete `listConversations`, `conversationPersons` and `ConversationMeta`, whose last callers this task removes. Also remove the `listConversations` use in `memory-db.test.ts`, if there is one.

**Interfaces:**
- Consumes:
  - `ThreadStore.listDaySummaries/dayPersons/dayMessages`
  - `VaultIndex.dayProjects`
  - `dayLabel` (Task 11)
- Produces:
  - `GraphSources` drops `conversations`, `conversationProjects` and `conversationPersons`, and gains:
    - `days: Array<{ day: string; summary: string }>`: compacted or migrated days with a non-empty summary
    - `recent: { updatedAt: number } | null`: present when yesterday or today has unarchived messages
    - `recentDays: string[]`
    - `dayProjects: Array<{ day: string; projectSlug: string }>`
    - `dayPersons: Array<{ day: string; personId: string }>`
  - Node ids:
    - `day:<YYYY-MM-DD>`, with label `dayLabel(day)`, `type: 'conversation'`, and `updatedAt` = that day's `startMs`
    - `day:recent`, with label `Recent`. Links from a `recentDays` day attach to `day:recent`.
  - `NodeKind` replaces `'conv'` with `'day'`.
  - `dayMarkdown(day: string, summary: string | null, messages: StoredMessage[]): string`:
    - `## Oct 14` heading
    - a summary section (`_Not summarized yet._` when the summary is empty)
    - `## Last messages`, up to 20, only when `messages` is non-empty
  - `memoryNodeMessage` for `day:recent` uses `dayMarkdown('Recent', null, last 20 recent messages)`.
  - `conversationMarkdown` is deleted.

- [ ] **Step 1: Write the failing tests**

```ts
it('makes a node per summarized day plus one Recent node, linked to projects and people', () => {
  const g = buildMemoryGraph({ ...base(), days: [{ day: '2026-10-14', summary: 'Built the 3D graph' }], recent: { updatedAt: now }, recentDays: ['2026-10-15', '2026-10-16'],
    dayProjects: [{ day: '2026-10-14', projectSlug: 'app' }, { day: '2026-10-16', projectSlug: 'app' }], dayPersons: [{ day: '2026-10-16', personId: 'p1' }] });
  expect(g.nodes.find((n) => n.id === 'day:2026-10-14')).toMatchObject({ label: 'Oct 14', type: 'conversation' });
  expect(g.nodes.find((n) => n.id === 'day:recent')?.label).toBe('Recent');
  expect(g.links).toContainEqual({ source: 'day:2026-10-14', target: 'project:app', kind: 'about' });
  expect(g.links).toContainEqual({ source: 'day:recent', target: 'person:p1', kind: 'about' });
});
it('parses day node ids and renders day markdown', () => {
  expect(parseNodeId('day:2026-10-14')).toEqual({ kind: 'day', ref: '2026-10-14' });
  expect(parseNodeId('conv:x')).toBeNull();
  expect(dayMarkdown('2026-10-14', 'Built X', [])).toContain('## Oct 14');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test -- memory-graph`
Expected: FAIL.

- [ ] **Step 3: Implement the graph and markdown changes, and the server wiring.** Run `tsc` to find every remaining `conversations`/`conv:` reference and remove it.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: memory-engine `typecheck && test && build`, then daemon `typecheck && test && build`, then `pnpm --filter @yuri/desktop-ui typecheck`.

Manual: open Memory and see `Oct 14`-style nodes and one `Recent` node. Clicking one shows its summary.

---

### Task 17: Recall skips only what is already in her context

**Files:**
- Modify: `apps/daemon/src/brain/proactive-recall.ts:24-50`
- Modify: `apps/daemon/src/brain/proactive-recall.test.ts:23-50`
- Modify: `apps/daemon/src/server.ts:3010-3030` (`proactiveRecall`)

**Interfaces:**
- Consumes: `DaemonServer.recallFloorTs` (Task 12).
- Produces: `selectRecall(opts: { keyword: StoredMessage[]; semantic: SemanticHit[]; inContextSince: number; alreadyShared: Set<string>; now?: number }): StoredMessage[]`. A message is eligible only when `m.ts < inContextSince`. This replaces the `currentConversationId` check.

`gatherContext` in `brain/recall.ts` is unchanged: it already searches every message, archived included.

- [ ] **Step 1: Write the failing tests** (update `base` to `{ inContextSince: now - 86_400_000, … }`)

```ts
it('recalls archived old messages but never ones already in the prompt', () => {
  const old = msg('o', 'main', 'we decided to keep SQLite over Postgres for the memory engine', 3);
  const inPrompt = msg('p', 'main', 'we decided to keep SQLite over Postgres for the memory engine', 0.5);
  const out = selectRecall({ ...base, keyword: [old, inPrompt], semantic: [{ message: old, score: 0.9 }, { message: inPrompt, score: 0.9 }] });
  expect(out.map((m) => m.id)).toEqual(['o']);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @yuri/daemon test -- proactive-recall`
Expected: FAIL, `inContextSince` is ignored.

- [ ] **Step 3: Implement it.** `proactiveRecall` passes `inContextSince: this.recallFloorTs`, and drops its `convId` parameter and the call-site argument at `:2995`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @yuri/daemon test`
Expected: PASS.

- [ ] **Step 5: Checkpoint:** run the task's verification; do not commit unless the maintainer asks.

Run: daemon `typecheck && test && build`.

---

## Phase 7 — Docs and verification

### Task 18: CLAUDE.md and end-to-end verification

**Files:**
- Modify: `CLAUDE.md`:
  - **§3 table:** add rows for `thread/day-compactor.ts`, `thread/conversation-so-far.ts`, `memory-engine thread-store.ts / thread-migration.ts` and `day-key.ts`.
  - **§4:** add `thread`/`day_archive` to the inbound list, and `get_thread`/`get_day_archive` to the renderer → daemon list. Remove `conversations`.
  - **§6:** a bullet saying compaction is ≤ 1 call per day, capped at 5/day across all reasons, skipped while cooling down, with session extraction first.
  - **§9:** a bullet covering the one `main` conversation, the `day`/`archived` columns (archive = not fed live, never deleted), the `kv` watermark `memory_extracted_until`, and that the migration is guarded by kv `thread_migrated`.

  Two to four lines each, in the file's existing style.

- [ ] **Step 1: Edit `CLAUDE.md`** as listed.

- [ ] **Step 2: Run the full verification**

Run: `pnpm typecheck && pnpm -r test && pnpm build`
Expected: every package PASS. Paste the summary lines.

Then a daemon smoke test against a **copy** of the real data:

```bash
rm -rf /tmp/yuri-home && mkdir -p /tmp/yuri-home/.yuri
cp ~/.yuri/yuri.db* ~/.yuri/config.json /tmp/yuri-home/.yuri/
HOME=/tmp/yuri-home pnpm --filter @yuri/daemon start
```

The first start logs `memory · history merged`. A second start does not. The daemon runs without errors. Note that the config is copied, so the copy uses the same keys and quota as the real app.

- [ ] **Step 3: Manual checks in the running app** (spec "Testing → Manual"). Record pass or fail for each:
  1. Restart mid-topic, and she continues the topic.
  2. The next day, yesterday is still verbatim. To test this, set the machine date forward, or seed messages with yesterday's `ts`.
  3. Two days later, yesterday is a summary card and a task the conversation closed is `completed`. The Activity log shows `memory · tidied …`.
  4. Chat shows the cards, and expanding one works.
  5. After migration, past days are cards, and the Usage view shows no more than 5 extra text-model requests that day.

- [ ] **Step 4: Checkpoint:** run the task's verification; do not commit unless the maintainer asks. Report any manual check that could not be run, and say so plainly.
