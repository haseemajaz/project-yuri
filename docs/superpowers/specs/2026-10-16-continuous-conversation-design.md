# One Continuous Conversation — Design

**Date:** 2026-10-16
**Status:** Draft for review

## Intent

**The problem today.** After a restart, Yuri forgets what you were just talking about. Every voice session starts a *new* conversation:
- `startConversation()` runs at session start in `server.ts`.
- When the session ends, the conversation is summarized and closed.

On the next session she only gets indirect memory:
- the last 5 conversation summaries
- the "where we left off" note (`~/.yuri/state.md`)
- saved facts, preferences and tasks
- recall snippets

That memory goes stale. Finished tasks and outdated notes are never cleared on their own, so she sometimes acts on things that are no longer true.

**What we want.** One conversation with Yuri that runs through every session and restart, like talking to someone who never left. The working rule:
- **Today and yesterday:** she remembers them word for word.
- **Older days:** each becomes a short dated summary ("Oct 14: built the 3D graph; decided X; still open: Y").
- **The archive:** the original messages of a summarized day move to an archive. It stays searchable and viewable but is no longer fed to her in full.
- **Stale memory cleanup:** summarizing a day also cleans up stale memory. Facts, tasks and the working note that the day's talk shows are done, changed or wrong get updated or dropped.

## Goals

1. **One conversation.** There is a single conversation across all sessions and restarts. Starting or stopping voice never starts a new one.
2. **Context on connect.** On every voice connect, Yuri is given:
   - the dated summaries of older days
   - the full messages of today and yesterday
3. **Daily compaction.** Days older than yesterday are compacted into one dated summary each. Their raw messages are marked archived.
4. **Stale memory cleanup.** Compaction also corrects or removes stale memories (facts, tasks/jobs, preferences) and rewrites the working note.
5. **Chat view.** It shows one long thread:
   - older days as **inline collapsed day cards**, with the summary visible
   - clicking a card expands that day's archived messages in place
   - yesterday and today shown as normal messages under day dividers

   (This was chosen from mockups: option A, "inline day cards".)
6. **Migration.** All existing past conversations are merged into the single thread, grouped by day.

## Non-goals

- Changing how Gemini Live sessions themselves work. They still reconnect every ~10–15 min, and voice still starts only on Connect.
- Multiple parallel threads, or per-person threads.
- Deleting history. The archive keeps every message, and nothing is purged.

## Anti-goals (failure even if it "works")

- Yuri forgets something you discussed today or yesterday.
- She keeps acting on a task or fact that the conversation already closed out.
- Compaction burns the free-tier text quota (20 requests/day per model, CLAUDE.md §6) or blocks voice.
- Old history is lost or becomes unsearchable.

## Constraints

- **Quota.** Free-tier Gemini quota is tight (CLAUDE.md §6):
  - Compaction is at most **one text call per compacted day**.
  - Migration must not spend a call per old day: see Migration.
  - Use the memory/text model pool, with the existing 503 failover and later retry.
  - Never retry a daily-quota 429.
- **Live context.** Gemini Live's context is large but finite, and the system instruction is rebuilt at every connect. Today and yesterday must fit, so a size cap is needed (see "Size cap").
- **Day boundaries** use the user's **local time zone**.
- **Data.** SQLite at `~/.yuri/yuri.db`:
  - migrations are idempotent (`CREATE TABLE IF NOT EXISTS`, `addColumnIfMissing`)
  - stores stay synchronous (CLAUDE.md §9)
- **Contract.** The daemon⇄UI contract must be handled on both sides (CLAUDE.md §4).

## Design (decisions)

### Data model

- **One main conversation.** There is a single conversation row with a fixed id, `main`. Every message from every session is appended to it.
- **Session start.** `startConversation()` is no longer called per session. On session start the daemon ensures `main` exists.
- **Day keys.** Each message gets a `day` column (`YYYY-MM-DD`, local) and an `archived` flag (0/1). Both are added with `addColumnIfMissing`. `day` is backfilled from `ts`.
- **Day summaries.** A new table `day_summaries(day TEXT PK, summary TEXT NOT NULL, message_count INTEGER, compacted_at INTEGER, source TEXT)`.
  - `source` is `'compaction'` (made by a Gemini call) or `'migrated'` (stitched from old conversation summaries).
- **The archive.** Archived messages stay in `messages` and `messages_fts`, so recall and search still find them. "Archive" means "not fed to her live", not a separate table.
- **Projects per conversation.** `conversation_projects` gains a `day` column, so the graph and extraction can link projects to days.

### Per-session memory pass (keeps working as today)

- **When it runs.** When a voice session ends, the existing extraction still runs (facts, preferences, project notes, state). It now runs over **only the messages added since that session started**, by timestamp.
- **What changes.** It no longer "ends" a conversation.
- **Unchanged.** The 503 failover and later retry already in place stay as they are.

### Daily compaction

- **When:**
  - at daemon startup
  - at each voice-session start
  - on a local-midnight timer

  In each case it compacts every day older than yesterday that has unarchived messages.
- **One call per day.** One structured text call per day takes:
  - that day's messages
  - the current open tasks/jobs, the facts, the preferences and the working note
  - the previous day's summary, for continuity

  It returns:
  - `summary`: 2–6 sentences. Concrete projects, files, decisions, and what's still open.
  - `memoryUpdates`: `[{ id, action: 'keep'|'update'|'complete'|'drop', content? }]` for existing memories that the day shows are stale.
  - `state`: the rewritten "where we left off" note.
- **Applying the result:**
  1. Write the day summary.
  2. Mark the day's messages `archived = 1`.
  3. Apply the memory updates through `persistentMemory` (`updateStatus`, `deleteMemory`, update content).
  4. Write `state.md`.
  5. Record what changed in the Activity log, e.g. "memory · tidied 3 stale items".
- **Order.** Compaction runs oldest day first, so continuity flows forward. Days are processed one at a time through the existing serial memory queue.
- **Failure:**
  - 503: the day stays uncompacted (raw) and is retried with the 1/5/15 min schedule, then at the next trigger.
  - Quota exhausted: the day waits for the next day's trigger.
  - Raw days simply stay raw until compaction succeeds.

### What Yuri is given on connect

The system instruction's `recentConversations` and `workingState` blocks are replaced by one **CONVERSATION SO FAR** block:

1. **Dated summaries of older days**, newest last. Budget: about 8,000 chars. Past that, the oldest summaries are dropped from the prompt; they're still in the DB and Chat.
2. **Raw messages of yesterday and today**, oldest first. Budget: about 40,000 chars. If over budget, the oldest raw messages are cut first, and a marker notes earlier messages were trimmed.
3. **The working note**, with its age (as today).

*Builder's call: tune both budgets. Make them constants, not settings.*

### Size cap

If yesterday plus today exceed the raw budget at compaction time, **yesterday is compacted early**, even though it's within the two-day window. Today is never compacted early; it is only trimmed in the prompt. This is a safety net; the day rule is the goal.

### Summary roll-up (later phase, not in v1)

Summaries older than about 30 days could later be rolled into weekly, then monthly, summaries. **Not built now.** Recorded so the data model doesn't block it.

### Migration (existing history)

On first start with the new code, run this once and idempotently:
1. Reassign every existing message to conversation `main`, and backfill `day` from `ts`.
2. For each **past day older than yesterday**:
   - If that day's old conversations already have summaries, write `day_summaries` by joining them with **no Gemini call** (`source = 'migrated'`), and mark the day archived.
   - Days with no summary at all are queued for normal compaction, which spends quota. Throttle it to **at most 5 such days per calendar day**, newest first.
3. Merge `conversation_projects` rows onto the right days.
4. Keep the old `conversations` rows, marked superseded (for example `summary` kept and `ended_at` set), for traceability. Graph and Chat stop listing them.

### Chat view

- **Layout:** one continuous thread, option A ("inline day cards").
  - Days older than yesterday appear as collapsed cards: date, summary, and "N messages".
  - Clicking a card fetches and expands that day's archived messages in place. Clicking again collapses it.
  - Yesterday and today show as normal messages under "Yesterday" and "Today" dividers.
- **Loading:** the thread loads the newest messages first. Older day cards load as you scroll up.
- **New WS messages,** handled on both sides:
  - `get_thread { before?: day, limit?: n }` → `thread { days: [{ day, summary?, messageCount, archived }], messages: [...] }`
  - `get_day_archive { day }` → `day_archive { day, messages }`
- `get_conversations` is retired once Chat uses the thread.

### Memory graph

- Conversation nodes become **day nodes**: label "Oct 14", with the summary markdown in the side panel.
- Day nodes link to the projects and people from that day.
- Today and yesterday appear as one "Recent" node until compacted.

### Recall

Proactive recall and `think`'s context keep searching all messages, archived included, so exact old wording can still be found. Recall skips messages already in the prompt, which means today's and yesterday's.

## Testing

- **Pure helpers, unit tested:**
  - local day key from a timestamp (including DST and midnight edges)
  - "which days to compact" from the message days, the compacted days and now
  - the prompt-budget assembler (summaries plus raw, trimming order)
  - the migration planner (which days are stitchable versus need compaction; the throttle)
  - applying `memoryUpdates` (`keep`/`update`/`complete`/`drop`, unknown ids ignored)
- **Store tests:** `day`/`archived` columns, `day_summaries`, reassigning to `main`, migration idempotence.
- **Manual:**
  1. Restart mid-topic; she continues the topic.
  2. Next day, yesterday is still verbatim.
  3. Two days later, it's a summary card and the stale task is gone.
  4. Chat shows the cards, and expanding one works.
  5. Migration shows past days as cards with no quota spike.

## Left to the builder

- Exact prompt wording for compaction.
- Whether today's prompt trimming keeps the first few messages of the day.
- How the "Recent" node looks in the graph.
- The scroll-up paging size in Chat.
- Exact budget constants.

## Decisions from the builder check (author's calls — review these)

These settle questions a builder raised. Where they conflict with an earlier section, they win.

1. **Compaction can't damage newer memory.**
   - Compacting a day may only change memories created on or before that day's end. Each memory is passed to the call with its created date, and newer ones are not offered at all.
   - The rewritten working note (`state.md`) is applied only when compacting the **most recent** compactable day, and only if `state.md` was last written before that day ended.
   - Backlog and migration days never overwrite the note.
2. **Old days that aren't compacted yet still reach Yuri.**
   - The per-session extraction's summary is no longer thrown away. It's stored in a new `session_summaries(id, day, from_ts, to_ts, summary)` table.
   - In the CONVERSATION SO FAR block, an older day without a day summary falls back to its session summaries. If it has none, it falls back to its raw messages, within the leftover raw budget.
   - Compaction also reads a day's session summaries as input.
3. **Crash-safe extraction.**
   - A persisted watermark, `memory_extracted_until` (a timestamp in a small `kv` table), records how far per-session extraction has run.
   - At session end, extraction covers watermark→now, then advances the watermark.
   - At daemon startup, any gap left by a quit or crash is extracted first.
   - `listUnsummarized`/`closeOrphans` are retired with the per-session conversations.
4. **Migrating days that were only partly summarized.**
   - The existing summaries are joined into a `migrated` day summary. Each old conversation counts toward the day it started.
   - If the day's unsummarized part has **10 or more messages**, the day is also queued for real compaction, which replaces the joined summary when it runs (still throttled to 5 days a day).
   - The day's messages are marked archived only after a summary exists.
5. **Quota priority.**
   - Session-end extraction always comes first. Compaction is capped at **5 calls per calendar day across all reasons**: daily rollover, size cap and migration backlog together.
   - Compaction is skipped while the text pool is cooling down on quota.
   - The oldest uncompacted days wait, because thanks to decision 2 they still reach Yuri.
