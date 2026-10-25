# Pluggable brain — parity walk

Passes when each brain you can run (Claude Code, Antigravity/agy, opencode) behaves like opencode did in
`docs/TESTING-opencode-brain.md`, within the limits each agent has (called out per check). Work top to
bottom in the running app; each check says **Do** and **Expect**. Write ✅ / ❌ and a note next to it; a ❌
goes to the task named in the final review.

**Before you start**
1. `pnpm install && pnpm build`, then `pnpm dev` (or the DMG from `pnpm package`, run from `/Applications`).
2. Be signed in to the agents you walk: `claude` (run `claude` once), `agy` (1.4.7 or newer), and opencode as before.
   Install agy approvals from the Tools view (it adds the `yuri-approvals` hook to `~/.gemini/config/hooks.json`);
   without it agy has no approvals and is skipped for jobs (check 4.4 covers that on purpose).
3. A scratch folder (e.g. `~/scratch/brain-test`), added as a project folder; iTerm2 open; Activity Log open.
4. Settings → **Her brain**. Walk the whole list once per brain: set it as primary, keep opencode as a fallback
   where a check says so. Each run costs a few prompts (Claude haiku/sonnet are cheap; agy uses your weekly allowance).
5. With no `ai.brain` in `~/.yuri/config.json` nothing may differ from `TESTING-opencode-brain.md`: do check 0 first.

Run the live scripts from `apps/daemon` (`pnpm --filter … test -- <name>` does NOT filter: it runs the whole suite):
`cd apps/daemon && YURI_CLAUDE_IT=1 AGENT_WATCH_SKIP=1 ECC_GATEGUARD=off npx vitest run src/brain/claude/claude-brain.integration.test.ts`
and `cd apps/daemon && YURI_AGY_IT=1 AGENT_WATCH_SKIP=1 ECC_GATEGUARD=off npx vitest run src/brain/agy/agy-brain.integration.test.ts`.

Live checks already run by script (`YURI_CLAUDE_IT=1`, `YURI_AGY_IT=1`, real binaries, cheapest models) are marked
**[live ✓]**. They still need the in-app pass: the app adds voice, cards, the real endpoint and the user's real setup.

---

## 0. Default is unchanged

**Do:** remove `ai.brain` from `config.json` (keep a copy), restart, say "think about SQLite vs Postgres".
**Expect:** exactly today's opencode behaviour: same spoken failure texts, one opencode root session, Activity entries
without model labels, spend rows `source: think`. Settings → Her brain shows opencode as primary, nothing else set.

## 1. Settings → Her brain

### 1.1 Statuses and Refresh
**Do:** open Settings → Her brain.
**Expect:** one row per agent with its status (ready with version, or the reason: not installed, too old, not signed in).
Uninstalled agents cannot be chosen. **Do:** sign out of `claude`, press **Refresh**. **Expect:** Claude turns failed
("Not logged in…"); sign in again, Refresh → ready (Refresh re-checks a FAILED CLI agent, not only models).

### 1.2 Save
**Do:** pick Claude as primary, models fast haiku (effort low), deep sonnet, max opus (high); fallbacks: agy, opencode. Save.
**Expect:** "settings · saved" in Activity, the saved choice survives a window reload, the dock/brain status shows Claude
ready within a few seconds (a newly chosen brain is warmed on save). Setting max to **None** on any agent saves and sticks
(a max-less brain runs max as deep). An invalid model id (leading `-`, spaces) is rejected on the field and the rest saves.

## 2. Thinks (repeat for Claude, agy, then opencode as primary)

### 2.1 Quick think
**Do:** "think: how many days until the end of the year?" (short, no deep signal).
**Expect:** "on it" at once, answer spoken later. Activity names the brain and the tier: `…/haiku (quick, effort low)` for
Claude, `gemini-3.8-flash-low` for agy. No card. Claude: **[live ✓ think on haiku]**; agy: **[live ✓ 3 runs]**.

### 2.2 Deep think
**Do:** "think about the trade-offs of a monorepo versus many repos for a small team".
**Expect:** the deep model (`sonnet` / `gemini-3.8-flash-high`), answer spoken, no card.

### 2.3 Max by request
**Do:** "think about this as hard as you can, use your best model: design an offline-first sync protocol".
**Expect:** the Activity entry shows the max model (`opus (max, effort high)` / `claude-opus-4-6-thinking`). A casual question
never lands on max. With max set to None: it runs as deep. If the max model is unavailable (usage limit): it steps down to
deep on the same brain (`opus (max) unavailable → sonnet (deep)` in the trace), then falls back across agents if needed.

### 2.4 Quick escalates to deep
**Do:** (hard to force; or temporarily set fast to a bogus alias like `nosuchmodel`) ask a short think.
**Expect:** the quick attempt fails, the trace shows one retry on the same brain's deep model before any other agent.

### 2.5 Memory and the brief
**Do:** "remember I take my coffee black", then "think: how do I take my coffee?".
**Expect:** the answer uses memory. Claude and agy thinks reach `yuri_recall`; a `yuri_remember` from the brain lands in the
Memory view tagged "(via Claude Code)" / "(via Antigravity)". agy thinks only (jobs have no Yuri tools by design).

### 2.6 Fallback to opencode
**Do:** make the primary fail: Claude signed out, or agy removed from PATH, or a bogus model for the primary's deep tier;
fallback is opencode. Ask a think.
**Expect:** the Activity trace lists every agent tried ("claude unavailable: …, answered by opencode"), the answer is spoken,
and the spoken text is not a raw error. A think never ends in a raw stack trace or JSON.

### 2.7 Decline ends the run
**Do:** a think that wants shell (e.g. ask it to "run `date` to answer", on a brain with shell approval) and press Reject.
**Expect:** the run stops (no further tool calls), the spoken result says you declined. No double card.

## 3. Roll-ups

### 3.1 Roll-up skip on agy
**Do:** set agy primary, Claude (or opencode) second; make a week roll-up due (or wait for the roller after the thinker warms,
then check Activity).
**Expect:** the trace says "agy skipped: no tool-free mode for roll-ups" and the next brain summarises. Summaries have no tools
and never raise a card. A roll-up on Claude shows a fast-tier model and `init` with no tools.

## 4. Jobs (her own: `dispatch_subagent` with no named worker)

### 4.1 Job with an approval
**Do:** "have your brain create a README in ~/scratch/brain-test describing the folder, and run `pwd` first".
**Expect:** a job card with live progress; Claude: a card for `Bash` (`cperm_…`) with the exact command; agy: a card for
`run_command` (`aperm_…`) showing the command and, when it differs, `(in <cwd>)`. Allow once → it runs. Edits in the folder
follow today's rules (Claude asks via its card, agy follows `--mode accept-edits`). "Always" is offered for Claude only when the
exact command qualifies (single line, no globs/`$`/backticks); for agy there is no Always. **[live ✓ Claude: Bash `touch` → card → once → file exists]**

### 4.2 Reject
**Do:** repeat 4.1, press **Reject**.
**Expect:** the run ends, the job card says you declined (not an error). No file is created after the reject.

### 4.3 Continue her own job
**Do:** "continue that job: also add a .gitignore".
**Expect:** the same session resumes on the brain that ran it (Claude `--resume`), not refused as "ran on opencode".

### 4.4 Capability skips
**Do:** (agy without the approvals hook installed) start a job with agy primary and opencode second.
**Expect:** agy is skipped for the job ("agy has no approvals") and opencode runs it; never an unguarded agy job.

### 4.5 Spend
See 9.

## 5. Routines in allow mode

**Do:** create a routine with the form's "allow changes" on, instruction: "append the date to ~/scratch/brain-test/log.txt, and run `date`". Run now.
**Expect:** the edit is auto-approved once and appears under "Changes Yuri approved automatically" in the run details and as
`auto-approved` in Activity; the shell command (`Bash` / `run_command`) is NOT auto-approved: it asks on screen. An agy brain
with no approvals installed: the routine run is skipped on agy and runs on the next brain (never unguarded). A routine with
allow mode off runs read-only (readonly profile, edits denied/asked).

## 6. Project study

**Do:** add a project folder (or re-study one) with Claude/agy primary.
**Expect:** the study runs as a read-only job on the brain (deep tier), the project's hub/brief appear in the vault, no edits
land in the folder, no card unless it tries shell/outside reads.

## 7. Question card

**Do:** a think/job that must ask the user: "think: ask me which of two names I prefer before answering".
**Expect:** an `agent_question` card from Yuri (id `yuri-form-cq_c_…` Claude / `cq_a_…` agy; options, "Other…" only when custom),
spoken "it needs you" through the speech gate. Answer it → the run continues; the idle cap does not kill the run while the card
waits. Answering twice or after the run ended does nothing harmful. agy asks only in a think (jobs have no Yuri tools).

## 8. Open in terminal

**Do:** on a finished or running Claude job card, **Open in terminal**.
**Expect:** a new iTerm tab runs `claude --resume <id>` in the job's folder. For an agy job: `agy --conversation <id>` in its folder.
For a think (no folder) the action is not offered (agy) or opens in `~/.yuri/workspace` (Claude). opencode: as before.

## 9. Spend pill and panel

**Do:** after a few runs on each brain, open the Spend pill/panel.
**Expect:** Claude runs show a cost (their own estimate; a run that ended before its `result` shows no cost, not zero), agy shows
tokens only ("unpriced"), opencode as before. Her own Claude/agy JOBS are bucketed as "Yuri (Claude Code)" / "Yuri (Antigravity)",
separate from worker jobs ("use Claude Code to…") and from thinks. Labels name the tier/model (`claude/opus (max, effort high)`).
A think whose `result` arrived late (Claude can lag 16–69 s) is booked late exactly once. Over the daily budget a max run still
asks the once-per-day card.

## 10. Live progress

### 10.1 Card, pill, cancel (think)
**Do:** ask a deep think and watch Home → **In motion** and the dock **Doing** pill.
**Expect:** her task appears first with a stage chip (thinking / using tool / waiting for you…), elapsed time, tier/model label and
the latest log line; expanding shows the live log (tool names and paths/one-line commands only, never output or prompts). The pill
reads live text for tool/waiting/retrying stages and "Thinking it through" while thinking/starting. **Cancel** stops it: the task ends
`cancelled`, there is no fallback, cards for it disappear, and the process is gone (`ps` shows no `claude`/`agy` left).

### 10.2 Job
**Do:** run 4.1 and watch.
**Expect:** the same card with stages `using_tool` / `waiting_approval` (links to the card), then done; finished tasks stay ~10 min.

### 10.3 Retrying
**Do:** run 2.6.
**Expect:** the task shows `retrying` ("Claude was busy — trying opencode") on the same task id, not a second row.

## 11. Restart and shutdown

**Do:** start a long Claude job, kill the daemon uncleanly (`kill -9`), restart.
**Expect:** the job shows as interrupted, its bearer is dead, no `run-*`/`agy-*` dirs remain in `~/.yuri/brain-runs`, no card lingers.
**Do:** quit Yuri normally during a run. **Expect:** no `claude`/`agy` process outlives the app (`pgrep -fl "claude -p|agy -p"`).

---

## Owed manual checks (not coverable by script)

**A. Packaged-build agy think (ELECTRON_RUN_AS_NODE hook).** agy thinks run a Node hook through
`ELECTRON_RUN_AS_NODE=1 <process.execPath> <script>` so the DMG needs no system Node; only a dev (system Node) run has been verified.
**Do:** `pnpm package`, copy `Yuri.app` to `/Applications`, quit any dev daemon, run with agy primary, ask a think that needs memory
(`yuri_recall`). **Expect:** the think answers using the tool (the workspace hook auto-approved `call_mcp_tool` for `yuri-brain`
under Electron's Node). **Failure shape:** the call is denied/soft-denied (`denied_actions`) and the answer lacks memory; check
`~/.yuri/logs` and Activity for "denied".

**B. agy config unchanged by a think.** Yuri must never write to the user's own agy files.
**Do:** `cp -R ~/.gemini/config /tmp/gemini-config-before; cp -R ~/.gemini/antigravity-cli /tmp/gemini-cli-before`, run one agy
think (2.5), then `diff -r ~/.gemini/config /tmp/gemini-config-before` and `diff -r ~/.gemini/antigravity-cli
/tmp/gemini-cli-before`. **Expect:** config identical. Known benign difference: agy caches MCP schemas under
`~/.gemini/antigravity-cli/mcp/yuri-brain/` (agy's own write, not Yuri's); nothing else, in particular no `hooks.json` or
`settings.json` change.

## Known limits (not failures)
- agy: no tool-free mode (no roll-ups), no Always, Yuri tools only in thinks, approvals only for `run_command`, usage is tokens only.
- Claude usage-limit wording is inferred, not observed live: if a real limit does not fall back, note the exact text.
- Claude's late `result` (up to ~3 min) means a process may linger after the answer; it is killed at `result` or on shutdown.
