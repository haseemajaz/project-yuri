# Home Dashboard + Spending Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Yuri's Home from "orb + one line" into a glanceable dashboard (today's calendar, what needs you, routines, running agents, recent outputs, a 24-hour day dial around her, quick-action chips) and add a Spend pill + right-side Spending panel that shows the tokens and dollars her work costs against a daily budget.

**Architecture:** Two parts that ship independently. **Part A (Spending)** adds a provider-neutral spend ledger in the daemon: each agent integration turns its own run report into one `Usage` value, the ledger stores it in SQLite, and a `spend_state` message feeds a renderer store, the top-bar pill and a `SidePanel`. **Part B (Home)** adds pure view-model libs (tested) over stores the renderer already has, a daemon-side calendar glance via the existing connector hub, one new routine op (skip today), and React components laid out around the orb using the existing `target()` geometry.

**Tech Stack:** TypeScript, Electron + React renderer (no component tests — logic lives in pure `lib/*.ts`), Node daemon, better-sqlite3 (`@yuri/memory-engine`), vitest, `@opencode/client` 2.1.2 (v2 API).

**Spec:** `docs/design/home-dashboard-mockup.html` (open it in a browser; the "Home / A view open / Over budget" switch at the bottom shows each state). The satellites variant `docs/design/home-dashboard-satellites.html` is NOT in scope.

## Global Constraints

- Read `CLAUDE.md` first. Every task verifies with `typecheck → test → build` for each affected package; for desktop-ui run `pnpm --filter @yuri/desktop-ui typecheck` (not bare `tsc`); **rebuild `@yuri/memory-engine` / `@yuri/shared-types` after editing them** before the daemon typechecks.
- **Do not commit or push.** The maintainer commits. Each task ends with "stop for review", not a commit. Work on a feature branch, never `main`.
- **No new Gemini calls.** Nothing here may add a `generateContent` call (CLAUDE.md §6). Calendar reads go through the connector hub; spend comes from reports agents already produce.
- Colours come from `styles/base.css` tokens; no raw hex outside it. New styles go in `apps/desktop-ui/src/renderer/styles/home.css`, imported from `index.css` after `widgets.css`.
- A new daemon→UI message needs a `useDaemonSocket.ts` case; a new UI→daemon message needs a `server.ts handleMessage` case (CLAUDE.md §4). Update CLAUDE.md §4's message lists in the task that adds the message.
- Costs are **what the agent reports**, never computed from a guessed price table. An agent that reports no cost shows `not reported`, not `$0.00`. Gemini on the free tier shows `free`.
- Days are the user's local day (`localDayKey` from `packages/memory-engine/src/day-key.ts`); never store a time zone (CLAUDE.md Routines rule).
- Exact copy from the spec: pill label `Spend`; panel title `Spending`; period switch `Today` / `7 days`; budget line `$X.XX of your $Y.YY daily budget`; status `on track` / `over budget`; free-tier line `Gemini free tier · N% of today's wake-word and classifier requests used`; over-budget banner `Over today's $Y.YY budget. New thinks and jobs will ask before they start; routines keep running within their own caps.`; note `Costs are what opencode and Claude Code report for each run, at your providers' prices; Gemini on the free tier costs nothing. Estimates, not a bill.`

## Where the numbers come from (read before Part A)

One shape for every agent, so a future integration is one small adapter:

```ts
// apps/daemon/src/spend/usage.ts
export interface Usage { costUsd: number | null; tokensIn: number; tokensOut: number; tokensCache: number }
```

| Integration | What the agent already reports | Adapter |
|---|---|---|
| opencode (her thinks, jobs, routine runs) | v2 event `session.step.ended` → `data.cost: MoneyUSD`, `data.tokens {input, output, reasoning, cache {read, write}}` (`@opencode/client` `dist/promise/generated/types.d.ts`:1758-1778; fixture `brain/__fixtures__/v2/events-shell-run.json`). Assistant messages carry the same as `cost?` / `tokens?`. | `fromOpencodeStep(data)`, summed per session by a `UsageTally` fed from `OpencodeBrain.dispatchEvent` |
| Claude Code (her jobs, delegated jobs) | `--output-format stream-json` ends with `{"type":"result", total_cost_usd, usage {input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens}}`. `job-manager.ts:281` already parses that line but drops these fields. | `fromClaudeResult(evt)` |
| agy (Antigravity CLI) | Unknown — Task 5 captures a real stream to decide. If it reports nothing, entries are stored with `usage: null` → `not reported`. | `fromAgyEvent` only if a field exists |
| Gemini (voice, wake, classifier, memory) | Already counted per model in `model_usage` by `UsageMeter` (tokens, no cost). Free tier. | read-only `UsageStore.tokensBetween` → `free` row |
| A future agent | Whatever its run report holds | add `fromXxx()` to `usage.ts` + one `onSpend(...)` call where its job ends |

`tokensOut` = output + reasoning; `tokensCache` = cache read + write. The user's **own** Claude Code / OpenCode sessions (the notch) are their spend, not Yuri's, and are out of scope.

## Decisions vs the mockup

- "Cap a routine…" becomes **Open Routines** (per-routine caps are not built; YAGNI). Over budget, routines are never gated.
- Lately shows routine results and finished jobs only (thinks have no renderer-side record; their cost still shows in Spending's "Biggest").
- Quick-action chips: defaults `Brief me`, `What did I miss?`, `Plan my afternoon`, plus `Run <name>` for the first enabled routine; `+` adds a custom one. Stored in `localStorage['yuri_quick_actions']`, synced across windows on bus `yuri-quick-actions`. Chips send text exactly like the dock composer (`onSendText`). No ⌘1–3 shortcuts.
- No budget by default (`spend.dailyBudgetUsd` unset → `No daily budget` and no gate).
- Over budget with no window open → the run starts and is logged (a soft limit must never mute Yuri).

## Review Focus

1. **A run that finishes after midnight** — its cost belongs to the day it finished; test in Task 2.
2. **Fallback thinks** — a think that retries on another model spends on every attempt; all attempt sessions are summed, not only the last; test in Task 4.
3. **Claude result without `total_cost_usd`** (older CLI, error result) — stored with `costUsd: null`, tokens still counted, shown as `not reported`; test in Task 1.
4. **Calendar connector not connected / uv missing / signed out** — Next up shows a Connect button, the dial draws no event arcs, nothing throws; test in Task 11.
5. **Scheduling from the dial at an hour already past** — creates tomorrow's `once` (the routine service rejects past times); test in Task 12.

---

## File Structure

**Part A — Spending**
- Create `apps/daemon/src/spend/usage.ts` — `Usage` and the per-agent parsers.
- Create `packages/memory-engine/src/spend-store.ts` — `spend_entries` queries. Modify `db.ts` (DDL), `index.ts` (export), `usage-store.ts` (`tokensBetween`).
- Create `apps/daemon/src/spend/ledger.ts` — `SpendLedger` + pure `buildSpendState`.
- Create `apps/daemon/src/spend/guard.ts` — over-budget gate.
- Create `apps/daemon/src/brain/usage-tally.ts` — per-session accumulator.
- Modify `apps/daemon/src/brain/opencode-brain.ts`, `apps/daemon/src/job-manager.ts`, `apps/daemon/src/approvals.ts`, `apps/daemon/src/server.ts`, `packages/shared-types/src/config.ts`, `apps/daemon/src/config.ts`.
- Create `apps/desktop-ui/src/renderer/lib/spend.ts`, `stores/spend.ts`, `components/home/SpendPill.tsx`, `components/home/SpendPanel.tsx`. Modify `TopBar.tsx`, `Stage.tsx`, `useDaemonSocket.ts`.

**Part B — Home**
- Modify `apps/desktop-ui/src/renderer/lib/orb.ts` (+ callers `Orb.tsx`, `Mochi.tsx`, `presence.ts`).
- Create `apps/desktop-ui/src/renderer/lib/home/{needs-you,in-motion,routines-today,lately,next-up,quick-actions,day-dial}.ts` (+ tests).
- Create `apps/daemon/src/home/calendar-glance.ts` (+ fixture, test).
- Modify `apps/daemon/src/routines/{runner,service,ws-contract}.ts` (skip today).
- Create `apps/desktop-ui/src/renderer/stores/calendar.ts`, `components/home/{HomeDeck,NextUpCard,NeedsYouCard,RoutinesTodayCard,InMotionCard,LatelyCard,QuickChips,DayDial,HomePopover}.tsx`, `styles/home.css`. Modify `components/shell/Home.tsx`, `Stage.tsx`, `lib/bus.ts`, `index.css`, `styles/shell.css`.

---

# Part A — Spending

### Task 1: The `Usage` shape and its parsers

**Files:**
- Create: `apps/daemon/src/spend/usage.ts`
- Test: `apps/daemon/src/spend/usage.test.ts`

**Interfaces:**
- Produces: `interface Usage { costUsd: number | null; tokensIn: number; tokensOut: number; tokensCache: number }`; `ZERO_USAGE: Usage` (`costUsd: 0`, tokens 0); `addUsage(a: Usage, b: Usage): Usage` (a known cost plus an unknown one is the known cost; unknown + unknown stays `null`); `fromOpencodeStep(data: unknown): Usage | null`; `fromClaudeResult(evt: unknown): Usage | null`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect } from 'vitest'
import { fromOpencodeStep, fromClaudeResult, addUsage, ZERO_USAGE } from './usage'

describe('fromOpencodeStep', () => {
  it('reads cost, folds reasoning into out and cache read+write into cache', () => {
    expect(fromOpencodeStep({ cost: 0.0123, tokens: { input: 1000, output: 200, reasoning: 50, cache: { read: 300, write: 20 } } }))
      .toEqual({ costUsd: 0.0123, tokensIn: 1000, tokensOut: 250, tokensCache: 320 })
  })
  it('returns null without tokens', () => {
    expect(fromOpencodeStep({ cost: 1 })).toBeNull()
    expect(fromOpencodeStep(null)).toBeNull()
  })
})

describe('fromClaudeResult', () => {
  it('reads total_cost_usd and usage', () => {
    expect(fromClaudeResult({ type: 'result', total_cost_usd: 0.42, usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 5 } }))
      .toEqual({ costUsd: 0.42, tokensIn: 10, tokensOut: 20, tokensCache: 35 })
  })
  it('keeps tokens with a null cost when the CLI reports none', () => {
    expect(fromClaudeResult({ type: 'result', usage: { input_tokens: 1, output_tokens: 2 } }))
      .toEqual({ costUsd: null, tokensIn: 1, tokensOut: 2, tokensCache: 0 })
  })
  it('ignores other events', () => {
    expect(fromClaudeResult({ type: 'assistant' })).toBeNull()
  })
})

describe('addUsage', () => {
  it('a known cost wins over an unknown one', () => {
    expect(addUsage({ ...ZERO_USAGE, costUsd: null, tokensIn: 1 }, { ...ZERO_USAGE, costUsd: 0.5 }).costUsd).toBe(0.5)
    expect(addUsage({ ...ZERO_USAGE, costUsd: null }, { ...ZERO_USAGE, costUsd: null }).costUsd).toBeNull()
  })
})
```

- [ ] **Step 2: Run to verify it fails** — `cd apps/daemon && npx vitest run src/spend/usage.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement `usage.ts`.** Missing, NaN or negative numbers count as 0.
- [ ] **Step 4: Run to verify it passes** — same command → PASS.
- [ ] **Step 5: Stop for review.**

### Task 2: The spend store

**Files:**
- Create: `packages/memory-engine/src/spend-store.ts`, `packages/memory-engine/src/spend-store.test.ts`
- Modify: `packages/memory-engine/src/db.ts` (`migrate()`), `packages/memory-engine/src/index.ts` (export), `packages/memory-engine/src/usage-store.ts` (`tokensBetween`)

**Interfaces:**
- Produces:
  - `type SpendSource = 'think' | 'job' | 'routine' | 'delegated'`
  - `interface SpendEntryInput { at: number; day: string; source: SpendSource; agent: string; refId: string; label: string; model?: string; costUsd: number | null; tokensIn: number; tokensOut: number; tokensCache: number }`
  - `class SpendStore { constructor(db: Database); record(e: SpendEntryInput): void; days(fromDay: string, toDay: string): { day: string; costUsd: number; tokens: number; unpriced: number }[]; bySource(fromDay: string, toDay: string): { source: SpendSource; agent: string; runs: number; costUsd: number; tokens: number; unpriced: number }[]; top(fromDay: string, toDay: string, limit: number): { refId: string; label: string; source: SpendSource; costUsd: number }[] }`
  - `UsageStore.tokensBetween(fromDay: string, toDay: string): number` — sum of `tokens_in + tokens_out` in `model_usage`.
- `tokens` = in + out + cache. `unpriced` = entries with a null cost. `days()` returns one row per day in the range **including empty days**, oldest first.

- [ ] **Step 1: Write the failing tests** (in-memory DB the way the existing store tests open one):
  - after `record`s, `days('2026-10-18','2026-10-24')` has 7 rows, empty days present, and the 24th's `costUsd` is the sum.
  - an entry recorded with `day: '2026-10-25'` (finished 00:05) is not counted on the 24th.
  - `bySource` keeps `think` and `routine` apart and counts a `costUsd: null` entry in `unpriced` while adding 0 to cost.
  - `top(..., 3)` sums by `refId` (two entries with the same job id are one row) and orders by cost, descending.
  - `tokensBetween` over two days of `model_usage` rows returns their in+out sum.
- [ ] **Step 2: Run** `pnpm --filter @yuri/memory-engine test -- src/spend-store.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Idempotent DDL in `migrate()`: `CREATE TABLE IF NOT EXISTS spend_entries (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, day TEXT NOT NULL, source TEXT NOT NULL, agent TEXT NOT NULL, ref_id TEXT NOT NULL, label TEXT NOT NULL, model TEXT, cost_usd REAL, tokens_in INTEGER NOT NULL, tokens_out INTEGER NOT NULL, tokens_cache INTEGER NOT NULL)` and `CREATE INDEX IF NOT EXISTS idx_spend_day ON spend_entries(day)`. Walk days with `addDays` from `day-key.ts`.
- [ ] **Step 4: Run** the test → PASS; then `pnpm --filter @yuri/memory-engine build`.
- [ ] **Step 5: Stop for review.**

### Task 3: The ledger and the state the UI reads

**Files:**
- Create: `apps/daemon/src/spend/ledger.ts`, `apps/daemon/src/spend/ledger.test.ts`

**Interfaces:**
- Consumes: `SpendStore`, `UsageStore.tokensBetween`, `Usage`.
- Produces:
  - `interface SpendRecord { source: SpendSource; agent: string; refId: string; label: string; model?: string; usage: Usage | null; at?: number }`
  - `interface SpendPeriod { costUsd: number; tokens: number; unpriced: number; bySource: ReturnType<SpendStore['bySource']>; top: ReturnType<SpendStore['top']>; geminiTokens: number }`
  - `interface SpendState { day: string; budgetUsd: number | null; today: SpendPeriod; week: SpendPeriod; days: { day: string; costUsd: number }[]; usualDayUsd: number | null }`
  - `buildSpendState(q: { store: SpendStore; usage: UsageStore; now: number; budgetUsd: number | null }): SpendState`
  - `class SpendLedger { constructor(store: SpendStore, usage: UsageStore, getBudget: () => number | null); record(r: SpendRecord): void; state(now?: number): SpendState; onChange(fn: () => void): () => void }` — `onChange` fires 2 s after the last record (debounced).
- `week` = today and the 6 days before; `days` has those 7 entries ending today; `top` max 3; `usualDayUsd` = median cost of the previous 7 days that had any spend, `null` if none; labels trimmed to 80 chars; `usage: null` stores tokens 0 and `costUsd: null`; the entry's `day` = `localDayKey(r.at ?? Date.now())`.

- [ ] **Step 1: Write failing tests:** with prior days `[0.9, 0.4, 1.8, 2.6, 1.6, 2.4]`, `usualDayUsd === 1.7`; `days.length === 7` ending today; `budgetUsd: null` passes through; `record({ usage: null, … })` gives `today.unpriced === 1`; `onChange` fires once for three quick records (`vi.useFakeTimers()`).
- [ ] **Step 2: Run** `cd apps/daemon && npx vitest run src/spend/ledger.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Stop for review.**

### Task 4: Capture opencode spend (thinks, jobs, routine runs)

**Files:**
- Create: `apps/daemon/src/brain/usage-tally.ts`, `apps/daemon/src/brain/usage-tally.test.ts`
- Modify: `apps/daemon/src/brain/opencode-brain.ts` (`dispatchEvent` ~:1059, `consult` ~:1218 and its archiving `finally` ~:1287), `apps/daemon/src/job-manager.ts` (`dispatchViaSdk` settle branches ~:447/:463)
- Test: the brain's existing unit test that drives a fake client (add `opencode-brain.usage.test.ts` beside it if none fits)

**Interfaces:**
- Consumes: `fromOpencodeStep`, `addUsage`, `SpendRecord`.
- Produces: `class UsageTally { add(sessionId: string, u: Usage): void; take(sessionIds: string[]): Usage | null }` (take sums and forgets; `null` when nothing was seen); `OpencodeBrain.takeUsage(sessionIds: string[]): Usage | null`; `OpencodeBrain.onSpend: ((r: SpendRecord) => void) | null`; `JobManager.onSpend: ((r: SpendRecord) => void) | null` (Task 5 uses the same hook).

- [ ] **Step 1: Write failing tests:**
  - `usage-tally`: two `add`s to `s1` and one to `s2`; `take(['s1','s2'])` is the sum of all three; a second `take(['s1'])` is `null`.
  - Feeding `__fixtures__/v2/events-shell-run.json` through `dispatchEvent` makes `takeUsage([<its sessionID>])` equal the fixture's `step.ended` totals.
  - A think with two attempt sessions (fallback) calls `onSpend` once with `source: 'think'` and the **sum of both sessions**.
- [ ] **Step 2: Run** `cd apps/daemon && npx vitest run src/brain/usage-tally.test.ts src/brain/opencode-brain.usage.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
  - `dispatchEvent`: on `session.step.ended`, `tally.add(d.sessionID, fromOpencodeStep(d))` when non-null. Thinks, jobs and routine runs all pass through here.
  - `consult`: in the `finally` that archives `sessions`, `onSpend?.({ source: 'think', agent: 'opencode', refId: sessions[0], label: <first line of the question>, usage })` when `tally.take(sessions)` is non-null.
  - `dispatchViaSdk`: when the job settles (success and failure), `onSpend?.({ source: j.origin === 'routine' ? 'routine' : 'job', agent: 'opencode', refId: j.id, label: j.brief ?? j.task, model: j.model, usage: opencodeBrain.takeUsage([j.sessionId]) })`. Read `j.sessionId` at settle time.
- [ ] **Step 4: Run** → PASS; `cd apps/daemon && ../../node_modules/.bin/tsc --noEmit` is clean.
- [ ] **Step 5: Stop for review.**

### Task 5: Capture Claude Code job spend; check agy

**Files:**
- Modify: `apps/daemon/src/job-manager.ts` (`onLine` result branch ~:281, `child.on('close')` ~:362-401; `Job` gains `usage?: Usage`), `apps/daemon/src/spend/usage.ts` (agy note, maybe `fromAgyEvent`)
- Test: `apps/daemon/src/job-manager.test.ts`, `apps/daemon/src/spend/usage.test.ts`

**Interfaces:**
- Consumes: `fromClaudeResult`, `JobManager.onSpend` from Task 4.

- [ ] **Step 1: Check agy.** Run one real job the way `agyArgs()` builds it, save its raw stream (placeholders for any personal text) as `apps/daemon/src/__fixtures__/agy-stream-sample.jsonl`, and look for a usage or cost field. Write the finding as a one-line comment in `usage.ts`. If a field exists, add `fromAgyEvent` with a test; if not, agy jobs record `usage: null`.
- [ ] **Step 2: Write failing tests** using the injected-spawn pattern `job-manager.test.ts` already uses: a Claude job whose stream ends with `{"type":"result","total_cost_usd":0.38,"usage":{"input_tokens":100,"output_tokens":50}}` calls `onSpend` exactly once on close with `source: 'job'`, `agent: 'claude'`, `usage.costUsd === 0.38`; a job started through `dispatchAndWait` records `source: 'delegated'`; a failed Claude job still records its tokens; an agy job records `usage: null` (or the parsed value if Step 1 found one).
- [ ] **Step 3: Run** `cd apps/daemon && npx vitest run src/job-manager.test.ts src/spend/usage.test.ts` → FAIL.
- [ ] **Step 4: Implement:** in the `evt.type === 'result'` branch set `j.usage = fromClaudeResult(evt) ?? undefined`; on `close`, call `onSpend` once for every outcome.
- [ ] **Step 5: Run** → PASS.
- [ ] **Step 6: Stop for review.**

### Task 6: Budget config, `spend_state` / `update_spend`, the over-budget gate

**Files:**
- Modify: `packages/shared-types/src/config.ts` (`SpendConfig`, `DEFAULT_SPEND_CONFIG`, `YuriConfig.spend?`, `DEFAULT_CONFIG.spend`), `apps/daemon/src/config.ts` (`spend: { ...DEFAULT_CONFIG.spend, ...raw.spend }` beside the `usage:` line), `apps/daemon/src/config.test.ts`, `apps/daemon/src/approvals.ts` (`ApprovalNeed.kind` gains `'over_budget'`), `apps/daemon/src/server.ts`, `CLAUDE.md` §3/§4
- Create: `apps/daemon/src/spend/guard.ts`, `apps/daemon/src/spend/guard.test.ts`

**Interfaces:**
- Produces:
  - `interface SpendConfig { dailyBudgetUsd?: number }`, `DEFAULT_SPEND_CONFIG: SpendConfig = {}`.
  - Daemon → UI `{ type: 'spend_state', state: SpendState }` (broadcast; also in the join snapshot). UI → daemon `{ type: 'get_spend' }` (answered with `spend_state` to the asker) and `{ type: 'update_spend', dailyBudgetUsd: number | null }` (`null` clears; ≤ 0 or > 1000 is rejected with an `error` message; saves via `saveConfig()` and re-broadcasts).
  - `class SpendGuard { constructor(ledger: SpendLedger, getBudget: () => number | null, kv: { get(k: string): string | null; set(k: string, v: string): void }, now?: () => number); needsAsk(): boolean; acknowledge(): void }` — `needsAsk()` is true only when a budget is set, today's cost ≥ the budget, and today has not been acknowledged; `acknowledge()` stores today's day key under kv `spend_ack_day`.
- `server.ts` wiring: build `SpendStore`, `SpendLedger`, `SpendGuard`; set `opencodeBrain.onSpend = jobManager.onSpend = r => ledger.record(r)`; `ledger.onChange` → broadcast `spend_state`; log `activityLog.record({ kind: 'system', status: 'info', title: 'spend · over today\'s budget' })` the first time a day crosses it.
- Gate at the start of a think and of a non-routine `dispatch`: if `guard.needsAsk()`, request an approval `{ kind: 'over_budget', once: true, action: "You're over today's $Y.YY budget. Start this anyway?", target: <task label> }`. `once` → `acknowledge()` and start. `reject` or timeout → do not start; the tool returns `You're over today's budget, so I didn't start it.` No window open → start anyway and log `spend · over budget, started anyway (no window open)`. Routine runs never ask.

- [ ] **Step 1: Write failing tests:** `config.test.ts` — `loadConfig().spend` equals `{}`; a written `{ spend: { dailyBudgetUsd: 3 } }` loads as 3. `guard.test.ts` — no budget → false; under → false; at/over → true; after `acknowledge()` → false until the next local day (fake clock past midnight → true).
- [ ] **Step 2: Run** `cd apps/daemon && npx vitest run src/config.test.ts src/spend/guard.test.ts` → FAIL.
- [ ] **Step 3: Implement** config and guard; `pnpm --filter @yuri/shared-types build`.
- [ ] **Step 4: Wire `server.ts`** as above. If `lib/approval-group-keys.fixture.ts` enumerates kinds, add an `over_budget` case (it groups by `who` like other Yuri cards).
- [ ] **Step 5: Run** `pnpm --filter @yuri/daemon test` → PASS and daemon `tsc --noEmit` clean; update CLAUDE.md §4 messages and §3 file rows.
- [ ] **Step 6: Stop for review.**

### Task 7: Spend pill and Spending panel (renderer)

**Files:**
- Create: `apps/desktop-ui/src/renderer/lib/spend.ts`, `lib/spend.test.ts`, `stores/spend.ts`, `components/home/SpendPill.tsx`, `components/home/SpendPanel.tsx`, `styles/home.css`
- Modify: `hooks/useDaemonSocket.ts` (`case 'spend_state'`), `components/shell/TopBar.tsx` (pill between the `.top-mid` div and `<Clock/>`), `components/shell/Stage.tsx` (mount `SpendPanel`, pass `onSend`), `index.css` (`@import './styles/home.css';`)

**Interfaces:**
- Consumes: `SpendState` (mirrored as a type in `stores/spend.ts`; the renderer never imports daemon code), `useUsageStore().snapshot`, `SidePanel` (`components/ui/SidePanel.tsx`: `{ open, title, subtitle?, badge?, actions?, onClose, children }`), `useUIStore.getState().setView`.
- Produces (pure, `lib/spend.ts`):
  - `fmtUsd(n: number | null): string` → `'$2.14'`, `'$0.00'`, `null → 'not reported'`.
  - `fmtTokens(n: number): string` → `'556'`, `'640k'`, `'1.92M'`.
  - `budgetLine(spent: number, budget: number | null, period: 'day' | 'week'): { text: string; status: 'on track' | 'over budget' | null; pct: number }` — weekly budget = daily × 7; no budget → `{ text: 'No daily budget', status: null, pct: 0 }`.
  - `deltaText(today: number, usual: number | null): string` → `'↑ 18% vs your usual day'` / `'↓ 6% vs your usual day'`; `''` when usual is null or 0.
  - `freeTierPct(s: UsageSnapshot | null): number | null` — the highest `requests / limit` among entries with role `wake` or `classifier`, as a rounded percent.
  - `sparkPoints(days: { costUsd: number }[], w = 42, h = 14): string` — SVG polyline points.
- `useSpendStore`: `state: SpendState | null`, `open: boolean`, `period: 'day' | 'week'`, `setState`, `setOpen`, `setPeriod`.
- Panel contents, top to bottom (the spec's right-side panel): total, tokens and `deltaText`; budget bar + `budgetLine`; over-budget banner (exact copy, Today only); **Last 7 days** bars, today in `--acc` (`--warn` when over), with a dashed budget line placed from the bars' measured baseline; **By source** colour mix + rows `Thinks` / `Jobs` / `Claude Code jobs` / `Routines` from `bySource`, plus `Voice and memory` from `geminiTokens` with cost `free`; **Biggest today / this week** from `top`; free-tier line; note (exact copy); footer `Change daily budget` (inline number field → `update_spend`), `Open Routines`, `Open Usage`.

- [ ] **Step 1: Write failing tests** for each function: `fmtUsd(2.14) === '$2.14'`, `fmtUsd(null) === 'not reported'`, `fmtTokens(1_920_000) === '1.92M'`, `fmtTokens(640_000) === '640k'`, `budgetLine(3.4, 3, 'day').status === 'over budget'`, `budgetLine(11.8, 3, 'week').text === '$11.80 of your $21.00 weekly budget'`, `deltaText(2.14, 1.81) === '↑ 18% vs your usual day'`, `freeTierPct` with a classifier entry at 620/1000 → 62.
- [ ] **Step 2: Run** `cd apps/desktop-ui && pnpm vitest run src/renderer/lib/spend.test.ts` → FAIL.
- [ ] **Step 3: Implement** the lib, the store, and the socket case; send `get_spend` whenever `connection.link` becomes `up`.
- [ ] **Step 4: Implement** `SpendPill` (`Spend`, sparkline, cost, tokens; `data-over` when over budget) and `SpendPanel`; port the spec's `.qpill`, `.total`, `.mix`, `.srow`, `.days`, `.budline`, `.freeline` rules into `home.css` with tokens only.
- [ ] **Step 5: Run** `pnpm --filter @yuri/desktop-ui test` and `pnpm --filter @yuri/desktop-ui typecheck` → PASS.
- [ ] **Step 6: Manual check** in `pnpm dev`: the pill moves after one think; the panel opens and closes (✕, Esc); a $0.01 budget plus a think raises the over-budget card; Allow once starts it and no second card appears that day.
- [ ] **Step 7: Stop for review.**

---

# Part B — Home dashboard

### Task 8: Make room for the dashboard in the orb geometry

**Files:**
- Modify: `apps/desktop-ui/src/renderer/lib/orb.ts`, `lib/orb.test.ts`; callers `components/shell/Orb.tsx:76`, `components/shell/Mochi.tsx:92`, `lib/presence.ts:83`

**Interfaces:**
- Produces: `HOME_COMPACT_BELOW = 1180` (stage width); `homeInset(w: number): number` = `26 + (w < HOME_COMPACT_BELOW ? 272 : 304) + 24`; `target(w, h, engaged, dashboard = false)` — when `dashboard` and not engaged: `free = w − DOCK_W − homeInset(w)`, `r = max(40, min(h × 0.22, free × 0.36))`, `{ x: homeInset(w) + free / 2, y: h × 0.42, r }`. With `dashboard` false the result is unchanged, so the existing tests stay green.

- [ ] **Step 1: Write failing tests:** `target(1384, 900, false, true)` → `x === 635`, `r === 198`; `homeInset(1144) === 322`; `target(1384, 900, true, true)` equals the corner target.
- [ ] **Step 2: Run** `cd apps/desktop-ui && pnpm vitest run src/renderer/lib/orb.test.ts` → FAIL.
- [ ] **Step 3: Implement**; all three callers pass `dashboard = true` (the dashboard is always on at Home).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Stop for review.**

### Task 9: Home view-model libs

**Files:**
- Create in `apps/desktop-ui/src/renderer/lib/home/`: `needs-you.ts`, `in-motion.ts`, `routines-today.ts`, `lately.ts`, `next-up.ts`, `quick-actions.ts`, each with a `.test.ts`

**Interfaces (pure; `now` passed in):**
- `needsYou(q: { approvals: ApprovalRequest[]; questions: WatchedRequestUI[]; routines: RoutineViewUI[]; now: number }): NeedsItem[]`; `NeedsItem = { id: string; kind: 'approval' | 'question' | 'result'; who: string; text: string; command?: string; at: number }`. Approvals: `who` via `approvalWho()`, `text` = `action`, `command` = `target ?? patterns[0]`. Questions: `title`. Results: routines whose `lastRun.status === 'ready'` finished today (`text` = first line of `summary`). Order approvals, questions, results; oldest first within each.
- `inMotion(q: { jobs: JobInfo[]; sessions: NotchSession[]; now: number }): MotionRow[]`; `MotionRow = { id: string; initials: 'Y' | 'CC' | 'OC' | 'AG' | 'HM'; name: string; sub: string; tag: 'running' | 'waiting' | 'idle'; startedAt: number }`. Running jobs → `Y`, `name = brief ?? task`, `sub = "Yuri · <agent> job · <m>m"`. Sessions with `source === 'user'` and state not `done` → `claude→CC, opencode→OC, antigravity→AG, hermes→HM`; `tag = pending.length > 0 ? 'waiting' : state === 'working' ? 'running' : 'idle'`. Waiting first, then running, then idle; max 5.
- `routinesToday(q: { routines: RoutineViewUI[]; now: number }): TodayRow[]`; `TodayRow = { time: string; name: string; status: string; tone: 'good' | 'quiet' | 'next' | 'now' | 'failed'; at: number }` — today's last runs (`ready` → `Ready · <summary first line>`; `delivered` via `quiet` → `Checked · all normal`; `failed` → `Failed`), each `nextRunAt` that falls today (`Next · in 3h 12m`), and one `now` row; sorted by time.
- `lately(q: { routines: RoutineViewUI[]; jobs: JobInfo[] }): { kind: 'Routine' | 'Job'; title: string; when: number }[]` — newest first, max 3.
- `nextUp(events: CalendarEvent[], now: number): { next: CalendarEvent | null; later: CalendarEvent[]; inText: string }` (`CalendarEvent` from Task 11) — ended events skipped; `later` max 2; `inText` `in 42 min`, `in 2h 5m`, or `now`.
- `quickActions(stored: string[] | null, routines: RoutineViewUI[]): string[]` — `stored ?? ['Brief me', 'What did I miss?', 'Plan my afternoon']`, plus `Run <name>` for the first enabled routine; de-duplicated; max 6.

- [ ] **Step 1: Write failing tests** with the spec's sample data: a Claude session with one pending approval → `{ initials: 'CC', tag: 'waiting' }`, sorted first; an ended event is skipped; a quiet delivered run reads `Checked · all normal`; `quickActions(null, [])` returns the three defaults.
- [ ] **Step 2: Run** `cd apps/desktop-ui && pnpm vitest run src/renderer/lib/home` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Stop for review.**

### Task 10: Skip a routine's run today

**Files:**
- Modify: `apps/daemon/src/routines/runner.ts` (public `skipToday(id: string, now?: number): { ok: boolean; error?: string }` over the internal `recordSkip`), `apps/daemon/src/routines/service.ts`, `apps/daemon/src/routines/ws-contract.ts` (UI→daemon `skip_routine_today { id, requestId? }`, same reply rules as `pause_routine`: success shows in `routines_state`, failure as `routine_op_result`), `server.ts handleRoutineMessage`, `CLAUDE.md` §4 Routines messages
- Test: `apps/daemon/src/routines/runner.test.ts`, `apps/daemon/src/routines/ws-contract.test.ts`

- [ ] **Step 1: Write failing tests:** a daily 18:00 routine at 14:48 → `skipToday` writes one `skipped` run and `nextRunAt` becomes tomorrow 18:00; a routine with no run left today → `{ ok: false, error: 'Nothing left to skip today' }`; a running routine → `{ ok: false, error: "It's already running" }`; `parse` accepts `skip_routine_today`.
- [ ] **Step 2: Run** `cd apps/daemon && npx vitest run src/routines` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Stop for review.**

### Task 11: Calendar glance

**Files:**
- Create: `apps/daemon/src/home/calendar-glance.ts`, `apps/daemon/src/home/calendar-glance.test.ts`, `apps/daemon/src/home/__fixtures__/get-events.txt`, `apps/desktop-ui/src/renderer/stores/calendar.ts`
- Modify: `apps/daemon/src/server.ts` (start after connectors settle; join snapshot; `get_calendar_glance`), `hooks/useDaemonSocket.ts`, `CLAUDE.md` §4

**Interfaces:**
- Consumes: `hub.callTool(name: string, args: Record<string, unknown>, who: Consumer): Promise<{ ok: boolean; text: string }>` with `name = 'google-calendar__get_events'` and `who = 'Yuri'` (a `get_*` tool is a free read, so no card); `hub.views()` for the `google-calendar` status; `hub.tools()` for the tool's `inputSchema`.
- Produces: `CalendarEvent = { id: string; title: string; start: number; end: number; where?: string; people?: number; link?: string }` (also declared in `stores/calendar.ts`); `parseEvents(text: string): CalendarEvent[]`; `CalendarGlanceState = { status: 'ok' | 'not_connected' | 'error'; events: CalendarEvent[]; fetchedAt: number | null; error?: string }`; `class CalendarGlance { constructor(hub: Pick<ConnectorHub, 'callTool' | 'views' | 'tools'>, onChange: (g: CalendarGlanceState) => void, now?: () => number); start(): void; refresh(): Promise<void>; stop(): void }` — refreshes every 10 minutes, when `google-calendar` becomes `connected`, and on `get_calendar_glance`; range now → the end of tomorrow (local). Daemon → UI `{ type: 'calendar_glance', glance }` (broadcast + join snapshot); UI → daemon `{ type: 'get_calendar_glance' }`. Renderer `useCalendarStore`: `glance: CalendarGlanceState | null`, `setGlance`.

- [ ] **Step 1: Capture the real format (needs the maintainer's signed-in Google connector).** Log `hub.tools()`'s `inputSchema` for `google-calendar__get_events` (time-range argument names, max results, whether `user_google_email` is required) and one call's `text`. Save the text, with titles, emails and links replaced by placeholders, as `__fixtures__/get-events.txt`; record the argument names in a comment at the top of `calendar-glance.ts`. Do not guess the format.
- [ ] **Step 2: Write failing tests:** `parseEvents(fixture)` returns its timed events with numeric `start`/`end`; all-day events are dropped; garbage returns `[]`; a fake hub with `google-calendar` `not_installed`, `needs_auth` or absent emits `{ status: 'not_connected', events: [] }` and never calls `callTool`; `callTool` → `{ ok: false }` emits `status: 'error'` and keeps the previous events.
- [ ] **Step 3: Run** `cd apps/daemon && npx vitest run src/home/calendar-glance.test.ts` → FAIL.
- [ ] **Step 4: Implement**, wire `server.ts`, add the store and the socket case; send `get_calendar_glance` when the link comes up.
- [ ] **Step 5: Run** daemon and desktop-ui tests and typechecks → PASS.
- [ ] **Step 6: Stop for review.**

### Task 12: Day dial geometry and its actions

**Files:**
- Create: `apps/desktop-ui/src/renderer/lib/home/day-dial.ts`, `lib/home/day-dial.test.ts`

**Interfaces:**
- Produces:
  - `RING = 1.32` (ring radius in orb radii); `hourAngle(h: number): number` (0 h at the top, clockwise); `pointAt(cx: number, cy: number, r: number, h: number): [number, number]`; `arcPath(cx: number, cy: number, r: number, fromH: number, toH: number): string`.
  - `type DialItem = { kind: 'now'; h: number } | { kind: 'routine'; h: number; routine: RoutineViewUI; state: 'ready' | 'quiet' | 'next' | 'failed' } | { kind: 'event'; from: number; to: number; event: CalendarEvent }`.
  - `dialItems(q: { routines: RoutineViewUI[]; events: CalendarEvent[]; now: number }): DialItem[]` — a routine at its last run time today and/or its `nextRunAt` if today; events clipped to today.
  - `hitDial(items: DialItem[], q: { dx: number; dy: number; r: number; now: number }): DialItem | { kind: 'empty'; h: number } | null` — `null` outside the band `|dist − r·RING − 4| ≤ 16`; `now` within 0.35 h, routines within 0.4 h, events by span ± 0.1 h; otherwise empty, snapped to 15 minutes.
  - `scheduleFor(h: number, now: number): { at: string; tomorrow: boolean }` — local `YYYY-MM-DDTHH:MM`; an hour at or before now goes to tomorrow.
  - `briefMeInput(e: CalendarEvent, now: number): RoutineInputUI | null` — `{ name: 'Brief: <title>', instruction: 'Brief me for "<title>" at <HH:MM>: who\'s in it and what I should know from my notes and recent email.', schedule: { type: 'once', at: <start − 10 min> }, delivery: 'now', allowChanges: false }`; `null` when that time has passed.
  - `scheduleInput(text: string, h: number, now: number, repeat: 'once' | 'daily'): RoutineInputUI` — name = the first 40 characters of `text`; `once` uses `scheduleFor`; `daily` uses `{ type: 'daily', time: 'HH:MM' }`; delivery `now`; `allowChanges: false`. (`RoutineInputUI` mirrors the daemon's `RoutineInput`; reuse the type `stores/routines.ts` already sends with `create_routine` if there is one.)

- [ ] **Step 1: Write failing tests:** `hourAngle(0) === -Math.PI / 2`; `hitDial` at the 08:00 point returns the 08:00 routine; a point 30 px inside the ring returns `null`; `scheduleFor(10.25, <14:48 today>)` → `{ tomorrow: true, at: '<tomorrow>T10:15' }`; `briefMeInput` for a 15:30 event at 14:48 has `at` ending `T15:20`; for an event starting at 14:55 it returns `null`.
- [ ] **Step 2: Run** `cd apps/desktop-ui && pnpm vitest run src/renderer/lib/home/day-dial.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Stop for review.**

### Task 13: Home components and layout

**Files:**
- Create in `apps/desktop-ui/src/renderer/components/home/`: `HomeDeck.tsx` (left column: `NextUpCard`, `NeedsYouCard`, `RoutinesTodayCard`), `NextUpCard.tsx`, `NeedsYouCard.tsx`, `RoutinesTodayCard.tsx`, `InMotionCard.tsx`, `LatelyCard.tsx`, `QuickChips.tsx`, `DayDial.tsx`, `HomePopover.tsx`
- Modify: `components/shell/Home.tsx` (adds the deck, the right column, the dial and the chips; keeps `.mutering`, `.naming`, `.mutenote`; drops `.hint`), `components/shell/Stage.tsx` (pass `onSend` and `onSendText` to `Home`), `lib/bus.ts` (`BusName` gains `'yuri-quick-actions'`), `styles/home.css`, `styles/shell.css` (`.naming` sits under the ring: `top: calc(var(--orb-y) + var(--orb-r) * 1.32 + 30px)` instead of `bottom: 96px`)

**Interfaces:**
- Consumes: Tasks 8, 9, 11 and 12; `usePermissionsStore` (`pendingApprovals`, `markSending`), `useAgentWatchStore` (`questions`, `sessions`), `useRoutinesStore`, `useJobsStore` (`visibleJobs`), `useCalendarStore`, `useUIStore`. The dial uses `target(w, h, false, true)` for its centre and radius, recomputed on resize (it is hidden while a view is open, so the resting position is enough).
- Actions (exact messages):
  - Needs you: Allow once / Reject → `markSending(id)` then `{ type: 'permission_reply', id, reply: 'once' | 'reject' }`.
  - Dial routine: Run now → `run_routine_now {id}`; Pause → `pause_routine {id}`; Skip today → `skip_routine_today {id}`; Open result / Edit → `setView('routines')`.
  - Dial event: `Brief me at HH:MM` → `create_routine { requestId, input: briefMeInput(e, now) }` (button hidden when null); `Open in Calendar` → opens `e.link` in the browser (hidden when there is no link).
  - Dial empty hour: `Schedule` / `Repeat daily…` → `create_routine { requestId, input: scheduleInput(...) }`; a `routine_op_result` error for that `requestId` shows inside the popover.
  - Next up when `glance.status !== 'ok'` → `Connect Google Calendar` → `setView('integrations')`.
  - Chips → `onSendText(text)`; `+` opens an inline field; the list is saved to `localStorage['yuri_quick_actions']` (inside try/catch) and posted on `yuri-quick-actions`.
- Visuals follow the spec: left column 304 px (272 px below `HOME_COMPACT_BELOW`), right column 432 px at `right: 18px; top: 72px`, hidden below `HOME_COMPACT_BELOW`; everything fades with `data-away` when a view opens; dial ticks, 00/06/12/18 labels, faint day-so-far arc, event arcs, routine dots and the now hand as in the spec's `drawDial`; the `?` guide with the spec's five lines. Only the ring band takes pointer events; Esc closes popovers; with a popover open, ← → step through `dialItems` in time order.

- [ ] **Step 1: Implement** the components and styles.
- [ ] **Step 2: Run** `pnpm --filter @yuri/desktop-ui typecheck` and `pnpm --filter @yuri/desktop-ui test` → PASS.
- [ ] **Step 3: Manual check** in `pnpm dev` at 1440×900 and 1200×760 beside the spec: cards, dial and chips match; the right column hides when compact; opening any rail view fades Home and moves her to the corner; the Mochi avatar still sits in the free space; each dial action sends its message (check the daemon log); scheduling at a past hour creates tomorrow's routine.
- [ ] **Step 4: Stop for review.**

### Task 14: Whole-feature verification and docs

- [ ] **Step 1:** From the repo root, `pnpm typecheck && pnpm test && pnpm build` → all green; paste the summary lines.
- [ ] **Step 2:** Add CLAUDE.md §3 rows for `spend/*`, `brain/usage-tally.ts`, `home/calendar-glance.ts`, `components/home/*`, `lib/home/*`, `lib/spend.ts`, `stores/{spend,calendar}.ts`.
- [ ] **Step 3:** End-to-end in the running app (CLAUDE.md §10): voice on, ask something that makes her think → the Spend pill moves; run a routine → Routines today and the dial update; a delegated Claude Code job shows under `Claude Code jobs` with its cost; with Google Calendar disconnected, Home still renders and offers Connect.
- [ ] **Step 4: Stop for review.** State plainly anything not verified.
