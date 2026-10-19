# Routines — future and repeating work Yuri actually does

Date: 2026-10-19 · Status: approved (2026-10-19), with the Routines sidebar page and user-created routines added

## Why

On 2026-10-18 the user asked Yuri: "every morning at 9 AM, after our first greeting of the day, check my
last 2 days of mail and call out anything pending on me." Yuri answered "Done, Sir. I've added that
task" and "I've saved that preference." The next morning nothing happened until the user asked.

What actually happened:
- The task scheduler (`apps/daemon/src/tasks/task-scheduler.ts`) only knows `interval` (every N
  seconds), `timer` (once, at a time) and `until` (repeat until a probe passes). There is no "every day
  at 9:00" and no "on the first greeting of the day". **No task was created.**
- Yuri wrote the instruction into memory five times ("Morning Briefing Rule: After 9 AM every
  morning…" and four near-duplicates). A memory note is passive text in a long prompt; nothing watches
  for "first greeting after 9 AM", so whether she acts on it is luck.
- She then told the user the "automatic trigger" existed and would be fixed — describing machinery
  that does not exist.

The user wants this as a **general feature**: anything that should happen later, or repeatedly —
"every Friday at 6 pm summarise my open PRs", "remind me at 4 to call the bank", "every weekday at
8:30 tell me today's meetings" — not a one-off for the briefing. They delegated the design.

## Decisions the user made
- Morning-briefing style delivery: at the first greeting of the day, **speak a short version straight
  away; full details on the dashboard.**
- Routines are a **general** feature for any future or recurring request.

## Goals
1. Yuri can create **routines**: an instruction + a schedule + how the result is delivered, stored in
   the database, surviving restarts.
2. Schedules people actually say: once at a time; every day at a time (optionally only some weekdays);
   every week on a day at a time; every N hours/minutes (floor 15 min).
3. A routine's work runs **in the background ahead of time** with the same tools Yuri's thinker has
   (connectors included), so the answer is ready when delivered.
4. Delivery modes: **at your next greeting** (speak a short version first thing, details on dashboard
   — the morning-briefing behaviour), **right away** (speak now if a voice session is live, otherwise
   hold for the next greeting and post a system notification), **quiet** (dashboard + activity only).
5. One honest path: Yuri may only claim something is scheduled when the routine tool succeeded, and
   she reads back the real next run time.
6. The user can see and manage routines in the app: list, next run, last result, pause, run now,
   edit, delete.

## Non-goals (v1)
- Event triggers other than time and "first greeting" (e.g. "when an email from X arrives") —
  designed for, not built.
- Running when the Mac is asleep or Yuri is quit. Missed runs catch up (below); nothing runs off-device.
- Natural-language cron edge cases (last weekday of the month, holidays).
- Replacing `schedule_task`: short-lived watchers (poll a CI run every 30 s, until-conditions) stay
  as tasks. Routines are calendar-time work.

## Anti-goals (would make this a failure even if it "works")
- Yuri says something is scheduled when it isn't, or describes a trigger that doesn't exist.
- A routine silently does nothing (no run, no error shown) — every run ends in a result or a visible failure.
- A routine that sends, posts or changes something the user didn't switch on: only a routine with
  "Can make changes" on may write, and then (user decision, allow mode) its writes go through without a
  click — scoped to that one run, logged in the activity log and listed in the result. Nothing else is
  ever auto-approved.
- The briefing interrupts the user mid-sentence, repeats several times a day, or fires before the user
  is there.
- New per-utterance Gemini calls or a background loop that burns quota (CLAUDE.md §6).

## Constraints (from the repo)
- Daemon ⇄ UI: one WebSocket; new message types handled on both sides (CLAUDE.md §4).
- Stores are synchronous better-sqlite3 in `packages/memory-engine`; `db.ts migrate()` is idempotent
  (`CREATE TABLE IF NOT EXISTS`, `addColumnIfMissing`) — follow it; never assume a fresh DB (§9).
- Proactive speech already exists: spoken job/task announcements via the SpeechGate, which waits for
  the user to stop talking. Reuse it; don't invent a second path.
- The thinker is opencode (`opencodeBrain.consult` / `runJob`), using the user's own providers — not the
  20/day Gemini buckets. Connectors reach it through the loopback MCP endpoint.
- Approvals: connector writes raise the on-screen toast (`yuri-conn-` broker). A routine run may hit one
  with nobody present.
- Errors go through the activity log, de-duped (§7).

## Design

### 1. Data (packages/memory-engine)
`routines`: `id`, `name` (short label), `instruction` (what to do, in the user's words, expanded by Yuri
into a self-contained task), `schedule` (JSON, below), `delivery` (`next_greeting` | `now` | `quiet`),
`enabled`, `created_at`, `next_run_at` (ms, local time resolved), `last_run_id`.
`routine_runs`: `id`, `routine_id`, `scheduled_for`, `started_at`, `finished_at`, `status`
(`running` | `ready` | `delivered` | `failed` | `skipped`), `summary` (≤ 400 chars, spoken), `details_md`
(dashboard), `error`.

Schedule JSON — one of:
- `{ "type": "once", "at": "2026-10-20T16:00" }` (local time)
- `{ "type": "daily", "time": "09:00", "days": ["mon","tue","wed","thu","fri"] }` (days optional = every day)
- `{ "type": "weekly", "day": "fri", "time": "18:00" }`
- `{ "type": "every", "minutes": 120 }` (≥ 15)

A pure `nextRunAt(schedule, after, tz)` computes the next fire time (DST-safe, local time zone);
heavily tested.

### 2. The routine runner (daemon, beside the task scheduler)
- A single timer wakes at the earliest `next_run_at` (re-armed on every change and after wake from sleep;
  also checks once a minute as a safety net).
- **Run** = one background thinker job with the routine's instruction plus a fixed wrapper: "This runs
  unattended for a routine. Use the connected platforms. Return a short spoken summary (≤ 2 sentences,
  for Yuri to say) and a markdown details section. Do not send, post or change anything unless the
  instruction explicitly asks; if it does, the user must approve on screen." Output parsed into
  `summary` / `details_md`. Uses `opencodeBrain.runJob` (or the job manager) so it survives long runs
  and appears in Doing / Activity like any job.
- After a run, compute the next `next_run_at`; `once` routines disable themselves.
- **Catch-up**: on daemon start (or wake), a routine whose `next_run_at` passed while Yuri wasn't
  running runs **once** (not once per missed slot) if the missed slot is still "today" for daily/weekly,
  otherwise it is marked `skipped` and rescheduled.
- **Concurrency**: at most 2 routine runs at once; others queue. A run that exceeds 10 minutes is
  cancelled and marked failed.
- **Writes (allow mode)**: a read-only run gets no write permission. An `allowChanges` run gets a random
  per-run grant; connector calls carrying it, and opencode approvals from that run's session, are approved
  `once` automatically while the run is running (≤ 10 min). Each one is logged as "auto-approved" with the
  routine name and listed under "Changes made" in the details. A call without a valid grant shows the
  normal toast. Failed steps are never retried automatically.

### 3. Delivery
- `next_greeting`: when a run is `ready`, it waits. The daemon detects **the first user utterance of a
  voice session** (and on a day boundary, the first of the day). On that utterance, before Yuri
  answers it, the daemon injects a system note: "Before replying, tell the user this routine result in
  one or two sentences, then answer them: <summary>. Full details are on their dashboard." and pushes
  the details to the dashboard (a routine result card). Several ready results are combined into one
  short spoken line. Each run is delivered once; the run becomes `delivered`.
  - The morning briefing is just a `daily 09:00` routine with `next_greeting` delivery. Greeting before
    09:00 → nothing (the run hasn't happened). Run failed → she says so in one line, with the reason.
- `now`: if a voice session is live, speak via the SpeechGate (waits for silence); also post a system
  notification. If no session, behaves like `next_greeting` and posts a notification.
- `quiet`: dashboard + activity only.
- "Brief me again" / "what was in my briefing" → Yuri reads the last run (no re-run unless asked);
  "run it again" → run now.

### 4. Voice tools and prompt
- New tools: `create_routine(name, instruction, schedule, delivery)`, `list_routines()`,
  `update_routine(id, …)`, `pause_routine(id)` / `resume_routine(id)`, `delete_routine(id)`,
  `run_routine_now(id)`. `create_routine` returns the exact next run in words ("Next run: tomorrow,
  Tuesday 20 Oct at 09:00, delivered at your first hello") which she must read back.
- Yuri parses "every morning at 9 after my first greeting" into `{type:'daily', time:'09:00'}` +
  `next_greeting`; ambiguous requests ("regularly", "in the morning") get one clarifying question with
  a proposed default.
- Prompt rules (capability map / playbook): anything future or recurring → `create_routine`, never a
  memory note; never say something is scheduled unless the tool succeeded; `schedule_task` is only for
  short-lived watching within minutes/hours.
- Memory extraction: don't store a "preference" that duplicates an active routine.

### 5. App UI
- A **Routines** page with **its own sidebar (rail) item** (user decision, 2026-10-19). Two sections:
  - **Routines** — each with schedule in words ("Every weekday at 09:00"), delivery ("at your first
    hello"), "can make changes" badge if set, next run, last result (status + time, click → result card),
    and actions: Run now, Pause/Resume, Edit, Delete.
  - **Running tasks** — the short-lived `schedule_task` watchers (interval / timer / until) with label,
    what they check, how often, started at, and **Stop**. (A leftover `until` task polled every 10 s for
    a day before anyone noticed; this makes such tasks visible and stoppable.)
- **The user can create routines here** (user decision): a **New routine** form — name; "what should
  Yuri do" (instruction, free text); when (Once at date+time / Every day at time + weekday chips / Every
  week on day at time / Every N minutes or hours, min 15 min); delivery (At my next hello / Right away /
  Quietly); "Can make changes" toggle (off by default, with a one-line explanation). The form shows the
  computed next run before saving. Edit uses the same form. Created routines are identical to the ones
  Yuri creates (same store, same runner).
- The dashboard shows a **routine result card**: title, time, spoken summary, details markdown.
- Failures surface in the activity log (once per run) and on the card.

### 6. Rollout for this user
- After shipping, turn the existing "Morning Briefing Rule" memory into a real routine (daily 09:00,
  `next_greeting`, instruction "Check all mail from the last 2 days; summarise and call out any pending
  actions I need to take") and consolidate the five duplicate memory notes.

## Decisions settled after the builder check (my calls — the user delegated the design)
1. **What triggers `next_greeting` delivery:** a per-day "delivered" state, not per-session. A result
   that is `ready` and undelivered is delivered on the **next user turn** (voice utterance OR typed
   composer message) after it became ready — whether that is the first turn of the day or a later one
   (greeted at 8:55, run ready at 9:00 → delivered on the next thing the user says). Live resumption /
   reconnects don't matter. It is never injected mid-utterance (it rides the user's turn, before Yuri
   answers it). If the user's turn is a command ("set a timer"), she gives the one-line result first,
   then does the command.
2. **Stale results:** only the newest undelivered run **per routine** is spoken; an older one is marked
   `delivered`-superseded. A daily/weekly result is not spoken once that routine's next scheduled run
   has passed (it stays on the dashboard / in the routine's history). Several routines' results ready
   at once → one combined line, newest first, max three; the rest "and N more on your dashboard".
3. **Writes:** routine runs use opencode's **read-only agent** (`runJob`'s `agent: 'plan'`) by default,
   so neither connector writes nor opencode's own shell/edit tools are available. A routine gets
   `allowChanges: true` only when its instruction needs to send/post/change something; Yuri asks the
   user to confirm that when creating it. Such a routine runs in allow mode: its writes need no click
   (user decision, 2026-10-19), scoped to the run, logged and listed in the result. Shown in the Routines UI as "can make changes".
4. **Catch-up for `once` and `every`:** a missed `once` (e.g. "remind me at 4") **fires late, never
   skipped**, and says so ("this was due at 4:00"). `every` computes the next slot from the **scheduled
   slot**, not from completion; missed slots collapse into one catch-up run.
5. **Time zone:** no stored zone — always the Mac's current system zone ("09:00" means 09:00 wherever
   the Mac is). `nextRunAt(schedule, after)` uses the system zone; tests inject a zone.
6. **Rollout (§6):** not migration code. After shipping, Yuri creates the briefing routine through the
   new tool when the user confirms ("shall I set up your morning briefing as a real routine?"), and
   memory consolidation of the five notes is done with the user's OK through the existing memory tools.
7. **Where runs execute:** through the **job manager** (one queue): they appear in Doing/Activity like
   any job, count against its limits, cwd = `~/.yuri/workspace`. The routine runner adds its own cap of
   2 concurrent routine runs on top.

## Left to the builder
- Exact columns/indexes, message names, file layout (suggested: `packages/memory-engine/src/routine-store.ts`,
  `apps/daemon/src/routines/{schedule,runner,delivery}.ts`, tools in tool-agent).
- How "first utterance of a session/day" is detected in server.ts (the utterance path).
- The thinker output convention that splits summary and details.
- Rail icon and placement of the Routines item; form field styling (existing forms.css patterns).

## Future
- Event triggers (new email from X, PR review requested), conditions ("only if something needs me"),
  per-routine quiet hours, a weekly digest of routine results.
