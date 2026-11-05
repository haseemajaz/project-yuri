# Harness layer — manual verification walk

Passes when the harness layer (`ai.harness`) behaves correctly across all brains, respects the feature flag, generates clean structured briefs, clamps context properly, and parses spoken replies without regexes. Work top to bottom in the running app; each check says **Do** and **Expect**.

## 0. Feature flag is strictly non-breaking

### 0.1 `ai.harness` absent (default / legacy mode)
**Do:** Ensure `ai.harness` is omitted or `null` in `~/.yuri/config.json`. Trigger a think (voice or dev tool).
**Expect:**
- Byte-for-byte identical legacy prompt (`<context>\n\n---\n\nUser request: <task>\n\nAnswer directly and concisely...`).
- Voice spoken reply receives the full answer as before.
- Activity log records the think with prompt length facts.

### 0.2 `ai.harness: true` enabled
**Do:** Set `"harness": true` under `"ai"` in `~/.yuri/config.json` (or via settings update). Trigger a think.
**Expect:**
- Prompt sent to the brain uses the structured brief format:
  `# Goal`, `# Workspace`, `# Context`, `# Rules`, `# Done when`, `# Reply`, `# Unknown`.
- Reply cleanly parses `SPOKEN:` (read aloud by voice / TTS) and `DETAILS:` (kept in full text / activity facts).
- Activity log entry displays `brief bytes` in debug facts.

---

## 1. Context and Byte Clamping

### 1.1 Deduplication for OpenCode
**Do:** Enable harness, configure OpenCode as primary, and ask a question that references memory or project notes.
**Expect:**
- Standing context (memories, project brief) is provided via the `yuri` plugin brief hook, NOT duplicated into the prompt text.
- Prompt text carries only the structured run brief, reducing prompt token count by ~10k+ tokens.

### 1.2 Clamping for Claude / Antigravity
**Do:** With harness enabled, configure Claude or Antigravity as primary and trigger a think with heavy context (> 4 KB).
**Expect:**
- Brief clamps `# Context` to 4,096 bytes with a clear truncation footer (`[...context truncated to stay within byte budget...]`).
- No prompt buffer overflow or excessive token spending.

---

## 2. Spoken Reply Marker Parsing

### 2.1 Standard markers
**Do:** Brain returns:
```markdown
SPOKEN: The database migration is already complete.
DETAILS:
Checked table `schema_migrations` and confirmed version 20261025.
```
**Expect:** Yuri speaks only "The database migration is already complete." Spoken answer contains no markdown asterisks, hashes, or links.

### 2.2 Unmarked reply fallback
**Do:** Brain returns plain prose without `SPOKEN:` markers.
**Expect:** Yuri speaks the first 1–2 sentences cleanly clamped to 400 characters, without crashing or hanging.

---

## 3. Typed Status & Failure Handling

### 3.1 Model Failure or Timeout
**Do:** Force a think failure (e.g., unplug network or use an invalid model).
**Expect:**
- Tool call returns typed status `failed` or `unavailable`.
- `server.ts` handles the failure through typed status check (`r.status !== 'ok'`) without relying on brittle regex matching.
- Spoken failure response is cleanly spoken to the user.

---

## 4. Live Capability Map Compression (H1b)

### 4.1 System instruction tool list
**Do:** Start daemon with `ai.harness: true`. Inspect the "System instruction assembled" log output.
**Expect:**
- Tool capability map renders category headers and tool names (`- <tool_name> [(asks first)]`) without redundant descriptions (descriptions ride tool declarations).
- System instruction size drops significantly (~6k–8k characters smaller).

---

## 5. Durable Run Ledger (H2)

### 5.1 Ledger entry creation
**Do:** Trigger a think and a job with `ai.harness: true`.
**Expect:**
- `harness_runs` table records row with `run_id`, `kind`, `task_summary`, `tier`, `status`, and honest `outcome`.
- `harness_attempts` table records row for each model attempt (and additional rows on retry/fallback).
- Query `SELECT * FROM harness_runs;` in `sqlite3 ~/.yuri/yuri.db` shows completed runs with `user_accepted` or `verified_success`.

### 5.2 Restart sweep
**Do:** Kill the daemon process while a think or job is running (`pkill -9`). Restart daemon.
**Expect:**
- Daemon logs: `[YURI:harness] Swept N interrupted run(s) from previous daemon session`.
- In-flight runs in `harness_runs` are marked `status = 'interrupted'` and `outcome = 'failed'` with `outcome_source = 'startup_sweep'`.
- Running attempts in `harness_attempts` are marked `status = 'failed'` with `error_type = 'interrupted'`.

---

## 6. Evidence-Based Policy & Per-Run Budget (H3)

### 6.1 Task classification & policy reason logging
**Do:** Enable `ai.harness: true` and ask a question or dispatch a job.
**Expect:**
- Deterministic classifier tags task into `code`, `research`, `quick`, or `general`.
- `harness_runs` stores `task_class` and `policy_reason` (e.g. `insufficient_samples (n < 5)` or `baseline_heuristic`).
- Activity log facts display `task class` and `policy reason`.

### 6.2 Evidence escalation
**Do:** With >= 5 attempts recorded for `(taskClass × agent × 'fast')` having success rate < 60%, trigger a task that normally selects `fast`.
**Expect:**
- Router escalates tier to `deep`.
- `policy_reason` states `escalated_due_to_low_success (successRate=... on fast)`.

### 6.3 Per-run budget step-down
**Do:** Configure `ai.harness.budget: { maxCostUsd: 0.02 }` in `~/.yuri/config.json`. Trigger a task whose historical median cost on `deep` exceeds $0.02.
**Expect:**
- Router steps tier down from `deep` to `fast` (or `max` to `deep`).
- `policy_reason` states `stepped_down_over_per_run_budget (median cost ... > budget ...)`.

### 6.4 Budget timeout clamping
**Do:** Configure `ai.harness.budget: { timeoutMs: 15000 }`.
**Expect:**
- Think deadline is clamped to at most 15 seconds regardless of default 90s timeout.

---

## 7. Job Verification & Honest Outcomes (H4)

### 7.1 Passing check promotes to verified_success
**Do:** Dispatch a background job with `check: "file_exists: package.json"` (or passing test).
**Expect:**
- Brief carries `# Done when` and `# Check`.
- Post-run check runs deterministically.
- `harness_runs` row records `outcome: 'verified_success'` and `outcome_source: 'verifier_passed'`.
- `harness_feedback` records verifier entry with `confidence: 1.0`.

### 7.2 Failing check triggers verifier_failed
**Do:** Dispatch a background job with a check that fails (e.g. `check: "file_exists: non_existent_file.txt"`).
**Expect:**
- Verification fails post-run.
- If run was on `fast` tier, router retries attempt on `deep` tier.
- If verification fails finally, run is marked `status: 'failed'` and `outcome: 'failed'` with `outcome_source: 'verifier_failed'`.
- Job is not marked as completed successfully.

### 7.3 Missing check retains user_accepted
**Do:** Dispatch a job without specifying a check.
**Expect:**
- Job completes as `outcome: 'user_accepted'` with `outcome_source: 'completed_without_verifier'`.
- Gate: Without a passing check, outcome is NEVER `verified_success`.

### 7.4 Readonly / safety policy protection
**Do:** Run a job in `readonly` profile with a shell check (e.g. `check: "npm test"`), or pass a denied command (e.g. `rm -rf /`).
**Expect:**
- Verifier refuses execution with reason `shell_prohibited_in_readonly_profile` or `command_denied_by_safety_policy`.
- Outcome remains `user_accepted` (unverified), never executing unsafe commands.

---

## 8. Versioned Harness Files & Skills Delivery (H5)

### 8.1 Filesystem initialization & structure
**Do:** Inspect `~/.yuri/harness/` on daemon startup with `ai.harness: true`.
**Expect:**
- `~/.yuri/harness/current` contains active version `v1`.
- `~/.yuri/harness/v1/` contains `AGENTS.md`, `tips.md`, `CHANGELOG.md`, and `skills/`.
- Seed skills `repo-checks` and `safe-investigation` exist with valid frontmatter.

### 8.2 Skill matching & brief delivery
**Do:** Run a coding think or job mentioning test, build, or git diff.
**Expect:**
- Deterministic skill matcher scores `repo-checks` highest.
- Brief carries `# Skills & Guidance` containing `repo-checks@1.0.0` summary and instructions.
- `harness_runs` table records `skills` column as `repo-checks@1.0.0`.

### 8.3 Instant rollback via version pointer
**Do:** Create `~/.yuri/harness/v2` and write `v2` to `~/.yuri/harness/current`. Verify active version. Change `current` back to `v1`.
**Expect:**
- Daemon immediately loads `v1` bundle without restarts or data loss.
- Zero breaking changes to existing data or configs.

---

## 9. Offline Learner & Proposal Cards (H6)

### 9.1 Idle Execution & Daily Caps
**Do:** Allow daemon to idle after thinker warms with `ai.harness: true`.
**Expect:**
- Hourly learner tick runs only when `!brainBusy()` and `thinkerReady()`.
- Daily caps enforced: $\le 3$ model calls per day, $\le 1$ proposal per day, stops after 2 consecutive errors.
- Clean day rollover resets daily counters.

### 9.2 Replay Gate & Regression Drop
**Do:** Trigger learner with failing runs that would produce a regressing or malformed skill/tip.
**Expect:**
- Candidate bundle evaluated against `~/.yuri/harness/evals/cases.jsonl`.
- If any baseline case fails or candidate contains permission evasion phrases, proposal is dropped without presenting a card.

### 9.3 Deliberate-Yes Card Presentation
**Do:** Allow learner to draft a valid tip or skill proposal for failing runs.
**Expect:**
- Deliberate-yes card appears with `kind: 'harness_proposal'`.
- Card is never grouped with other approvals and never batched in notch or main window.
- Once-only: "Always" button is not offered.

### 9.4 Card Approval & Promotion
**Do:** Click "Allow once" on a `harness_proposal` card.
**Expect:**
- Directory `~/.yuri/harness/v<N+1>/` is created from `v<N>/`.
- Proposal delta is applied to `tips.md` or `skills/<name>/SKILL.md`.
- `CHANGELOG.md` in `v<N+1>` records the proposal rationale and supporting run IDs.
- Pointer `~/.yuri/harness/current` is atomically updated to `v<N+1>`.
- Feedback is recorded in `harness_feedback` as `label: 'proposal_accepted'`.

### 9.5 Card Rejection & De-duplication
**Do:** Click "Deny" on a `harness_proposal` card.
**Expect:**
- Active version remains unchanged at `v<N>`.
- Feedback is recorded in `harness_feedback` as `label: 'proposal_rejected'` with target name.
- Subsequent learner ticks will not re-propose the rejected target.


