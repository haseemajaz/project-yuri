# Longer memory, Activity history and a glowing graph: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:**
- The Activity log survives restarts for 7 days, and its view can page, filter and search.
- Her prompt reaches back months through weekly and monthly summaries written by her opencode thinker.
- The memory graph's nodes become glow sprites.

**Architecture:** three independent pieces (§1, §2 and §3 of the spec), each ending in a reviewable
deliverable.
- **Persistence and new data:** live in `packages/memory-engine` stores, which are synchronous.
- **Daemon:** owns write-through, pruning, the roll-up scheduler and the block assembly.
- **Renderer:** gets a new `get_activity_page` / `activity_page` pair, plus a sprite renderer in
  `MemoryGraphCanvas`.

**Tech stack:**
- TypeScript, vitest.
- better-sqlite3, through `getDb()` and `migrate()` in `packages/memory-engine/src/db.ts`.
- Zustand (renderer stores).
- three.js through 3d-force-graph.

**Spec:** `docs/superpowers/specs/2026-10-24-memory-reach-activity-history-design.md`. Read it with this plan.

## Global constraints

**From the spec (exact values):**
- Activity history is kept for **7 days**.
- Snapshot on join: the **newest 200**.
- Page `limit`: default **100**, clamped to **200**.
- Order: `ts DESC, id DESC`. Search: case-insensitive `LIKE` on `title`/`detail`, with `%` and `_` escaped.
- An interrupted entry gets the detail **"Yuri restarted before this finished"**.
- Prune at startup and **once an hour**.
- Roll-ups:
  - at most **3 a day**, at most **1 at a time**, each capped at **90 s**;
  - never started while a think, job or routine run is in flight;
  - a period that fails **3 times in a row** is skipped for a day;
  - newest ready period first;
  - checked at startup and **hourly**.
- Summary length: a week **≤ 600** characters, a month **≤ 800**, cut at a sentence boundary.
- Budget: `SUMMARY_BUDGET_CHARS` stays **8,000**, split into roughly **4,000** daily, **2,500** weekly and
  **1,500** monthly. Unused budget passes to the next coarser share.
- Weeks are ISO Monday–Sunday in the Mac's current zone. Period keys look like `2026-W42` / `2026-09`.
- Line labels: `- Week of Oct 13–19:` and `- September 2026:`.

**From CLAUDE.md:**
- No Gemini `generateContent` calls (§6).
- New message types are handled on both sides (§4).
- Use `CREATE TABLE IF NOT EXISTS` and `addColumnIfMissing` (§9).
- Rebuild `packages/memory-engine` after editing it.
- Design tokens only (no hex colours).
- **Don't commit or push** (the maintainer commits): every task ends by leaving its changes uncommitted for
  the reviewer.
- **Verify per task:** typecheck → test for each affected package. Run a full `pnpm build` at the end.

## Review focus

1. **Refs are reused.** `ActivityLog.update()` matches by `refId` (`tests-${path}`, `perm-${id}`), not by
   `id`. Write-through must upsert the row with the **event's `id`**, never a new row per update. *(Test in
   Task 2.)*
2. **The DB is unavailable or throws** (locked, disk full, a test without a DB). The live ring keeps working,
   and the error is logged at most once a minute, never as an activity entry. *(Test in Task 2.)*
3. **A day summary is rewritten after its week was rolled** (`recompact`). The week must be re-rolled, not
   left stale. *(Test in Task 5.)*
4. **The thinker's answer is an apology, empty, or longer than the cap.** `summarise()` must fail on
   anything but a real summary, and cut long text at a sentence boundary. *(Test in Task 6.)*
5. **A day falls in two periods** (a week spanning a month end). The block must show each day exactly once,
   and with no period rows it must equal today's output byte for byte. *(Test in Task 7.)*

---

## §1. Activity history

### Task 1: `ActivityStore` in memory-engine

**Files:**
- Create: `packages/memory-engine/src/activity-store.ts`
- Create: `packages/memory-engine/src/activity-store.test.ts`
- Modify: `packages/memory-engine/src/db.ts`, to add the `activity_events` table and its indexes in `migrate()`
- Modify: `packages/memory-engine/src/index.ts`, to export them

**Interfaces (produces):**
```ts
export interface StoredActivity { id: string; ts: number; kind: string; title: string; detail?: string;
  status: string; refId?: string; debug?: unknown }
export interface ActivityPageQuery { before?: { ts: number; id: string }; kinds?: string[];
  statuses?: string[]; query?: string; limit?: number }
export class ActivityStore {
  constructor(db?: DB)
  upsert(e: StoredActivity): void                       // INSERT OR REPLACE by id; debug as JSON
  newest(n: number): StoredActivity[]                   // ascending by ts (oldest first), like the ring
  page(q: ActivityPageQuery): { events: StoredActivity[]; hasMore: boolean } // ts DESC, id DESC
  pruneOlderThan(ts: number): number                    // rows deleted
  failRunning(detail: string): StoredActivity[]         // running → failed with detail; returns changed rows
}
```

- [ ] **Step 1: Write failing tests** using an in-memory DB (follow `work-log-store.test.ts`):
  - **`upsert replaces by id`:** two upserts with the same id leave one row carrying the second title.
  - **`page orders ts DESC then id DESC and pages by cursor`:** 5 rows, two with an equal `ts`; with
    `limit: 2`, pages read `[e5,e4]`, `[e3b,e3a]`, `[e1]`; `hasMore` is true, true, false.
  - **`page filters kinds and statuses`:** `{kinds:['job'], statuses:['failed']}` returns only failed jobs.
  - **`page search is case-insensitive and escapes % and _`:** `query: '50%'` matches "done 50%" and not
    "done 500"; `query: 'A_B'` matches "a_b" and not "axb".
  - **`limit defaults to 100 and clamps to 200`.**
  - **`pruneOlderThan deletes only older rows`.**
  - **`failRunning flips running rows`:** their `status` becomes `failed` and `detail` the given text; other
    rows are untouched; the changed rows are returned.
  - **`newest returns oldest-first`.**
- [ ] **Step 2: Run** `pnpm --filter @yuri/memory-engine test -- activity-store`. Expected: FAIL (the module
  doesn't exist).
- [ ] **Step 3: Implement.**
  - Table: `activity_events(id TEXT PRIMARY KEY, ts INTEGER NOT NULL, kind TEXT, title TEXT, detail TEXT,
    status TEXT, ref_id TEXT, debug_json TEXT)`.
  - Indexes: `idx_activity_ts(ts)` and `idx_activity_ref(ref_id)`.
  - `LIKE … ESCAPE '\'`, matching `title` OR `detail`.
- [ ] **Step 4: Run** the tests again, then `pnpm --filter @yuri/memory-engine build`. Expected: PASS, and
  the build succeeds.

### Task 2: Write-through, startup load and pruning in the daemon

**Files:**
- Modify: `apps/daemon/src/activity-log.ts`
- Modify: `apps/daemon/src/activity-log.test.ts` (create it if it doesn't exist)
- Modify: `apps/daemon/src/server.ts`, where the startup and timers live

**Interfaces:**
- **Consumes:** `ActivityStore` from Task 1.
- **Produces:**
  ```ts
  interface ActivityPersistence { upsert(e: ActivityEvent): void; newest(n: number): ActivityEvent[];
    pruneOlderThan(ts: number): number; failRunning(detail: string): ActivityEvent[] }
  ActivityLog.attachStore(store: ActivityPersistence, now?: () => number): void
  // attachStore prunes (now - 7d), fails running entries, then loads the newest 200 into the ring
  ActivityLog.prune(): void          // now - 7 days; called by an hourly timer
  export const ACTIVITY_KEEP_MS = 7 * 24 * 60 * 60 * 1000
  export const INTERRUPTED_DETAIL = 'Yuri restarted before this finished'
  ```

- [ ] **Step 1: Write failing tests** with a fake `ActivityPersistence`:
  - **`record writes the capped event through`:** the stored debug equals `capDebug` output.
  - **`update upserts the existing event id even when matched by refId`:** two `update(refId)` calls give one
    stored id, the original `event.id`. *(Review focus 1.)*
  - **`a throwing store never breaks record/update`:** the ring still has the event; `console.error` is
    called at most once within 60 s for repeated throws; no extra activity entry appears. *(Review focus 2.)*
  - **`attachStore loads the newest 200 and marks running entries failed`:** a stored running row comes back
    `failed` with `INTERRUPTED_DETAIL`, and `onChange` is not called during the load.
  - **`attachStore prunes older than 7 days`.**
- [ ] **Step 2: Run** `cd apps/daemon && ../../node_modules/.bin/vitest run src/activity-log.test.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement.** `record`/`update` call `store.upsert` inside try/catch, after the ring is
  updated. Wire it in `server.ts` at startup: `activityLog.attachStore(new ActivityStore())`, plus a
  `setInterval(() => activityLog.prune(), 60*60*1000)` cleared on shutdown, next to the other timers.
- [ ] **Step 4: Run** the tests and the daemon typecheck. Expected: PASS.

### Task 3: The paging contract and the Activity view

**Files:**
- Modify: `apps/daemon/src/server.ts` (`handleMessage`: `get_activity_page`)
- Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts` (`case 'activity_page'`)
- Modify: `apps/desktop-ui/src/renderer/stores/activity.ts`
- Create: `apps/desktop-ui/src/renderer/lib/activity-history.ts` (pure merge logic) and
  `apps/desktop-ui/src/renderer/lib/activity-history.test.ts`
- Modify: `apps/desktop-ui/src/renderer/components/views/ActivityView.tsx` and its existing CSS
- Modify: `CLAUDE.md` §4, to document the two messages

**Interfaces:**
- **Consumes:** `ActivityStore.page` (Task 1).
- **Produces:**
  - UI → daemon: `{type:'get_activity_page', request: ActivityPageQuery & {seq:number}}`.
  - Daemon → UI: `{type:'activity_page', events, hasMore, request}`, sent to the asking window only. The
    daemon clamps `limit` and validates `kinds`/`statuses` against the known enums, ignoring unknown values.
  - Pure helpers in `lib/activity-history.ts`:
    ```ts
    mergeOlder(current: ActivityEvent[], page: ActivityEvent[]): ActivityEvent[] // de-dupe by id, newest first
    matches(e: ActivityEvent, f: {kinds?: ActivityKind[]; statuses?: ActivityStatus[]; query?: string}): boolean
    ```

- [ ] **Step 1: Write failing tests** for the helpers:
  - **`mergeOlder appends older pages without duplicates`.**
  - **`matches applies kinds, statuses and case-insensitive query on title and detail`.**
  - **`a live event that does not match the active filter is not prepended`.**
- [ ] **Step 2: Run** `pnpm --filter @yuri/desktop-ui test -- activity-history`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Store state:** add `history: ActivityEvent[]`, `hasMore`, `loading` and `filter`, plus the actions
    `loadOlder()`, `setFilter(f)` and `applyPage(msg)`. Drop a page whose `request.seq` is not the latest.
    The existing `events` (live, capped at 200) stays as it is.
  - **View behaviour:**
    - The existing kind chips stay.
    - Add a status chip row (All, Running, Failed, OK) and a search field debounced by 250 ms.
    - With no filter: show the live events, followed by `history` as older pages load.
    - With a filter: show the matches from the server, prepended with live matches.
    - A footer reads "Loading…" or "No more"; an IntersectionObserver on it calls `loadOlder()`.
  - Reuse the existing classes and tokens.
- [ ] **Step 4: Run** the tests and `pnpm --filter @yuri/desktop-ui typecheck`. Expected: PASS.

---

## §2. Weekly and monthly roll-ups

### Task 4: `PeriodStore` and the period math

**Files:**
- Create: `packages/memory-engine/src/period-store.ts`, `packages/memory-engine/src/period-store.test.ts`
- Modify: `packages/memory-engine/src/db.ts` (the `period_summaries` table) and `index.ts`
- Create: `apps/daemon/src/thread/periods.ts`, `apps/daemon/src/thread/periods.test.ts` (pure math)

**Interfaces (produces):**
```ts
// memory-engine
export interface PeriodSummary { period: string; kind: 'week'|'month'; startDay: string; endDay: string;
  summary: string; dayCount: number; createdAt: number; source: 'thinker' }
export class PeriodStore { constructor(db?: DB); put(p: PeriodSummary): void; get(period: string): PeriodSummary|undefined;
  list(kind?: 'week'|'month'): PeriodSummary[] }
// daemon thread/periods.ts (day keys are 'YYYY-MM-DD' local, as in memory-engine day-key.ts)
export function isoWeekOf(day: string): { period: string; startDay: string; endDay: string } // '2026-W42'
export function monthOf(day: string): { period: string; startDay: string; endDay: string }   // '2026-09'
export function periodLabel(p: { kind: 'week'|'month'; startDay: string; endDay: string }): string
// 'Week of Oct 13–19' | 'Week of Sep 29–Oct 5' | 'September 2026'
```

- [ ] **Step 1: Write failing tests:**
  - **Store:** `put replaces by period`; `list filters kind`.
  - **`isoWeekOf`:** `'2026-10-14'` → `{period:'2026-W42', startDay:'2026-10-12', endDay:'2026-10-18'}`.
  - **`isoWeekOf` at a year end:** `'2027-01-01'` → `'2026-W53'`; `'2026-12-28'` → `'2026-W53'`.
  - **`monthOf`:** `'2026-09-30'` → `{period:'2026-09', startDay:'2026-09-01', endDay:'2026-09-30'}`.
  - **`periodLabel`:** `'Week of Oct 12–18'`, the cross-month `'Week of Sep 28–Oct 4'`, and
    `'September 2026'`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Build the `period_summaries` columns exactly as the spec lists them. Then build
  `packages/memory-engine`.
- [ ] **Step 4: Run them.** Expected: PASS.

### Task 5: Which periods are ready

**Files:**
- Modify: `apps/daemon/src/thread/periods.ts`
- Modify: `apps/daemon/src/thread/periods.test.ts`

**Interfaces (produces):**
```ts
export interface DayInfo { day: string; hasDialogue: boolean; summary?: string; summarizedAt?: number }
export interface ReadyPeriod { period: string; kind: 'week'|'month'; startDay: string; endDay: string;
  days: { day: string; summary: string }[]; reason: 'new'|'stale' }
export function readyPeriods(days: DayInfo[], existing: PeriodSummary[], today: string): ReadyPeriod[]
// newest first; a week once its endDay < today, a month once its endDay < today; every dialogue day in it
// has a non-empty summary; no row for a period with no dialogue days; 'stale' when any day's
// summarizedAt > existing.createdAt
```

- [ ] **Step 1: Write failing tests:**
  - **`a week is ready only after it ends`:** the current week is not ready; last week is.
  - **`a dialogue day without a summary holds its week back`.**
  - **`a week with no dialogue days yields nothing`.**
  - **`a month is ready after it ends, from its day summaries`:** `days` holds that month's day summaries.
  - **`a rewritten day summary makes its rolled week stale`.** *(Review focus 3.)*
  - **`results are newest first`.**
- [ ] **Step 2 → 4:** run (FAIL), implement, run (PASS). `summarizedAt` comes from
  `day_summaries.compacted_at`.

### Task 6: A summary session that cannot use tools, and the roller

**Files:**
- Modify: `apps/daemon/src/brain/permission-profiles.ts`, adding a `summary` profile that denies
  everything (`* * deny`, with no `YURI_MCP_ALLOW`), and its test
- Modify: `apps/daemon/src/brain/opencode-brain.ts`: `SessionKind` gains `'summary'`, plus a new
  `summarise(...)` method
- Modify: `apps/daemon/src/connectors/plugin-routes.ts`: `brief` returns `''` for a session whose
  `metadata.yuri.kind` is `'summary'` (look it up the way `sessionWorkers` does), and its test
- Create: `apps/daemon/src/thread/period-roller.ts`, `apps/daemon/src/thread/period-roller.test.ts`
- Modify: `apps/daemon/src/server.ts`, to start the roller after the thinker warms, with an hourly timer and
  shutdown

**Interfaces:**
```ts
// opencode-brain.ts
async summarise(text: string, maxChars: number, opts?: { timeoutMs?: number }): Promise<string>
// kind 'summary', profile 'summary', archived after; THROWS on timeout, server unavailable, error, or an
// empty answer — never returns consult's apology strings. timeoutMs defaults to 90_000.

// period-roller.ts
export const ROLLUP_DAILY_CAP = 3, ROLLUP_TIMEOUT_MS = 90_000, ROLLUP_FAIL_SKIP = 3
export const WEEK_MAX_CHARS = 600, MONTH_MAX_CHARS = 800
export function cutAtSentence(s: string, max: number): string
export interface RollerDeps { now(): number; today(): string; days(): DayInfo[]; existing(): PeriodSummary[];
  put(p: PeriodSummary): void; summarise(text: string, max: number): Promise<string>;
  thinkerReady(): boolean; brainBusy(): boolean; record(a: {title: string; status: 'running'|'ok'|'failed'; detail?: string; refId: string}): void }
export class PeriodRoller { constructor(deps: RollerDeps); tick(): Promise<void> }
// tick: if !thinkerReady() or brainBusy() → return; pick the first readyPeriods() not skipped today and
// under ROLLUP_DAILY_CAP; run ONE; record in Activity (kind 'think', title `Summarising week 2026-W42` /
// `Summarising month 2026-09`); a failure counts toward ROLLUP_FAIL_SKIP (in memory; reset next day)
```
- **`brainBusy()` in `server.ts`:** `inflightThinks.size > 0`, or any job-manager job running (this covers
  routine runs, which are jobs).
- **The prompt text** (exact):
  > Summarise these day summaries into one paragraph of at most {N} characters. Keep names, decisions, open
  > threads and dates. Use only what is written here.

  Each day follows on its own line as `{dayLabel}: {summary}`.

- [ ] **Step 1: Write failing tests:**
  - **`summary profile denies every action`:** the rules contain only `{action:'*',resource:'*',effect:'deny'}`.
  - **`brief is empty for a summary session`.**
  - **`summarise throws on empty answer and on timeout`** (fake client). *(Review focus 4.)*
  - **`cutAtSentence`:** cuts at the last `. `/`! `/`? ` before the max; with no boundary, hard-cuts and adds
    `…`; short text is left unchanged.
  - **`tick does nothing while thinker not ready or brain busy`.**
  - **`tick rolls the newest ready period once and stores it`:** `put` receives `source:'thinker'`, the cut
    summary and `dayCount`.
  - **`daily cap of 3`:** a fourth ready period waits for the next day.
  - **`3 failures skip a period for the day`:** the next ready period is tried instead.
  - **`a stale week is re-rolled`.**
- [ ] **Step 2 → 4:** run (FAIL), implement, run (PASS), and run the daemon typecheck.

### Task 7: The CONVERSATION SO FAR block covers periods

**Files:**
- Create: `apps/daemon/src/thread/summary-coverage.ts`, `apps/daemon/src/thread/summary-coverage.test.ts`
- Modify: `apps/daemon/src/thread/conversation-so-far.ts`: `SoFarInput` gains
  `periods?: PeriodSummary[]`; `buildConversationSoFar` uses the coverage lines in place of the plain
  summary lines when periods are given; `loadOlderDays` keeps reading day summaries (no session summaries
  or raw rows) past the daily share, so coverage can see the older days. It still stops at the raw-day limit.
- Modify: the daemon call site that builds the block, to pass `new PeriodStore().list()`
- Modify: `CLAUDE.md` §9 ("One continuous conversation"), to describe the period lines, the shares and the
  new tables

**Interfaces:**
```ts
export const DAILY_SHARE = 4000, WEEKLY_SHARE = 2500, MONTHLY_SHARE = 1500 // sum = SUMMARY_BUDGET_CHARS
export function coverageLines(olderDays: OlderDay[], periods: PeriodSummary[], budget?: number): string[]
// oldest-first lines. Walk newest first: day lines while DAILY_SHARE lasts (a week partly inside keeps its
// remaining day lines); then week lines for completed weeks while WEEKLY_SHARE (+ unused daily) lasts — a
// week without a row falls back to its day lines from this share; then month lines while MONTHLY_SHARE
// (+ unused) lasts — a month without a row falls back to week lines, then day lines. Each day appears once.
```

- [ ] **Step 1: Write failing tests:**
  - **`no periods → identical to today`:** `buildConversationSoFar` output with `periods: []` equals the
    current output for the same input. Reuse the existing fixtures in `conversation-so-far.test.ts`.
    *(Review focus 5.)*
  - **`each day is shown once when a week spans a month end`.** *(Review focus 5.)*
  - **`day lines fill the daily share, then weeks, then months`:** use 200 days of 670-char summaries plus
    rows for every week and month; the result reaches the oldest month and stays within 8,000 characters.
  - **`a missing week falls back to its day lines from the weekly share`.**
  - **`unused daily share passes to weeks`.**
  - **`labels`:** `- Week of Oct 12–18: …` and `- September 2026: …`.
- [ ] **Step 2 → 4:** run (FAIL), implement, run (PASS), and run all thread tests plus the daemon typecheck.

---

## §3. Glow sprites

### Task 8: Sprite nodes in `MemoryGraphCanvas`

**Files:**
- Create: `apps/desktop-ui/src/renderer/lib/glow-sprite.ts`, `apps/desktop-ui/src/renderer/lib/glow-sprite.test.ts`
- Modify: `apps/desktop-ui/src/renderer/components/views/MemoryGraphCanvas.tsx`, to add the
  `nodeThreeObject` and new props
- Modify: `apps/desktop-ui/src/renderer/components/views/MemoryView.tsx`, to pass `selectedId` and `matches`

**Interfaces:**
```ts
// glow-sprite.ts (pure parts testable without WebGL)
export function spriteScale(val: number, relSize: number): number      // diameter ≈ the old sphere's
export class GlowTextureCache { constructor(make: (color: string) => unknown);
  get(color: string): unknown /* one texture per colour, reused */; clear(): void }
export function nodeLook(i: { selected: boolean; match: boolean; dimmed: boolean }):
  { opacity: number; scaleMul: number } // selected/match brighter (opacity 1, scaleMul 1.35); dimmed 0.25
// MemoryGraphCanvas props: + selectedId?: string; matches?: Set<string>
```
- **The sprite:** a `THREE.Sprite` with a `SpriteMaterial` built from the cached `CanvasTexture`, a
  64×64 radial gradient from the token colour to transparent. Settings: `transparent: true`,
  `depthWrite: false`, `blending: AdditiveBlending`. Its scale is `spriteScale(nodeVal)`.
- **Colours:** keep the existing per-type colour accessor and its tokens; hover dimming still uses `--line2`.

- [ ] **Step 1: Write failing tests:**
  - **`the cache makes one texture per colour`:** `make` is called once for repeated `get`.
  - **`spriteScale grows with val`.**
  - **`nodeLook`:** the selected, match and dimmed values above.
- [ ] **Step 2 → 4:** run (FAIL), implement, run (PASS), and run the desktop-ui typecheck.
- [ ] **Step 5: Check by hand in the app:** the graph shows glowing nodes, hover and click still work, and
  the selected node and search matches glow brighter.

### Task 9: Whole-branch verification

- [ ] Run `pnpm build`, `pnpm typecheck`, then `pnpm test`. All must pass; report every skip.
- [ ] Hand checks in the app:
  - The Activity log is still there after a `pnpm dev` restart.
  - A job that was running before the restart shows "Yuri restarted before this finished".
  - Older pages load at the bottom of the list.
  - The status filter and search work.
  - The roll-up runs once the thinker is ready: an Activity row "Summarising week …" appears, and a
    `period_summaries` row exists.
  - The graph glows.
