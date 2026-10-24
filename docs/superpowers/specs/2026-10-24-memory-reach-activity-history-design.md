# Longer memory, Activity history, and a glowing graph: design

Date: 2026-10-24. Three independent pieces, built in this order:
1. Activity history that survives a restart.
2. Rolling old summaries up into weeks and months.
3. Glow sprites in the memory graph.

They share nothing except this document. Each one lands on its own and can be reviewed alone.

---

## 1. Activity history that survives restarts

### Why
`activityLog` (`apps/daemon/src/activity-log.ts`) is an in-memory ring of 200 entries. A daemon restart
(a crash, `pnpm dev` reloading, a quit) empties it. That is exactly when the user opens the Activity view to
see what went wrong. Entries also scroll out after 200, even on a busy afternoon.

### Goals (the user's)
- History survives restarts and is kept for **7 days**. Older entries are deleted automatically.
- The Activity view keeps everything it has today:
  - the kind filters (All, Tools, Thinking, Tasks, Problems);
  - the status tones;
  - the expandable debug panel with copy and reveal-log.
- The view also gains:
  - **loading older entries** (it opens on the newest; reaching the end loads the next page);
  - **filtering by kind and status** (for example "only failed");
  - **text search** over titles and details.

### Non-goals
- No grouping by day (the user did not pick it).
- No export.
- No history before this ships (there is nothing on disk to recover).
- The error toaster and the live feed don't change.

### Anti-goals
- Opening the app gets slower, or the join snapshot gets heavier. It stays the newest 200, as today.
- Anything new reaches disk that isn't already shown on screen.
- A store failure makes Yuri lose her live log. The in-memory ring stays the source for live updates, and
  persistence is best-effort.

### Design (my calls unless noted)
- **Store.** A new `activity_events` table in `~/.yuri/yuri.db`, with a store in `packages/memory-engine`.
  The store is synchronous and has no network dependencies (CLAUDE.md §9).
  - Columns: `id` (PK), `ts`, `kind`, `title`, `detail`, `status`, `ref_id`, `debug_json`.
  - Indexes on `ts` and on `ref_id`.
  - Created with `CREATE TABLE IF NOT EXISTS` in `migrate()`, so an existing DB just gains the table.
- **Write path.** `ActivityLog.record` and `ActivityLog.update` write through to the store, but only after
  `capDebug` has run. The stored entry is therefore byte-for-byte what the UI is sent, with the same caps.
  - `update()` upserts by id.
  - A write that throws is logged once per minute to `console.error` and otherwise ignored. It must never
    throw into the caller and never record an activity error about itself, which would loop.
- **Startup.**
  - Prune rows older than 7 days.
  - Load the newest 200 into the ring, so the join snapshot (`activity_snapshot`) shows the previous run.
  - Any loaded entry still `running` belonged to a process that is gone: mark it `failed` with the detail
    "Yuri restarted before this finished", in the store and in the ring.
- **Ongoing pruning.** Prune again once an hour.
- **Paging contract** (new; both sides, per CLAUDE.md §4).
  - UI → daemon: `get_activity_page` `{before?: {ts, id}, kinds?: ActivityKind[], statuses?: ActivityStatus[],
    query?: string, limit?: number}`. `limit` defaults to 100, and the daemon clamps it to 200.
  - Daemon → UI: `activity_page` `{events, hasMore, request}`, sent to the asking window only.
  - Ordering and cursor: entries are ordered by `ts DESC, id DESC`, and the cursor is the last entry's
    `(ts, id)`.
  - Search is a case-insensitive `LIKE` on `title` and `detail` (7 days of rows is small; no FTS). `%` and
    `_` in the query are escaped.
- **Renderer** (`stores/activity.ts`, `views/ActivityView.tsx`).
  - Live entries keep arriving through `activity` exactly as now.
  - **With no filter or search active:** the view shows the live list. Reaching the bottom requests older
    pages and appends them, de-duplicated by id.
  - **With a filter or search active:** the view asks the daemon for the first page of matches. Live entries
    that match are prepended, and any that don't are ignored while the filter is on.
  - **Controls:** the status filter is a second, small row of chips (All, Running, Failed, OK). Search is a
    text field with a ~250 ms debounce.
  - A "Loading…" / "No more" footer sits at the end.
  - Existing design tokens and styles only.
- **Tests.**
  - Store: insert, upsert, prune, paging with each filter, the cursor tie-break on equal `ts`, `LIKE`
    escaping.
  - `ActivityLog`: write-through, a throwing store keeping the ring working, startup "running → failed".
  - Renderer: merging pages and live entries, and the de-duplication.

---

## 2. Rolling old summaries into weeks and months

### Why
Her prompt's CONVERSATION SO FAR block carries older days as one summary line each. Those lines have a
budget of 8,000 characters (`SUMMARY_BUDGET_CHARS`), and a day summary averages about 670 characters, so she
"remembers" only about the last **12 days** in her prompt. Anything older is reachable only by search.

**The user's goal:** she remembers months back.

### Goals
- **What the block carries:**
  - recent days as day summaries;
  - older weeks as one **weekly** summary each;
  - older months as one **monthly** summary each.

  The same order of budget then reaches back roughly **six months or more**.
- **Who writes the summaries:** her **opencode thinker** (user's choice), so no Gemini quota is spent.
- **Nothing is deleted.** The daily summaries stay. Chat's day cards, the graph's day nodes and recall don't
  change.

### Non-goals
- No week or month cards in Chat or the graph (the user chose prompt reach only).
- No re-summarising of the day summaries themselves.
- No change to day compaction (§6), the extraction watermark, or memory updates. A roll-up never touches
  memories.

### Anti-goals
- Any Gemini `generateContent` call (CLAUDE.md §6).
- A roll-up that blocks or slows a voice turn, or competes with a think the user asked for.
- A roll-up that invents facts. Its input is the day summaries only, never raw messages.
- A broken or missing thinker that leaves the block worse than today. Without roll-ups, the block behaves
  exactly as it does now.

### Design (my calls unless noted)
- **Data.** A new table `period_summaries` with columns `period` (PK: `2026-W42` or `2026-09`), `kind`
  (`week` | `month`), `start_day`, `end_day`, `summary`, `day_count`, `created_at` and `source`
  (`thinker`). Created idempotently in `migrate()`.
  - Weeks are ISO weeks, Monday to Sunday, in the Mac's current time zone (never stored; see Routines).
- **When a period is ready** (my call, after the builder check: high thresholds would have left holes in
  the block).
  - **A week:** it has ended (its Sunday is before today), and every day in it that has dialogue already has
    a day summary. A week with no dialogue days gets no row.
  - **A month:** it has ended and every dialogue day in it has a day summary.

  Rolled periods exist as soon as they can, so the block can always cover the near past continuously.
- **Staleness.** Day summaries can be rewritten (`putDaySummary` upserts, and `recompact` days are redone).
  A period is re-rolled when any of its day summaries is newer than the period's `created_at`. This counts
  against the same daily limit.
  - **Input:** a month summary is written from its day summaries, not from its weeks. The weeks overlap the
    month's edges, and a second hop loses detail.
- **Who and how.**
  - A new `thread/period-roller.ts` asks the brain for a background summary through a new
    `opencodeBrain` call. That call **throws or returns a result object on failure**, unlike `consult`,
    which returns spoken apology strings.
  - It runs in a session of a new kind, `metadata.yuri.kind: 'summary'`, on a new `summary` permission
    profile that **denies every tool**. The `yuri` plugin's context hook **skips the brief** for that kind.
    A roll-up therefore sees only the day summaries it is given, and it can never raise an approval card.
    (My call: `readonly` starts with `* * allow`, and its asks would put cards on screen.)
  - The instruction says it is summarising, not working:
    > Summarise these day summaries into one paragraph of at most N characters. Keep names, decisions,
    > open threads and dates. Use only what is written here.
  - **Limits:** at most **3 roll-ups a day**, at most **1 at a time**.
  - **Busy rule** (my call): a roll-up starts only when no think, job or routine run is in flight; otherwise
    it waits for the next check. A roll-up already running is not cancelled when one of those starts. It is
    a single short call, capped at 90 s, and it does not count toward `MAX_PARALLEL_THINKS`.
  - **Skipped** while the thinker is not `ready`.
  - **Order:** newest ready period first, so the most useful reach arrives first.
  - **Checked** at startup and then every hour. A failure is retried on a later check, and a period that
    fails 3 times in a row is skipped for a day.
  - Every roll-up is recorded in the Activity log as kind `think`, titled "Summarising week 2026-W42".
- **Length targets.** A weekly summary is ≤ 600 characters and a monthly one ≤ 800. A longer answer is cut
  at a sentence boundary before it is saved.
- **The block** (`thread/conversation-so-far.ts`). Older days are walked newest first, as today, and every
  older day is covered exactly once, by the finest line that is still affordable:
  1. **Day lines** for the newest older days, until the daily share is spent. A week that is only partly
     inside this window keeps day lines for its remaining days, so it is never shown twice.
  2. Then **week lines** for the following completed weeks, until the weekly share is spent. A week with no
     roll-up yet falls back to its day lines, paid from the weekly share.
  3. Then **month lines** for the following months, while budget remains. A month with no roll-up falls
     back to its week lines, then to its day lines.
  - Unused budget from one share passes to the next.
  - Lines are labelled `- Week of Oct 13–19:` and `- September 2026:`.
- **Budget.** It is still one `SUMMARY_BUDGET_CHARS` (8,000), split into a daily share (~4,000), a weekly
  share (~2,500) and a monthly share (~1,500). Builder: tune the split so the reach is at least six months
  once history exists; the total stays 8,000.
- **Never worse than today** (a test): with no period rows, the block is byte-identical to today's. With
  rows, every day today's block shows is still covered, by its own line or its week's.
- **Tests.**
  - Period math: ISO weeks across a year end, month ends, the 14- and 90-day thresholds, weeks with no
    dialogue.
  - Readiness: a day missing its summary holds back its week.
  - The roller: limits, the busy-brain wait, the 3-failure skip, the thinker not ready.
  - The block: covering without overlap, the share rollover, and output that matches today's when there
    are no periods.

---

## 3. Glow sprites in the memory graph

### Why
The memory graph spec asked for nodes to be "glow sprites, colored per type from design-system CSS tokens".
What shipped was three.js spheres (spec Amendment 3, "visual polish can be layered on later").

### Goals
- Each node is a soft glowing disc (a radial-gradient sprite) in its type's colour, taken from the
  design-system tokens the canvas already reads. It follows the theme.
- A node's size still comes from `nodeVal`, just as it does today.

### Non-goals
- No layout or force changes.
- No new node types.
- No change to labels, links, clicks or search.

### Anti-goals
- A slower graph. One shared gradient texture is generated once per colour and reused; there are no
  per-node canvases.
- Hex colours in code. Tokens only.
- Breaking hover or click picking.

### Design (my calls)
- Use `nodeThreeObject` with a `THREE.Sprite` whose `SpriteMaterial` uses the cached radial-gradient
  `CanvasTexture` for that colour, with `depthWrite: false` and additive blending for the glow. Scale comes
  from the node's value.
- **States:**
  - The selected node and the search matches are drawn brighter and larger.
  - Dimmed nodes have their opacity lowered.
  - These reuse the states the canvas already computes.
- **State today:** the canvas computes only hover dimming (non-neighbours are drawn in `--line2`; the code
  around `MemoryGraphCanvas.tsx` ~104 re-runs the colour accessors on hover). `MemoryView` already has
  `selectedId` and `matches`; they are passed to the canvas as new props.
- **Theme:** the app has a single dark theme (`styles/base.css` `:root`), so the texture cache is built once
  from the tokens and kept.
- **Tests:** the pure colour-to-texture-key cache and the size mapping. The look itself is checked by hand
  in the app.

---

## Constraints that apply to all three
- Follow CLAUDE.md:
  - Add a message type on both sides of the WebSocket (§4).
  - Use `addColumnIfMissing` and `CREATE TABLE IF NOT EXISTS`, and never assume a fresh DB (§9).
  - Add no Gemini calls (§6).
  - Surface failures in the Activity log (§7).
  - Run typecheck → test → build for every affected package, and rebuild `packages/memory-engine` after
    editing it.
- Update CLAUDE.md in the same change for:
  - the new WebSocket messages;
  - the new tables;
  - the new block behaviour (§9, "One continuous conversation").
- Don't commit or push. The maintainer commits.
