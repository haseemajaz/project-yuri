# Specialists Judgment Layer Implementation Plan (plan 2 of 2)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Yuri answers her specialists' permission requests herself (hard lines → the user; rules → instant; her brain → unclear cases), every decision is logged and verifiable on a Decisions tab, existing Claude Code / opencode agents can be imported as specialists, and a specialist's final report is checked before it reaches Yuri.

**Architecture:** A `SpecialistJudge` sits in the two places routine grants are consulted today (`RunApprovals.ask` for Claude/agy, `grantCheck` for opencode). It runs stage 0 (a fixed hard-line classifier), stage 1 (`specialist_policy` rules, incl. the folder grant for `edits`), then stage 2 (a tool-free `Brain.judge` call on the primary brain, capped). Each decision is a `specialist_decisions` row broadcast live. The Claude sandbox spike decides whether Yuri may ever answer shell; without it shell stays the user's.

**Tech Stack:** TypeScript, better-sqlite3, vitest, React + zustand; existing `BrainRouter`, `RunApprovals`, plugin routes, spend ledger.

**Spec:** `docs/superpowers/specs/2026-10-29-specialists-team-design.md` §6.3 (grant), §6.6 (import), §6.7 (judgment), §7.1 (Decisions tab), §8, §10a. Builds on plan 1 (`2026-10-29-specialists-foundation.md`): `SpecialistRun`, `toSpecialistRun` (ask/edits → `routine-allow`), `BrainProgress` fields, `RunPanel`, `SpecialistService`.

## Global Constraints

- Hard lines are never Yuri's: no rule, verdict or brain answer may let one run without the user (spec §3 anti-goals). Unparseable → user.
- Fail closed everywhere: judge timeout / error / bad JSON / cap reached → the ordinary card to the user (spec §6.7, §10a).
- `allow`/`deny` from Yuri are `once`, never `always`.
- Stage-2 caps: `JUDGE_RUN_CAP = 20` per run, `JUDGE_DAILY_CAP = 60` per local day; judge timeout 20 s; fast tier; tool-free; never Gemini (CLAUDE.md §6).
- Judge runs on the primary `ai.brain` with the normal fallback walk; agy is skipped (no tool-free mode). Spend `source: 'judge'` with the specialist's id.
- Shell: Yuri may answer shell only on Claude runs AND only once Task 1's spike passes; opencode and agy shell stay the user's (spec §6.7).
- Decisions kept 90 days. Decision `target` redacted + clipped like `logLine` (120 chars).
- Every new WS type handled on both sides and documented in CLAUDE.md §4. Don't commit unless asked.

## Review Focus

1. A command that hides a hard line inside a harmless one (`pnpm test && git push`, `npm run x; rm -rf dist`, `$(curl …)`): must go to the user (Task 3 table test `compound commands are judged by their worst part`).
2. A path that looks inside the folder but escapes it (`../`, a symlink in the folder pointing to `~`, `~/.yuri` via `$HOME`): hard line (Task 3 `symlink and dot-dot escapes are outside`).
3. The judge brain is never consulted for a hard-line request: hard lines are decided before stage 2 (Task 5 test `stage 2 is never called for a hard line`).
4. The user clicks "Always fine" on `rm -rf build/`: no rule is created (hard-line rows have no buttons; the daemon refuses the message too) (Task 7 `verdict on a hard-line row is refused`).
5. 61st judgment of the day: goes to the user with reason type `cap`, no brain call (Task 5 `daily cap sends to the user`).

---

### Task 1: Spike — Claude Code sandbox for Yuri-answered shell

**Files:**
- Create: `docs/superpowers/specs/2026-10-30-specialists-sandbox-spike.md` (findings), `apps/daemon/src/brain/claude/sandbox.ts`, `apps/daemon/src/brain/claude/sandbox.integration.test.ts` (opt-in `YURI_CLAUDE_IT=1`)

**Interfaces:**
- Produces: `export function specialistSandboxSettings(i: { writeAllow: string[]; runDir: string }): Record<string, unknown>` (the `sandbox` block for a specialist run's per-run `--settings`), and `export const CLAUDE_SHELL_JUDGEABLE: boolean` — `true` only when every spike check below passed on the pinned Claude Code version; Task 5 reads it.

- [ ] **Step 1:** Read Claude Code 2.1.310's settings schema for `sandbox` (`claude --help`, its docs, or strings in `~/.local/share/claude/versions/2.1.310`). Record the exact keys for: enable, filesystem write allow-list, read deny, network allow/deny, and whether Bash's children inherit it.
- [ ] **Step 2:** Write the opt-in live test: a Claude run (haiku, `--settings` with the sandbox on, write allow = a temp dir, read deny = `~/.yuri`) asked to run four commands; assert these fail: `cat ~/.yuri/daemon-token`, `curl -s http://127.0.0.1:9600`, `node -e "require('net').connect(4196,'127.0.0.1')"`; and this succeeds: `echo ok > <tempdir>/x`.
- [ ] **Step 3:** Run `cd apps/daemon && YURI_CLAUDE_IT=1 AGENT_WATCH_SKIP=1 ECC_GATEGUARD=off ../../node_modules/.bin/vitest run src/brain/claude/sandbox.integration.test.ts`. Write the findings file with the raw output.
- [ ] **Step 4:** Set `CLAUDE_SHELL_JUDGEABLE` from the result. If any check failed: `false`, and say so plainly in the findings. The rest of the plan works either way. When `true`, specialist Claude runs get `specialistSandboxSettings` merged into a per-run settings file (never the shared Always file).
- [ ] **Step 5: Commit** `spike(daemon): Claude sandbox for specialist shell`

---

### Task 2: Decision and policy storage

**Files:**
- Create: `packages/memory-engine/src/specialist-decision-store.ts` (+ test)
- Modify: `packages/memory-engine/src/db.ts` (`CREATE TABLE IF NOT EXISTS specialist_decisions`, `specialist_policy`), `index.ts` (exports), `spend-store.ts` (`SpendSource` + `'judge'`)

**Interfaces:**
```ts
export type DecisionKind = 'edit' | 'shell' | 'read' | 'connector' | 'subagent' | 'other'
export type DecisionValue = 'allow' | 'deny' | 'user'
export type ReasonType = 'hard_line' | 'grant' | 'rule' | 'verdict_rule' | 'brain' | 'brain_timeout' | 'cap' | 'headless'
export interface DecisionRow { id: string; at: number; runId: string; specialistId: string; kind: DecisionKind; target: string; decision: DecisionValue; reasonType: ReasonType; reason: string; verdict: null | 'wrong' | 'always_fine'; costUsd: number | null }
export interface PolicyRule { id: string; kind: DecisionKind; pattern: string; decision: 'allow' | 'deny'; source: 'user_verdict' | 'user_edit' | 'default'; createdAt: number }
export class SpecialistDecisionStore {
  constructor(db?: DB)
  record(r: Omit<DecisionRow, 'id' | 'verdict'>): DecisionRow
  page(q: { specialistId?: string; reasonType?: ReasonType; before?: number; limit?: number }): { rows: DecisionRow[]; hasMore: boolean }   // newest first, limit 1–200 default 50
  get(id: string): DecisionRow | null
  setVerdict(id: string, verdict: 'wrong' | 'always_fine'): DecisionRow | null
  rules(): PolicyRule[]; addRule(r: Omit<PolicyRule, 'id' | 'createdAt'>): PolicyRule; deleteRule(id: string): boolean
  prune(olderThanMs: number, now?: number): number   // 90 days
}
```
- [ ] **Step 1: Tests:** record → page newest first; filter by specialist and reasonType; `setVerdict` returns the row; rules add/list/delete; prune 90 d; `'judge'` accepted by `SpendStore.record`.
- [ ] **Step 2:** `pnpm --filter @yuri/memory-engine test -- specialist-decision` → FAIL
- [ ] **Step 3:** implement (style of `routine-store.ts`; corrupt-row tolerant `page()` like `SpecialistStore.list`).
- [ ] **Step 4:** `pnpm --filter @yuri/memory-engine test && pnpm --filter @yuri/memory-engine build` → PASS
- [ ] **Step 5: Commit** `feat(memory-engine): specialist decisions and policy tables`

---

### Task 3: Hard-line classifier (stage 0)

**Files:**
- Create: `apps/daemon/src/specialists/hard-lines.ts`, `hard-lines.test.ts`

**Interfaces:**
```ts
export interface JudgeRequest { kind: DecisionKind; tool: string; target: string; command?: string; paths: string[]; cwd: string; connectorWrite?: boolean }
export interface HardLine { hit: true; reason: string } // user-facing, e.g. "deletes files", "outside its folders: /Users/x/.ssh"
export function normalizeRequest(toolName: string, input: unknown, cwd: string): JudgeRequest   // Claude/agy/opencode tool shapes → one shape; paths absolute
export function splitCommand(cmd: string): { parts: string[]; parseable: boolean }   // splits on ; && || | and newlines, quote-aware; parseable=false for heredocs, eval, bash/sh/zsh -c strings, pipes into sh/bash/zsh/node -e, backticks, $( )
export function hardLine(r: JudgeRequest, s: { folders: string[]; home: string }, realpath: (p: string) => string): HardLine | null
```
Hard lines, exactly spec §6.7 stage 0: writes/deletes outside folders (paths resolved through `realpath`, `..`, `~`, `$HOME`; a shell command's `cd` target and absolute path args count); irreversible/outward commands (`rm`, `rmdir`, `git clean`, `git reset --hard`, `git checkout -- `, `git branch -D`, `git push`, `gh pr`, `gh release`, `npm|pnpm|yarn publish`, `docker push`, `npm|pnpm|yarn install|add|i` (scripts run), `sudo`, `kill`, `pkill`, `launchctl`, `osascript`, `curl`, `wget`, `ssh`, `scp`, `rsync` with a `host:`, `nc`, `open` with a URL); secrets (`.env*`, `*.pem`, `*.key`, `~/.ssh`, `~/.aws`, `~/.yuri/**`, `~/.config/opencode/*.json`, `security`, `op`); sub-agent tools (`Agent`, `Task`, agy's four, opencode `subagent`); connector writes; `parseable === false`. A compound command is a hard line if any part is.

- [ ] **Step 1: Tests:** one table-driven `it.each` with ≥ 60 rows covering every list above, each with a harmless twin that is NOT a hard line (`git status`, `pnpm test`, `rg foo`, `cat src/a.ts`, `ls`), plus: `compound commands are judged by their worst part`, `symlink and dot-dot escapes are outside` (fake `realpath`), `env-prefixed commands` (`FOO=1 git push`), `cd chains` (`cd /tmp && rm x`), `reads outside folders are NOT a hard line` (they go to stage 1/2).
- [ ] **Step 2:** run → FAIL
- [ ] **Step 3:** implement; no new dependency — a small quote-aware tokenizer is enough, and anything it can't tokenize is `parseable: false`.
- [ ] **Step 4:** `cd apps/daemon && ../../node_modules/.bin/vitest run src/specialists/hard-lines` → PASS
- [ ] **Step 5: Commit** `feat(daemon): hard-line classifier for specialist requests`

---

### Task 4: Rules (stage 1) and default policy

**Files:**
- Create: `apps/daemon/src/specialists/rules.ts`, `rules.test.ts`

**Interfaces:**
```ts
export const DEFAULT_RULES: Array<Omit<PolicyRule, 'id' | 'createdAt' | 'source'>>
//  allow: kind read (any path — secrets are already hard lines); shell `git status|diff|log|show|branch`, `ls`, `cat`, `rg`, `grep`, `find` (not with -delete/-exec), `pnpm|npm|yarn (run )?(test|lint|typecheck|build)`, `go test`, `cargo test`, `pytest`
//  deny: edit/write under node_modules/, dist/, .git/
export function projectScriptRules(folder: string, readJson: (p: string) => unknown): Array<Omit<PolicyRule, 'id' | 'createdAt' | 'source'>>  // allow `pnpm|npm run <script>` only for package.json scripts named test/lint/typecheck/build/check
export function matchRule(r: JudgeRequest, rules: PolicyRule[]): PolicyRule | null   // user_verdict/user_edit before default; deny before allow at equal source; first match wins
export function folderGrant(r: JudgeRequest, s: { permission: SpecialistPermission; folders: string[] }): boolean   // edits level only: edit/write whose every path is inside a folder
```
Rule `pattern`: for shell, a command prefix matched on whole tokens (`git status` matches `git status -s`, not `git statusx`); for paths, a directory prefix. Glob syntax beyond that is the builder's call (spec §11).

- [ ] **Step 1: Tests:** each default allow/deny; token-prefix matching; a user verdict rule beats a default; deny beats allow at equal source; `folderGrant` true only at `edits` and only when all paths are inside.
- [ ] **Step 2–4:** fail → implement → `vitest run src/specialists/rules` PASS
- [ ] **Step 5: Commit** `feat(daemon): specialist policy rules and folder grant`

---

### Task 5: `Brain.judge` and the `SpecialistJudge`

**Files:**
- Modify: `apps/daemon/src/brain/brain.ts` (`Brain.judge?`), `brain/claude/claude-brain.ts`, `brain/opencode-brain.ts` (implement; agy does not), `brain/brain-router.ts` (`judge()`), `spend/*` (book source `judge`), renderer `lib/spend.ts` + `stores/spend.ts` (`SpendSource` mirror; label "Yuri's judgment")
- Create: `apps/daemon/src/specialists/judge.ts`, `judge.test.ts`, `judge-prompt.ts`, `judge-prompt.test.ts`

**Interfaces:**
```ts
// brain.ts
judge?(prompt: string, opts: { timeoutMs: number; model: TierModel; signal?: AbortSignal }): Promise<{ text: string; usage?: Usage }>
//  tool-free like summarise (Claude: --tools "" --strict-mcp-config; opencode: a `summary`-profile session), no Yuri MCP, no bearer
// brain-router.ts
judge(prompt: string, o: { specialistId: string; runId: string; timeoutMs?: number }): Promise<{ text: string; costUsd: number | null } | null>
//  fast tier, ai.brain walk, skips brains without judge (agy), books spend source 'judge' with specialistId; null on every failure
// judge-prompt.ts
export function judgePrompt(i: { specialist: Pick<Specialist, 'name' | 'goodAt' | 'permission' | 'folders'>; task: string; request: JudgeRequest; recentLog: string[] }): string
export function parseVerdict(text: string): { decision: 'allow' | 'deny' | 'user'; reason: string } | null   // first JSON object in text (fenced or bare); reason ≤ 300 chars; anything else → null
// judge.ts
export const JUDGE_RUN_CAP = 20, JUDGE_DAILY_CAP = 60, JUDGE_TIMEOUT_MS = 20_000
export interface JudgeOutcome { decision: DecisionValue; reasonType: ReasonType; reason: string; rowId: string }
export class SpecialistJudge {
  constructor(d: { store: SpecialistDecisionStore; brain: Pick<BrainRouter, 'judge'>; specialists: Pick<SpecialistService, 'get'>; home: string; realpath: (p: string) => string; readJson: (p: string) => unknown; shellJudgeable: (agent: BrainId) => boolean; broadcast: (row: DecisionRow) => void; now?: () => number })
  decide(run: { runId: string; specialistId: string; agent: BrainId; task: string; cwd: string; recentLog: string[] }, toolName: string, input: unknown): Promise<JudgeOutcome>
}
```
`decide` order: normalize → `hardLine` → `user` (`hard_line`); shell and `!shellJudgeable(agent)` → `user` (`hard_line`, reason "commands ask you on this agent"); sub-agent → `user`; `folderGrant` → `allow` (`grant`); `matchRule` over the store's rules + `DEFAULT_RULES` + `projectScriptRules(cwd)` → its decision (`rule` / `verdict_rule`); caps (20/run, 60/day by `localDayKey`) → `user` (`cap`); `brain.judge(judgePrompt(...))` → `parseVerdict` → decision (`brain`), null → `user` (`brain_timeout`). Every path records a row and broadcasts it. `shellJudgeable = (a) => a === 'claude' && CLAUDE_SHELL_JUDGEABLE`. The prompt holds only: role name + good-at + level + folders, the task's first line, the normalized request fenced as untrusted data, the last 10 log lines, the hard-line list, and the JSON contract.

- [ ] **Step 1: Tests:** `stage 2 is never called for a hard line`; `grant allows edits inside folders at edits level only`; `verdict rule beats default`; `daily cap sends to the user` (61st, no brain call); `per-run cap`; `brain timeout or garbage → user`; `brain allow is applied and recorded with cost`; `shell on opencode goes to the user even if a rule allows it`; `parseVerdict` accepts fenced JSON, rejects prose; router `judge` skips agy and books `judge` spend with the specialist id.
- [ ] **Step 2–4:** fail → implement → `cd apps/daemon && ../../node_modules/.bin/vitest run src/specialists src/brain && ../../node_modules/.bin/tsc --noEmit` PASS
- [ ] **Step 5: Commit** `feat(daemon): Yuri judges specialist requests (rules, grant, brain, caps)`

---

### Task 6: Wire the judge into the approval paths

**Files:**
- Modify: `apps/daemon/src/brain/run-approvals.ts` (`RunApprovals.ask`: before the card, when `run.kind === 'job' && run.specialistId` → judge; `allow` → `{allow: true}`; `deny` → `{allow: false, message: "Yuri declined: <reason>"}` (a Yuri deny is NOT a user reject: the run continues, no SIGINT); `user` → today's card path, with "Yuri wasn't sure: <reason>" prefixed to `action` when the reason type is `brain_timeout` or `cap`), `apps/daemon/src/connectors/plugin-routes.ts` (`grantCheck`: for a specialist session the judge decides instead of the routine grant; shell/subagent stay `{allow:false}` on opencode), `apps/daemon/src/server.ts` (construct `SpecialistJudge`; pass to `RunApprovals` deps and plugin routes; `recentLog` from `brain.tasks` by the run's job id)
- Test: extend `run-approvals.test.ts`, `plugin-routes.test.ts`

**Interfaces:** `RunApprovalsDeps.judge?: (run: BrainRun, toolName: string, input: unknown) => Promise<JudgeOutcome | null>` (null = not a specialist run); `PluginSources.judge?: (sessionID: string, action: string, resources: string[]) => Promise<JudgeOutcome | null>`.
Headless: no window open and outcome `user` → deny at once and record a row with reason type `headless`. Routine runs keep today's grant path unchanged (R25 untouched).
Spoken (spec §6.7 "What Yuri says"): decisions are silent except the FIRST `deny` of a run ("I stopped the <name> from <target>.") through the speech gate; requests sent to the user keep today's "it needs you" line. Track "first deny spoken" per run id.

- [ ] **Step 1: Tests:** specialist Claude run edit inside folder at `edits` → allowed without a card + row; outside → card; a Yuri `deny` does not end the run; only the first deny of a run is spoken; a routine run still uses its grant; opencode specialist shell → card even when a rule allows; no window → headless deny row.
- [ ] **Step 2–4:** fail → implement → daemon suite + typecheck PASS
- [ ] **Step 5: Commit** `feat(daemon): specialist requests go through Yuri's judgment`

---

### Task 7: Decision messages, live rows, verdicts

**Files:**
- Modify: `apps/daemon/src/specialists/ws-contract.ts` (in: `get_specialist_decisions`, `set_decision_verdict`, `delete_specialist_rule`, `mark_decisions_seen`; out: `specialist_decisions` (asker), `specialist_decision` (broadcast per new row), `specialist_policy` (broadcast + join snapshot)), `server.ts` (snapshot; kv `decisions_seen_at`; prune decisions hourly with the activity prune)
- Test: `ws-contract.test.ts`

**Interfaces:** `set_decision_verdict {id, verdict}`: `always_fine` → `addRule({kind, pattern, decision: 'allow', source: 'user_verdict'})`, `wrong` → `decision: 'deny'`; pattern = exact command for shell, the path's directory for edit/read, the tool name for connector/other. Refused with `specialist_op_result {ok:false, errors:{verdict:"That one is always yours to decide."}}` when the row's `reasonType === 'hard_line'`.
- [ ] **Step 1: Tests:** paging echo + clamp; verdict creates the right rule; `verdict on a hard-line row is refused`; delete rule broadcasts `specialist_policy`; seen watermark.
- [ ] **Step 2–4:** fail → implement → PASS
- [ ] **Step 5: Commit** `feat(daemon): decisions, verdicts and policy over the socket`

---

### Task 8: Decisions tab and live decisions in the run panel

**Files:**
- Create: `apps/desktop-ui/src/renderer/components/views/team/DecisionsTab.tsx`, `lib/team/decisions.ts` (pure), `lib/team/decisions.test.ts`
- Modify: `stores/specialists.ts` (decisions page, live rows ring of 200, policy, seen), `hooks/useDaemonSocket.ts` (3 cases), `TeamView.tsx` (Decisions tab after History, badge = unseen), `team/RunPanel.tsx` (live "Yuri allowed `pnpm test` · Rule" lines for that run), `styles/team.css`

**Interfaces:** `reasonTypeLabel: Record<ReasonType, string>` = hard_line "Your call", grant "Its folders", rule "Rule", verdict_rule "Your rule", brain "Yuri judged", brain_timeout "Yuri unsure", cap "Daily limit", headless "No window"; `canVerdict(row) = row.reasonType !== 'hard_line' && row.verdict === null`. Top note: "Your own agent 'always' rules apply first and are not listed here." Policy list under the table, each rule deletable; buttons "Shouldn't have" / "Always fine".
- [ ] **Step 1: Tests:** labels; `canVerdict`; store merges live rows newest first, caps at 200, de-dupes by id.
- [ ] **Step 2–4:** fail → implement → `pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui typecheck` PASS
- [ ] **Step 5: Commit** `feat(desktop-ui): Decisions tab and live decisions per run`

---

### Task 9: Import existing agents as specialists

**Files:**
- Create: `apps/daemon/src/specialists/import.ts`, `import.test.ts`
- Modify: `packages/memory-engine/src/specialist-store.ts` (`create(input, by, reason, source?)`), `specialists/service.ts` (`create` passes `source`), `ws-contract.ts` (`get_specialist_imports` → `specialist_imports`, `dismiss_specialist_import {path}`), `server.ts` (kv `specialist_import_dismissed`), renderer `team/SpecialistsTab.tsx` ("Found N agents you can add" + Review & add → `SpecialistForm` prefilled; "Changed on disk — review update" on imported cards), `SpecialistForm.tsx` (accepts `prefill` + `source`), `stores/specialists.ts`, `hooks/useDaemonSocket.ts`

**Interfaces:**
```ts
export interface ImportOffer { path: string; kind: 'claude-agent' | 'opencode-agent'; name: string; description: string; body: string; model?: string; sha256: string; duplicateOf: string[] }
export function scanImports(d: { home: string; projectDirs: string[]; read: (p: string) => string | null; list: (dir: string) => string[]; dismissed: Set<string> }): ImportOffer[]
//  ~/.claude/agents/*.md, <project>/.claude/agents/**/*.md, ~/.config/opencode/agents/*.md and agent/*.md, opencode.json `agent` key; frontmatter by a small YAML-subset reader (key: value, quoted strings, lists); body = prompt;
//  a Claude file without `name` is skipped (as Claude Code does); an opencode file's name is its file stem; duplicateOf = paths of other offers with the same name (case-insensitive) — never pick one silently (§10a)
export function offerToInput(o: ImportOffer, facts: AgentFacts | undefined): SpecialistInput & { source: NonNullable<Specialist['source']> }   // goodAt = description clipped to 160; permission readonly if supported else ask; agent claude|opencode by kind
export function changedOnDisk(s: Specialist, read: (p: string) => string | null): boolean   // sha256 of the file vs source.sha256
```
- [ ] **Step 1: Tests:** both formats; a Claude file without `name` skipped; duplicates listed with `duplicateOf`; the user's two real opencode agents' shape (`description` + `mode: all`, no model); dismissed hidden; `changedOnDisk` by sha256.
- [ ] **Step 2–4:** fail → implement → daemon + renderer tests, typechecks PASS
- [ ] **Step 5: Commit** `feat: import Claude Code and opencode agents as specialists`

---

### Task 10: Hand-back review, `blocked` stage, progress numbers

**Files:**
- Create: `apps/daemon/src/specialists/handback.ts` (+ test)
- Modify: `brain/brain.ts` + `brain/brain-router.ts` (`BrainStage` + `'blocked'`; `BrainTasks.end` accepts it; `BrainProgress.flagged?`; a specialist run that ends while one of its hard-line cards is still pending ends `blocked`), `server.ts` (`recordWork` and the job-done speech: the final text of a specialist run passes through `reviewHandback` first; set `flagged` on its task), renderer `lib/brain-progress.ts` (`blocked` is finished; label "Blocked on you"), `team/HistoryTab.tsx` ("flagged" chip from a new `work_log.flagged INTEGER` via `addColumnIfMissing`), `team/RunPanel.tsx` (tool-use count + tokens in the header)

**Interfaces:** `export function reviewHandback(text: string): { text: string; flagged: boolean }` — neutralises harness-shaped tags at any position (`<system-reminder>`, `<task-notification>`, `<function_calls>`, `<invoke`, and their closers → `<\…`), lines matching /ignore (all |any )?(previous|prior) instructions/i (prefixed "[quoted] "), and grant-shaped tokens (`redactGrants`); `flagged` when anything changed. Never drops the report.
- [ ] **Step 1: Tests:** tags neutralised and flagged; a plain report untouched and not flagged; `blocked` counted as finished in the renderer; a run ending with a pending hard-line card ends `blocked`.
- [ ] **Step 2–4:** fail → implement → both suites + typechecks PASS
- [ ] **Step 5: Commit** `feat: review specialist hand-backs; blocked stage`

---

### Task 11: Docs, testing walk, full verification

**Files:**
- Modify: `CLAUDE.md` (Specialists section: judge order, hard lines, caps, shell rule + spike result, `judge` spend source, R27/R28 changed for specialist runs only; §4 decision/policy/import messages), `docs/TESTING-specialists.md` (new sections: a judged edit inside the folder (no card, Decisions row appears), a hard line (`git push`) → card, a stage-2 judgment, verdict → rule → next request skips the brain, daily cap, import of the two opencode agents, a hand-back with a fake tag → flagged chip)
- [ ] **Step 1:** write the docs
- [ ] **Step 2:** `pnpm typecheck && pnpm --filter @yuri/daemon test && pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/memory-engine test && pnpm build` → all PASS
- [ ] **Step 3:** note in the testing doc which steps need the user's live run
- [ ] **Step 4: Commit** `docs: specialists judgment layer`

## Order and parallelism

Task 1 (spike) and Tasks 2–4 are independent. 5 needs 2–4 (and reads Task 1's flag, default `false`). 6 needs 5. 7 needs 2 + 5. 8 needs 7. 9 overlaps 7/8 on `ws-contract.ts`, `server.ts`, `SpecialistsTab.tsx`: run it after 8. 10 after 6. 11 last.
