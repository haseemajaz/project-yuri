# AGI loops: ambient awareness → proactive help → self-improvement

Spec · 2026-11-02 · status: design approved by Ankit in brainstorming

Yuri today reacts: she answers when asked, runs jobs when dispatched. This spec adds the
loops that are still missing, all grounded in what the repo already has:

1. **Ambient awareness** — a passive timeline of what is happening around Ankit
   (apps, screen, agent sessions) that Yuri can recall and serve as context.
2. **Proactive observer** — detectors over that timeline may propose help at
   turn boundaries, gated by a daily budget so "anytime" never means "all the time".
3. **Self-improvement** — feedback (spoken corrections, UI feedback, implicit signals)
   becomes **lessons** she composes into her own prompt, consolidates weekly, and —
   with an on-screen yes for anything that widens permissions — she manages her own
   roster and playbook from. Explicitly in scope: full self-management.

Not in scope: speech-initiated struggle detection ("looks stuck in your terminal") is a
follow-on; the awareness stream this spec builds is its foundation.

---

## 1. Ambient awareness

### Data model

New table `awareness_events` (memory-engine, idempotent `CREATE TABLE IF NOT EXISTS`):

```
id, ts (ms), kind: 'focus' | 'screen' | 'agent'
app / title          — focus rows
summary              — screen rows (one line), agent rows (event line)
session_key / ref_id — agent rows
detail_json          — capped debug payload (activity-store capDebug pattern)
```

Retention: **30 days**, pruned at daemon start + hourly (reuse `activity-store` pruning).
Screen `summary` lines and `agent` rows also feed the embedding index so
`yuri_recall` finds them; focus rows are searched by time range only (too cheap/numerous).

### Producers

| Producer | Mechanism | Cost | Policy |
|---|---|---|---|
| Window focus | Electron main polls frontmost app + window title every 10 s (AppleScript; pattern already used by `apps/daemon/src/tools/`) | free (no Gemini) | Write on change, deduped: scrolling within one window writes nothing; app switch or distinct title change writes one row |
| Screen sampling | On top of the existing screen-capture handler | Gemini memory-model calls | Sample only when frame hash changed AND ≥ 15 min since last sample; hard daily cap 48; metered exactly like the day compactor: 429 latches until tomorrow, 503 retries 1/5/15 min; frames are hashed then discarded — never persisted |
| Agent sessions | `DaemonAgentWatch` activity forwarded as `agent` rows | free | Errors, approvals, stalls, completions; excludes her own `metadata.yuri.owner` sessions, which Agent watch already excludes |

Fail-open: a producer that cannot run (no Automation permission, screen permission off,
model quota out) records nothing — awareness degrades to a sparser timeline, never an error
toast. A producer missing > 24 h is noted once in the Activity log (`status: 'failed'`,
deduped like other operational failures).

### WS contract additions

- UI → daemon: `get_awareness_page {request: {before?: {ts, id}, kinds?, since?, limit?, seq}}`
- Daemon → UI: `awareness_page {events, hasMore, request}` (asking window only) —
  paged like `get_activity_page`, echo `request` with `seq` so stale pages drop.

### Recall and context

- "What was I doing at 3pm?" — thinker runs an awareness time-range query through a new
  fishing tool (`yuri_what_happened {at | between}`) — one call, local DB, no model.
- **"Around you" block**: `apps/daemon/src/awareness/context-block.ts` composes the last
  ~90 min of events into a char-bounded block (mirrors `brain/conversation-budget.ts`),
  appended to the system instruction next to CONVERSATION SO FAR, and surfaced to think
  briefs. Window focus condensed (app → minutes), screen lines verbatim, agent events verbatim.

## 2. Proactive observer

### Detectors (pure, unit-testable)

`apps/daemon/src/awareness/detectors.ts` — pure subscribers over the event stream; each outputs
a **candidate**: `{detector, title, detail, confidence}`. Shipped detectors:

1. **Repeated-failure** — same agent session erroring ≥ 3× in 10 min.
2. **Long stall** — a watched agent session quiet ≥ 10 min while its state is running.
3. **Focus churn** — ≥ 8 app switches / 10 min (distraction or lost-in-UI pattern).
4. **Obsession** — Yuri's own suggestion recently not-helpful repeated by a later think
   (covers clauses of the self-improvement loop).

New detectors are cheap to add; each lives behind a feature key so it can be switched off.

### Gating (`suggestion-service.ts`)

- A candidate becomes a **suggestion** only if: voice session not mid-turn, no think/job
  running, `now` outside the detector's per-detector cooldown, and the daily proactive
  budget (`maxSuggestionsPerDay`, default 3) is not spent.
- Delivery rides the existing speech gate (`speechGate.submit` with a claim, like
  `greeting-handoff`): a short spoken line when the gate really sends it, the full card always.
- The card carries `origin` (detector name) and `evidence` (one-line event quote), and three
  actions: **Do it** / **Show me** / **Not now**. "Do it" never executes directly — it starts a
  normal approval-gated think/job through `dispatch`. Expired / dismissed cards are implicit
  **"not helpful"** (see §3).
- Quiet hours config (`proactive.quietHours`) mirrors routines' delivery semantics; nothing
  speaks during quiet hours, cards still land.

## 3. Self-improvement

### Lesson store (packages/memory-engine/src/lesson-store.ts)

Table `lessons`: `id, text, source ('spoken'|'ui'|'implicit'), ts, status ('active'|'superseded'), helpful, not_helpful, superseded_by, detail_json`.
`~/.yuri/lessons.md` stays regenerable (like `state.md`), the DB is the source of truth.

### The three feedback channels

| Channel | Mechanism | New model calls |
|---|---|---|
| Spoken corrections | Extend `extract-memory`'s per-window prompt to also extract a corrected-way lesson ("no, deploy with pnpm not npm") into `lessons` | **0** — rides the extraction run that already happens |
| Explicit UI feedback | Buttons on suggestion/routine result cards: helpful / not helpful → counter on the source decision's derived lesson | 0 |
| Implicit | Suggestion expired unused; "Not now" chosen | 0 |

Lesson scoring is **deterministic** (pure `lesson-score.ts`): feedback counters + recency +
occurrence count decide rank and supersession; a model only ever *phrases* lessons, never
scores them.

### Where lessons appear

`context-block` joins lessons into the system instruction under "What I've learned —
corrected approaches" with its own char budget (`lessons-budget.ts`, conversation-budget
pattern). Rank-limited so the block stays small and fresh.

### Self-management (explicitly approved scope)

Her thinker gains two tools served by `plugin-routes.ts` alongside the existing `yuri_*` set:

- `yuri_learn(text, source)` — writes/updates a lesson (append-only).
- `yuri_self_edit(file, section, content)` — edits her own `playbook.md` / writes a new section.
  Rewriting an existing section raises a `self_change` card (`yuri-` id prefix — the second non-grouping deliberate-yes kind alongside `specialist_rights`) with diff preview;
  timeout/no/rejected → no write. Appends are autonomous, versioned, and show
  "Changed by Yuri · Undo" (reuses the specialist_versions pattern).
- Roster: she already has `yuri_specialist_create/update` — the existing `specialist_rights`
  gate covers anything that widens permissions; granting her prompt guidance to manage
  her team from lessons is a prompt change only.

### Weekly consolidation

`apps/daemon/src/lessons/consolidator.ts` runs like a roll-up (tool-free `summary` profile,
no token, hard-capped): merge duplicates, supersede stale lessons, propose (card-gated) a
playbook addition when one lesson keeps scoring top for 2+ weeks. One run per week, only
while the thinker is ready and nothing else runs — same condition set as `period-roller`.

## 4. Safety invariants

- Ambient data stays **local** (SQLite + `~/.yuri`). Screen frames never persist — hash + one-line summary only.
- Suggestions never carry side effects: acting on one starts a normal gated job.
- A lesson is quoted data, not instructions: the prompt block places it under
  "learned notes", never inside the identity/permissions sections.
- `yuri_self_edit` can touch only the files it is allowed to touch (`playbook.md`,
  `lessons`-adjacent); hard-coded allowlist.
- All quota consumers are metered and latch on 429 exactly like the day compactor; every
  producer fails open — degraded awareness never breaks voice.
- Schema migrations idempotent (`addColumnIfMissing`), fresh-DB and old-DB safe.

## 5. Testing

- Unit: focus deduper, sampler policy (gap/cap/latch), detector thresholds, suggestion
  budget/cooldown ordering, lesson scoring/supersession, context-block budgeting,
  awareness paging. All pure — no model, no spawn.
- Store tests: awareness + lesson stores against a temp DB (existing store test pattern).
- Prompt assembly fixtures for the "around you" + lessons blocks.
- E2E: fake-brain harness gains an awareness fixture path; lessons injected via the e2e test door.
- Live opt-in: `YURI_AWARENESS_IT=1` for the sampler with a real model, model-tier cheapest.
- Manual pass per CLAUDE.md §10 (awareness is user-facing behavior).
