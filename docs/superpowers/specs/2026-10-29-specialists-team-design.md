# Specialists and the Team page: design

Date: 2026-10-29 · Status: draft for review · Prototype: [`2026-10-29-specialists-prototype/prototype.html`](./2026-10-29-specialists-prototype/prototype.html)
(open it in a browser. It uses the app's real CSS and the real orb renderer (`lib/orb.ts` + `lib/orb-render.ts`, bundled to `orb.js`). The data is fake and simulated by timers.)

## 1. Intent

The user wants Yuri to have **a team of specialists**: agents that are each good at one kind of task, which Yuri knows about and
hands work to. They also want **one place to manage them** and **a live view of who is working for Yuri right now**. Today Yuri can
already run Claude Code / agy / opencode jobs, but:

- workers are anonymous ("a Claude Code job"). There is no notion of "my code reviewer" with its own instructions, model, folders and rights.
- Yuri may only use a worker when the user names it (`namedWorkers`), so she can't choose the right one for a task.
- what is running is spread across the Home In-motion card, the Doing pill and the Harness ledger, and none of it connects visually
  to Yuri herself.

Success: the user creates a "Code reviewer" and a "Researcher" once. After that, "can you review the brain-harness PR?" makes Yuri start
the Code reviewer on her own. The user sees it appear on the Team page (tethered to Yuri), as a satellite around her orb, and in
In motion, all at once. They can watch it, answer it, stop it, and later see what it did and what it cost.

## 2. Decisions the user made

| Topic | Decision |
|---|---|
| What a specialist is | **Two layers.** *Agents* are the CLIs on the Mac (opencode, Claude Code, agy, later Codex). *Specialists* are roles the user builds on top of an agent. |
| Who picks | **Yuri picks** by each specialist's "good at" line; **if the user names one, she uses that one.** |
| First specialists | Code reviewer, Researcher. |
| Contents of a specialist | Agent + model + effort; instructions + "good at"; folders + connectors; skills / MCP servers. |
| Rights | **Per-specialist permission level**: read-only, ask, or allowed edits in its folders. The same rights apply whether Yuri picked it or the user named it. |
| Who answers a specialist's requests | **Yuri, not the user, for everything short of a hard line.** Clear cases are settled by rules at once; unclear ones by her thinker brain, which may still hand it to the user. The user **verifies afterwards**: every decision is logged, and marking one "shouldn't have" / "always fine" becomes a rule. |
| Hard lines (always the user's) | Files **outside the specialist's folders** · anything **irreversible or outward** (deletes, `git push`, publishing, sending mail/Slack, anything leaving the Mac) · **secrets** (`.env`, keychains, tokens, Yuri's own run files) · **money** (spend, or over the daily budget). |
| Shell | Yuri **may approve shell commands only where they run in an OS sandbox** that cannot reach her files, ports or the network (Claude Code's sandbox; see §6.7). Elsewhere (opencode, agy) commands keep asking the user. Hard-line commands always go to the user. |
| Teamwork | **One specialist per task.** Several may run at once on different tasks. No chaining, and no specialist calls another. |
| Layout | A **Team** page in the rail (tabs **Live · Specialists · Agents · History**). Active specialists also show in Home's **In motion** card and **around Yuri's orb/avatar**. |
| Team Live view | **Constellation** (Yuri in the centre, each working specialist tethered to her; click a node for a side panel). |
| Around the orb | **Satellites** (small initialled dots orbiting her, tethered, pulsing on each step; amber = needs you; click → Team/Live with it selected). |
| User's own agent sessions | **Not shown** in Team or around the orb. They stay in the notch and In motion as today. |
| Existing agent definitions | **Import, the user approves each one.** Yuri finds Claude Code subagents and opencode agents on disk and offers them as specialists. |
| Who creates specialists | **Yuri has full control, but tells the user.** She creates, edits and retires specialists on her own (by voice or from her thinker), and the user can too, on the Team page. Every change she makes is an Activity entry and shows on the Team page with **Undo**. **Raising a specialist's rights to "allowed edits"** (on creation or later) still needs the user's on-screen yes. |
| Yuri-picked edit runs | **No start card.** (Changed from an earlier answer, now that Yuri judges each request and the hard lines protect the rest. See §10.) |

## 3. Goals, non-goals, anti-goals

**Goals**
- A durable roster of specialists that Yuri's voice model and her thinker both know, and that she can start by herself.
- Each run is held to its specialist's agent, model, effort, instructions, folders, connectors and permission level.
- A Team page and a satellite overlay that show every piece of Yuri's background work live, with per-run controls.
- Per-specialist history with outcome and cost.

**Non-goals (v1)**
- Specialists handing work to each other, multi-step pipelines (implementer → reviewer), or a "team lead" agent.
- Live two-way sync with imported agent files (import is a copy; see §6.6).
- Showing the user's own iTerm sessions on the Team page or around the orb.
- Codex as an agent (it slots in later through the adapter playbook. The Agents tab just shows "not supported yet").

**Anti-goals (a failure even if it "works")**
- A specialist doing more than its permission level allows because *Yuri* chose it rather than the user. Picking must never widen rights.
- Yuri's judgment crossing a hard line. No rule, no brain verdict and no "always fine" mark may ever let a hard-line action run
  without the user. Her judgment runs *inside* the box the hard lines draw.
- Any new per-utterance or per-task `generateContent` call (CLAUDE.md §6). Picking happens inside the voice model's existing turn, and
  judgment calls go to her thinker brain, never to Gemini.
- Something read aloud (an email, a page) being able to raise a specialist's rights to "allowed edits". That step is the one that
  keeps an on-screen yes.
- A silent Yuri. Every decision she makes for a specialist, and every change she makes to one, must be visible to the user afterwards.
- The satellites competing with Yuri. They must never cover her face or wordmark, or animate harder than she does while speaking.
- A silent fallback to a different agent than the specialist names (the user chose the agent on purpose).

## 4. Concepts

- **Agent**: one of the existing `BrainId`s (`opencode`, `claude`, `agy`). Its status, version, models and capabilities already exist
  (`thinker_status.statuses`, `thinker_models.agents[]`, `BrainCapabilities`). Nothing new is stored for an agent.
- **Specialist**: a stored role (§5). It points at an agent.
- **Specialist run**: one job started for one task on one specialist. It is a normal router job (`BrainRouter.runJob`) carrying a
  specialist id, so it shows in `brain_tasks`, spend, `work_log`, approvals and cancel like any job.
- **Working for Yuri**: everything in `brain_tasks` that is not finished: specialist runs, her thinks ("Yuri's brain"), plain jobs and
  routine runs. This is what the Constellation and the satellites draw. Specialists get their name and initials. Other work gets a
  generic label ("Yuri's brain", "Claude Code job", "Routine: Morning inbox sweep").

## 5. Data

New store `packages/memory-engine/src/specialist-store.ts`, table `specialists` (created in `db.ts migrate()` with `CREATE TABLE IF NOT EXISTS`):

| column | notes |
|---|---|
| `id` | text, `sp_<uuid>` |
| `name` | unique (case-insensitive), ≤ 40 chars. This is what the user says ("the code reviewer"). |
| `initials` | ≤ 2 chars. Derived from the name unless the user sets it. Used by nodes and satellites. |
| `good_at` | ≤ 160 chars. The one line Yuri reads to pick. Required. |
| `instructions` | the role prompt, ≤ 8,000 chars |
| `agent` | `BrainId` |
| `model`, `effort` | model id and `Effort` as offered by that agent's `thinker_models` entry (`effort` ignored for agy, as today) |
| `permission` | `readonly` \| `ask` \| `edits` |
| `folders_json` | absolute folder paths (`path.resolve`d, not realpath'd, like the opencode roots) |
| `connectors_json` | connector ids from the Integrations hub it may use (empty = none) |
| `skills_json` | skill names it is told to use (see §6.5) |
| `enabled` | 0/1. Disabled specialists are hidden from Yuri but kept. |
| `source_json` | null for user-made. For imports: `{kind: 'claude-agent' \| 'opencode-agent', path, importedAt, sha256}` |
| `created_at`, `updated_at` | ms |
| `changed_by` | `user` \| `yuri`, for the last change |

Two companion tables:
- `specialist_versions` (`id`, `specialist_id`, `snapshot_json`, `changed_by`, `reason`, `at`): one row per save, which is what
  **Undo** restores and what the Team page shows under "Changed by Yuri". Kept 90 days.
- `specialist_decisions` (`id`, `at`, `run_id` (job id), `specialist_id`, `kind` (`edit`·`shell`·`read`·`connector`·`other`),
  `target` (path/command/tool, redacted and clipped like `logLine`), `decision` (`allow`·`deny`·`user`), `stage` (`rule`·`brain`·`hard_line`),
  `reason` (≤ 300 chars), `verdict` (null · `wrong` · `always_fine`, set by the user later), `cost_usd`): every judgment Yuri makes
  (§6.7). Kept 90 days.
- `specialist_policy` (`id`, `kind`, `pattern`, `decision`, `source` (`user_verdict`·`user_edit`·`default`), `created_at`): the rules
  the first stage of judgment applies, including the ones the user's verdicts create. Shown and editable on the Team page.

Run linkage: add `specialist_id` (nullable) to `work_log` and `spend_entries` with `addColumnIfMissing`. `work_log.agent` is
**not** the real brain (router jobs are logged as `opencode`) and the table has no model column, so also add `brain` and `model` to
`work_log` and write them for every router job. Without them, a failed run with no spend row would show the wrong agent. History reads
`work_log` LEFT JOIN `spend_entries` on `ref_id = work_log.id` (`ref_id` is the job id). Between them they hold outcome, files,
brain, model and cost.
The harness ledger is flag-gated and has no cost, so it is not the source.

Shared type `Specialist` in `packages/shared-types` (single source for daemon and renderer).

## 6. Daemon behaviour

### 6.1 Running a specialist

All specialist runs go through **`JobManager.dispatch` → `dispatchViaSdk` → `BrainRouter.runJob`**, never through the legacy spawned
`claude`/`antigravity` worker path (that path ignores profile, effort and tiers, and would bypass everything below). Today `dispatch`
sends only `agent === 'opencode'` to `dispatchViaSdk`, so a `specialist` option **forces** the SDK path whatever `agent` says, and the
voice tool ignores `agent`/`model` when `specialist` is set (its disabled-agent refusal does not apply; the specialist's own agent is
checked in the router instead).

Add to `DispatchOpts` / `RouterJobOptions` / `RunJobOptions` one field, `specialist?: SpecialistRun`, where `SpecialistRun = {id, name,
agent, model, effort, instructions, profile, folders, connectors, skills}` is resolved from the store at dispatch time. (Careful:
`RunJobOptions.agent` already means opencode's agent name such as `plan`, not the brain.) In the router:

- **Brain pin.** Use exactly `specialist.agent`. Skip the `ai.brain` order, tiers (`pickTier`/`decideTier`) and the opencode
  last-resort. If that brain is `failed` or lacks the capability the permission level needs (§6.3), the run fails before it starts.
  The reason is spoken and shown ("The Code reviewer runs on Claude Code, which isn't signed in"). There is **no fallback to another agent**.
- **Model/effort pin.** Use `specialist.model`/`effort` in place of `modelFor(choice, tier, effort)`. An unavailable model is
  `BrainUnavailable(…, modelUnavailable)` and fails as above.
- **Instructions.** The specialist's instructions go into the run's brief, *before* the project brief, under a heading
  `## Your role: <name>`. Per brain: Claude via the existing `brief.md` → `--append-system-prompt-file` (prepended to the prompt on
  resume, as today); opencode via the plugin's per-session `brief` (extend `plugin-routes.ts brief` to look up the session's
  specialist); agy prepended to `-p` (as today, after the `Task:\n` prefix).
- **Folder.** The run's cwd is the folder Yuri asked for if it is inside one of `specialist.folders`, else the first folder. A
  specialist with no folders runs in `~/.yuri/workspace` (like thinks). A requested folder outside its folders is refused with a
  spoken reason, never silently moved.
- **Session metadata.** opencode `metadata.yuri.specialistId`; CLI `BrainRun.specialistId`. This is how the endpoint, the plugin and
  the cards find the specialist from a session or bearer.
- **Bookkeeping.** `work_log.specialist_id` and `spend_entries.specialist_id` are written for the run. Spend `source` stays as today
  (`job` on opencode, `brain-job` on CLI brains).
- Over-budget gate, job timeout cap, cancel and the "plain reject ends the run" behaviour are unchanged.

### 6.2 How Yuri picks (no new model calls)

- **Roster in the voice prompt.** A `SPECIALISTS` block next to `agentsContext` in `buildSystemInstruction`: one line per *enabled*
  specialist, `- <name> (<agent>): <good_at>`, capped at 12 specialists × 200 chars. On any change it is re-sent mid-session with the
  existing `[System] … replaces what you were told` pattern (server.ts ~2686).
- **Voice tool.** Extend `dispatch_subagent` with an optional `specialist` **string** (not an enum). The Live session's tool
  declarations are fixed at setup (`server.ts` ~3146), so a specialist added mid-session would never reach an enum before the next
  reconnect. The roster text block is the live source of names. The daemon resolves the name (case-insensitive, leading "the"
  dropped) against enabled specialists and refuses an unknown one with a spoken "I don't have a specialist called …". The
  description says to pick the specialist whose "good at" fits, or the one the user named, and to leave it out for work no
  specialist covers (then today's behaviour applies unchanged). `agent`/`model` are ignored when `specialist` is set.
- **Her thinker.** Her brain sessions get the same roster in the plugin brief, and `yuri_delegate` gains a `specialist` argument. The
  `namedWorkers` gate stays for raw `claude`/`agy` workers. **Specialists are exempt from it**: the user created them for Yuri to use,
  and their permission level is the safeguard. `plugin-routes.ts delegate` resolves the specialist and dispatches through §6.1 (not
  `dispatchAndWait`'s worker path). **It does not block:** it returns at once with the job id and the line "The <name> is on it; I'll
  hear when it's done". The run is its own task: it outlives the think, cancelling the think does not cancel it, and it books spend
  as a normal job (`job` / `brain-job`), not `delegated`. Its result reaches the user like any finished job's.
- **Naming wins.** If the utterance names a specialist ("ask the researcher…"), the tool description tells the model to use it. A
  daemon-side check (name match on the task text, like `namedWorkers`) overrides a different model choice. **Builder's call:** how loose
  the name match is (exact name, or name without "the").
- **Spoken start.** The existing job-start announcement names the specialist ("Handing that to the Code reviewer").

### 6.2a Yuri managing the roster

Yuri can create, edit and retire specialists herself. Voice tools `create_specialist`, `update_specialist`, `retire_specialist`
(and `yuri_specialist_create` / `_update` / `_retire` for her thinker over the `yuri` MCP) take the same fields as the Team page
form and go through the same validation (§7.1): only an agent's own models and efforts, folders inside the user's project folders,
connectors that are connected, a level the agent can support.

- **Default level for anything she creates is `readonly`** (`ask` when the agent has no `enforcedReadonly`). Creating with, or
  raising to, **`edits` asks the user once** on screen with a `specialist_rights` card (`yuri-` id, `who: 'Yuri'`, never grouped,
  no "Always", like `routine_allow_changes`): "Let the <name> edit files in <folders>?". No, a 2-minute timeout, or no window open
  leaves the level as it was. Lowering a level, or any other field, never asks.
- **Every change she makes is told, not hidden:** an Activity entry ("Yuri created the Release-notes writer (Claude Code, read-only)"),
  a `specialist_versions` row with her reason, a "Changed by Yuri · Undo" line on the specialist's card for 7 days, and a spoken one-liner
  if the user is in a voice session. **Undo** restores the previous snapshot (or deletes a specialist she created). Retire = `enabled: 0`
  plus the same trail. She never hard-deletes.
- `update_specialist` treats `null`, `""` and `{}` as not given (the same rule as `update_routine`).
- `yuri_specialist_*` are refused from `summary` sessions and from any run that is itself a specialist run (a specialist can never
  reshape the roster; only Yuri's own thinks and the voice model can).

### 6.3 Permission levels

| Level | opencode | Claude | agy |
|---|---|---|---|
| **read-only** | `readonly` profile | `readonly` profile | **not offered** (no `enforcedReadonly`) |
| **ask** | `default` profile; every request goes to **Yuri's judgment** (§6.7) | same, through `approval_prompt` | offered only with the `yuri-approvals` hook installed (`approvals: 'shell-only'`); the form says that agy edits are not asked about |
| **allowed edits in its folders** | `ask` plus the **specialist grant** | same | **not offered** (no `auditedEdits`) |

The levels describe what the *CLI* may do unasked. Everything the CLI asks about is answered by **Yuri's judgment** (§6.7), which hands
only hard lines (and what it cannot settle) to the user. So:
- `readonly`: edits are denied by the profile before any question is raised. Reads, searches and the specialist's connectors are
  free. Shell asks (→ Yuri's judgment).
- `ask`: edits, shell, sub-agents and the rest raise requests. Yuri judges each; an edit inside its folders is *not* automatic
  at this level (the brain decides it), which is the difference from `edits`.
- `edits`: as `ask`, plus the **specialist grant**: a rule that says yes at once to edit/write tools whose target path resolves
  inside the specialist's folders. Everything else is judged as at `ask`.

The **specialist grant** generalises the routine grant (`routines/grants.ts`) **with the same runtime mechanism**, not static
allow rules. The CLI still asks for each edit, and Yuri answers: Claude through `approval_prompt` (`run-approvals.ts`), opencode through
the plugin `evaluate` hook → `/plugin/grant.check`. Static `Edit(//abs/**)` / opencode `resource` allow rules are **not** used: the CLI
would then never ask, nothing could be recorded, and Claude would lose its `auditedEdits` standing. No per-run `--settings` file is
needed, and the shared "Always" file is untouched. One grant per run, bound to the run's session id when the job creates its session,
revoked on every terminal state. Every auto-approval goes through `noteAutoApprovedPermission`, is recorded on the grant **and as a
`specialist_decisions` row (stage `rule`)**, and is appended to the run's `work_log` outcome as "## Changes Yuri approved automatically",
as routine runs do.

The grant lookup today is limited to `run.kind === 'routine' && run.routineRunId` (R25). It is extended **deliberately** to
`run.kind === 'job' && run.specialistId` with the specialist grant's own id, bound to that live session (R26 unchanged), with its own tests.
R27/R28 ("shell and sub-agents always ask on screen") are **changed for specialist runs only**: they still always *ask*, but the
asker is Yuri's judgment, and only a hard line reaches the user. Routine runs keep today's behaviour.

**When a specialist can no longer meet its level** (agy's approval hook removed, or an imported agent's CLI lacks the capability), the
form will not save that combination. An existing specialist that falls out of it stays saved and enabled, shows a warning on its card
and on the Agents tab, and its runs are refused before start with a spoken reason (§6.1). It is never silently downgraded or upgraded.

### 6.4 Connectors

A specialist may use only the connectors in `specialist.connectors`. Enforced in the loopback endpoint, which already knows the run
(`handleRpc` receives `brain.run` for CLI bearers; opencode via the `_meta` session → `specialistId` lookup, like `sessionKind`):
- `tools/list` hides hub tools from other connectors.
- `tools/call` to one is refused with "This specialist isn't allowed to use <connector>".
Yuri's own `yuri_*` tools stay available. **Connector writes are a hard line** (they leave the Mac): the hub's `yuri-conn-` card goes
to the user as today, never to Yuri's judgment. Reads on an allowed connector are free.

### 6.5 Skills and MCP servers

- **MCP servers = Integrations connectors.** In v1 a specialist's "MCP servers" are chosen from the Integrations hub (§6.4). They reach
  every brain the same way through the `yuri` MCP, which avoids the opencode problem (her MCP config is fixed at spawn).
- **Skills.** Each agent already loads the user's own skills (`~/.claude` skills for Claude; the user's opencode config for opencode).
  v1 cannot turn skills on/off per run uniformly. So the form lets the user pick from the skills that agent can see, and the chosen ones
  are named in the role brief ("Use these skills when relevant: …"). **Builder's call:** how to list the available skills per agent
  (directory scan of the agent's skills dirs is fine).

### 6.6 Importing existing agents

- **Sources:** Claude Code subagents in `~/.claude/agents/*.md` and `<project>/.claude/agents/*.md` for the user's project folders
  (frontmatter `name`, `description`, `tools`, `model`; body = prompt); opencode agents in `~/.config/opencode/agents/*.md`
  (and `agent/`), and the `agent` key of `opencode.json` (frontmatter `description`, `mode`, `model`; body = prompt). Today the user
  has two opencode agents (`l5-engineer-agent`, `laravel-architect`) and no `~/.claude/agents`.
- **Flow:** the Specialists tab shows "Found N agents you can add". Each row shows name, source, description, and a **Review & add**
  that opens the New-specialist form pre-filled (agent = its CLI, `good_at` = description clipped to 160, instructions = body,
  model if given and valid, permission defaults to **read-only** where the agent supports it, else **ask**). Nothing is added
  without the user saving the form.
- **A copy, not a link.** `source_json` records path and sha256. If the file later changes, the specialist shows "Changed on disk —
  review update", which opens the form with a diff of the instructions. Dismissed offers are remembered (kv) so they don't come back.
- Scan on Team page open and on `get_specialist_imports`. No background watcher.

### 6.7 Yuri's judgment (the approval broker for specialist runs)

A new `SpecialistJudge` (`apps/daemon/src/specialists/judge.ts`) sits in front of the `permission_request` path for any request whose
session or bearer belongs to a specialist run. It is called from the two code paths that consult the routine grant today:
`RunApprovals.ask` (`run-approvals.ts`; Claude's `approval_prompt` and agy's `run_command` both arrive here) and `grantCheck`
(`plugin-routes.ts`, opencode's `evaluate` hook). Nothing else changes for non-specialist runs. The request is normalised to `{kind, target, cwd, command?, tool, args}`.

**Stage 0, hard lines (never Yuri's, no override possible).** Checked first, with a fixed, tested classifier; a match sends the
request to the user as an ordinary card and records a `specialist_decisions` row with stage `hard_line`, decision `user`:
- **Outside its folders:** any edit/write/delete, and any shell command whose cwd or any absolute path argument resolves outside
  `specialist.folders` (symlinks resolved for the check). Reads outside the folders are *not* a hard line (they go to stage 1/2).
- **Irreversible or outward:** deletes (`rm`, `rmdir`, `git clean`, `git reset --hard`, `git checkout -- .`, `git branch -D`, …),
  `git push`/`gh pr …`/`gh release …`, `npm publish`, `docker push`, package installs that run scripts, `sudo`, `kill`, `launchctl`,
  `osascript`, and any network-leaving command (`curl`, `wget`, `ssh`, `scp`, `rsync` to a host, `nc`), plus every connector write.
- **Secrets:** reads of `.env*`, `*.pem`/`*.key`, `~/.ssh`, `~/.aws`, keychains, `~/.yuri/**` (run files, tokens, DB), `~/.config/opencode/*.json`,
  and `security`/`op`-style commands.
- **Money:** anything the over-budget gate would stop (the day's budget is already spent), and `yuri_delegate` from inside a
  specialist run (a specialist never spends on another agent).
- **Also fixed as hard lines by this design:** sub-agent tools (`Agent`/`Task`, agy's four, opencode `subagent`), and a command
  the classifier cannot parse (shell in a heredoc, `eval`, `bash -c` with a string, pipes into `sh`). Unparseable means the user.

**Stage 1, rules (instant, free).** `specialist_policy` rows, in order: the specialist grant (edits in folders at level `edits`),
the user's verdict rules ("always fine" / "shouldn't have" on a kind + pattern), and a small shipped default set — allow: reads and
searches anywhere not secret, `git status/diff/log/show/branch (list)`, `ls`, `cat`, `grep`/`rg`, `find`, the project's test/lint/typecheck/build
commands from its `package.json`/`Makefile` scripts, `pnpm|npm|yarn test|lint|typecheck|build`, `go test`, `cargo test`, `pytest`;
deny: writes to `node_modules`, `dist`, `.git` internals. A rule match answers at once and records stage `rule`.

**Stage 2, her brain (unclear cases only).** Anything left (an unknown command, an edit at level `ask`, a read outside the folders, a
file the rules say nothing about) goes to a **judgment call**: a tool-free run on the `BrainRouter` (the roll-up path: `summarise`-style,
`toolFreeRuns`, `summary` profile, fast tier, ≤ 20 s), with a fixed prompt holding the specialist's role, the task, the request, the
last 10 log lines and the hard-line list, answering JSON `{decision: 'allow' | 'deny' | 'user', reason}`. `allow` and `deny` are
applied `once` (never `always`); `user` raises the ordinary card with her reason attached ("Yuri wasn't sure: …"). A timeout, a
brain failure or malformed JSON is `user`. Judgment calls book spend as source `judge` (a new `SpendSource`, shown as "Yuri's judgment"
in the Spend panel) and are capped at **20 per run and 60 per local day** (`JUDGE_RUN_CAP`, `JUDGE_DAILY_CAP`); past the cap, stage 2
is skipped and the request goes to the user. A judgment call is a `BrainProgress` of kind `judge` too (it shows as a short tether pulse,
not a node). No Gemini call anywhere.

**Shell, when Yuri says yes.** The threat is not the environment: **any process running as the user can read
`~/.yuri/daemon-token` (0600, same uid), open the daemon socket with a caller-set Origin and send `permission_reply`, or read
`~/.yuri/opencode-brain.password` and reply on her opencode server.** Stripping env vars changes nothing, and stage 0 only sees the
command text, not what `pnpm test` goes on to execute. So a Yuri-allowed command is safe only when it runs **inside an OS sandbox that
denies it `~/.yuri`, the daemon and opencode ports, and the network**. The user chose "yes, in a sandboxed env", so that is the bar:
- **Claude runs:** Claude Code has a built-in sandbox (seatbelt on macOS; `sandbox` in settings: filesystem write allow-list, network
  off by default). Specialist runs get it **on** in Yuri's own `--settings` (write allow = the specialist's folders + the run's temp
  dir; read deny `~/.yuri/**`; network denied, with no allowed hosts in v1). With the sandbox on, Yuri may allow shell on Claude runs.
  **Spike first:** confirm 2.1.310's sandbox settings keys, that a deny-read of `~/.yuri` holds for Bash children, and that the daemon
  and opencode loopback ports are unreachable from inside it (a `curl` to 127.0.0.1:9600 must fail). If any of those fails, Claude shell
  stays the user's.
- **opencode runs:** 2.1.2 has **no shell wrapper config** (the `shell` key only lists acceptable shells) and no sandbox for its bash
  tool. `POST /api/session/:id/environment` can replace the env for a session's shell commands, but that does not reach the files above.
  **Therefore opencode shell stays the user's in v1** (R27 unchanged for it). The grant and stage-1 rules still answer edits and reads;
  only shell escalates. Revisit when opencode gains a sandbox.
- **agy runs:** no sandbox; `run_command` stays the user's (as today, via the `yuri-approvals` hook).
- Allowed commands run with the specialist's first folder as cwd unless the request names one inside its folders.
- The Agents tab says this per agent in plain words ("Claude Code: Yuri can approve commands (sandboxed)"; "opencode: commands ask you").

**Who judges.** Stage 2 is a new `Brain.judge(prompt, {timeoutMs})` on each adapter (tool-free, `summary` profile, fixed JSON
contract), **not** `summarise()` (its prompt is baked in and roll-ups deliberately book no spend). The router runs it on the
**primary `ai.brain`** with the normal fallback walk and the opencode last resort; agy is skipped (no tool-free mode). Spend is booked
`source: 'judge'` with the specialist's id, so the Spend panel and History attribute it to the specialist being judged.

**The user's own "always" rules.** A Claude run loads `~/.claude/settings.json` and an opencode run sees the user's saved "always"
answers, so a tool those allow runs **without reaching Yuri's judgment or the Decisions log** — the user's choice, as CLAUDE.md
already rules for her runs. Not suppressed. The Decisions tab notes it once at the top ("Your own agent 'always' rules apply first").

**Verification by the user (the loop that earns trust).** Every decision is a `specialist_decisions` row, shown live in the run's
side panel ("Yuri allowed `pnpm test` · rule") and afterwards on the Team page's **Decisions** tab (§7.1), newest first, filterable by
specialist and stage. Two buttons per row: **Shouldn't have** writes a `deny` rule for that kind + pattern (pattern = the exact
command or the path's directory, builder's call on the widening), **Always fine** writes an `allow` rule. Rules land in `specialist_policy`
with `source: 'user_verdict'`, are listed and editable on the same tab, and apply from the next request on. A verdict never creates a
rule that crosses a hard line (the UI does not offer the buttons on hard-line rows).

**What Yuri says.** Decisions are silent by voice except: the first `deny` of a run ("I stopped the Implementer from …"), anything sent
to the user ("The Researcher needs you: …", as today), and a run that ended because of a deny.

## 7. Renderer

Prototype: [`2026-10-29-specialists-prototype/`](./2026-10-29-specialists-prototype/prototype.html). It is the reference for look and
layout. Variants not chosen there (Lanes, Halo) are out.

### 7.1 Team page (`ViewId 'team'`)
Rail icon after Routines (the prototype's glyph), wired in the four places (`stores/ui.ts`, `Rail.tsx`, `views/index.ts`, `Stage.tsx`).
The badge counts runs that need the user. Tabs:

- **Live:** the **Constellation**. Yuri's node in the centre; each unfinished `brain_tasks` entry is a node tethered to her. The tether
  dashes flow while the run reports steps, and go still when idle for > 20 s. Tones use tokens: `--good` working, `--warn` needs you
  (pending approval or question for that run), `--danger` failed (kept 10 min, as `BrainTasks` keeps finished tasks). Idle enabled
  specialists sit in a roster strip at the bottom. Clicking a node opens the **side panel**: name, agent · model · elapsed · cost so far
  (when the brain reports it), the live log, the run's pending approval card(s), `specialist_allow_edits` card and question inline (same components and reply
  messages as everywhere else), and **Stop** (`cancel_brain_task`). Clicking an idle specialist opens it in the Specialists tab.
  Beyond 8 nodes they ring in a second orbit. **Builder's call:** the exact layout math.
- **Specialists:** list (cards as in the prototype) with enable toggle, edit, delete (confirm), **New specialist** (with *Code
  reviewer* and *Researcher* as starter templates), and the import offers (§6.6). The form validates against the chosen agent:
  only its models and efforts; permission options it can't support are disabled with the reason; folders from the user's project
  folders or a picker; connectors from the hub's connected ones.
- **Agents:** one row per agent from `thinker_status.statuses` + `thinker_models.agents[]` (status, version, capabilities as plain
  words), Refresh (`get_thinker_models {force:true}`), the agy hook install offer, and how many specialists use it. Codex is shown as
  "not supported yet".
- **History:** runs from `work_log` (+ spend), newest first, filter by specialist, paged (50). Each row: task, specialist, outcome,
  duration, cost (or tokens for agy, never invented), when. Expanding a row shows the outcome text, the auto-approved changes and the
  decisions Yuri made for it.
- **Decisions:** the verification loop of §6.7: every judgment newest first (what, for which run, allow/deny/user, rule/brain/hard line,
  reason, cost), filter by specialist and stage, the two verdict buttons, and below it the **policy** list (the rules in force, with
  source, each deletable). Hard-line rows have no buttons. Tab badge = decisions not yet looked at (kv watermark).

The Team rail badge now counts runs that need the user **plus** unseen "Changed by Yuri" entries.

### 7.2 Satellites around the orb (and Mochi)
A new overlay component in the stage that reads `--orb-live-x/-y/-r` (written every frame by `lib/presence.ts publishPresence`, which both `Orb.tsx` and `Mochi.tsx` call in stage mode) and
draws one satellite per unfinished task from `brain_tasks`: initials (specialists) or a glyph (brain, job, routine). Each sits on an
orbit at `r + 26px` (scaled down in the corner), tethered by a thin line that pulses once per new log line. `--warn` when it needs
the user. Hover shows `"<name> · <latest step>"`, and click opens Team/Live with it selected. At most 6 satellites, then a `+N` dot.
They move slowly (one orbit ≈ 40 s) and pause while Yuri speaks, so they never compete with her. `prefers-reduced-motion` gives static
positions with no pulse. Pointer events only on the dots (the orb canvas stays `pointer-events: none`). Hidden in the tray/mini window.

### 7.3 In motion
Rows from specialist runs show the specialist's name and initials ("Code reviewer · Reading changed files · 2m · sonnet") instead
of the generic job label. Everything else is unchanged, including the user's own sessions, which stay here.

## 8. Daemon ⇄ UI contract (additions)

UI → daemon: `get_specialists`, `create_specialist {specialist}`, `update_specialist {id, patch}`, `delete_specialist {id}`,
`set_specialist_enabled {id, enabled}`, `get_specialist_imports`, `dismiss_specialist_import {path}`,
`get_specialist_history {specialistId?, before?, limit?}`, `undo_specialist_change {versionId}`,
`get_specialist_decisions {specialistId?, stage?, before?, limit?}`, `set_decision_verdict {id, verdict}`,
`delete_specialist_rule {id}`, `mark_decisions_seen {upTo}`.
Daemon → UI: `specialists_state {specialists, changedByYuri: [{versionId, specialistId, reason, at}]}` (broadcast on change and in
the join snapshot), `specialist_op_result {ok, errors?}` (asker only), `specialist_imports {offers}` (asker only),
`specialist_history {rows, hasMore, request}` (asker only), `specialist_decisions {rows, hasMore, request}` (asker only),
`specialist_decision {row}` (BROADCAST on every new judgment, so the open side panel updates live),
`specialist_policy {rules}` (broadcast on change and in the join snapshot). Yuri's roster changes and rights requests ride the existing
`activity` and `permission_*` channels (`specialist_rights` card kind).
`BrainProgress` gains `specialistId?`, `jobId?`, `sessionId?`, `costUsd?`, `toolUseCount?`, `tokens?`, `flagged?` and
`needs?: 'approval' | 'question'` (and its terminal stages gain `blocked`, §10a), so the Team page,
satellites and In motion can draw from `brain_tasks` alone. Both sides of every new type must be handled (CLAUDE.md §4).

## 9. Constraints

- No new `generateContent` calls (§6 of CLAUDE.md). The roster costs prompt tokens only. It is capped (§6.2).
- Every brain safety invariant in CLAUDE.md "The brain (pluggable)" stays as is: bearer per run, `//` absolute paths, exact-only
  Always (the per-run grant settings file is separate from the shared Always file), shell and sub-agents always ask, and agy fails closed.
- Spend booked once per run. agy reports tokens only.
- Config/DB: SQLite with idempotent migrations. No new `config.json` keys are needed.
- Tests: store, validation (agent ↔ permission ↔ model), roster block, name-match override, folder resolution, grant scoping (in vs
  out of folder), endpoint connector filter, import parsing (both formats), and renderer pure logic (constellation and
  satellite layout, node tone from `BrainProgress`). For the judge: **a table-driven hard-line test is mandatory** (every example in
  §6.7 stage 0, plus symlink escapes, `..` paths, `bash -c`, heredocs, pipes to `sh`, env-prefixed commands, and `cd` chains), rule
  ordering, the stage-2 JSON parse with timeout/garbage → `user`, the per-run and daily caps, verdict → rule → next request, and
  "no verdict can create a hard-line-crossing rule". The Claude sandbox needs a live opt-in test (`YURI_CLAUDE_IT=1`) that proves,
  from inside a Yuri-allowed Bash, that `~/.yuri/daemon-token` is unreadable and `127.0.0.1:9600` unreachable. Plus a manual walk in
  the running app (`docs/TESTING-specialists.md`).

## 10. Calls I made (not asked of the user)

- Specialists live in SQLite, not `config.json`.
- No fallback to another agent when a specialist's agent is down; the run fails with a spoken reason.
- A specialist with no folders runs in `~/.yuri/workspace`. A folder outside its list is refused.
- "MCP servers" in v1 means Integrations connectors. Skills are named in the role brief, not toggled per run.
- Import is a copy with change detection, defaulting to read-only where possible.
- The constellation and satellites show *all* of Yuri's unfinished work (thinks, plain jobs, routines), with specialists named.
- At most 6 satellites (+N), pausing while she speaks.
- Starter templates for Code reviewer and Researcher in the New-specialist form, not pre-created specialists.
- **Dropped the once-per-run start card** for Yuri-picked `edits` specialists (the user had said yes to it earlier, before asking for
  fewer prompts). With Yuri judging each request and the hard lines fixed, it added a prompt without adding safety. Say so if you want it back.
- The exact hard-line command list in §6.7 stage 0, and "unparseable → user", are my call. Widen the list freely; never shorten it without a test.
- Stage-2 judgment calls are capped (20/run, 60/day) and run tool-free on the fast tier, so a chatty specialist cannot spend the day's budget on being judged.
- Yuri's roster changes default to read-only and keep an on-screen yes only for raising to "allowed edits"; everything else is told, with Undo, never asked.
- A specialist run can never call the roster tools or `yuri_delegate` (so a specialist cannot grow the team or spend on others).
- **Shell is Yuri's to approve only under Claude Code's sandbox.** Env-stripping was my first idea and the reviewer showed it does not
  protect her (the token files are readable by any same-user process). opencode and agy shell stay with the user in v1.
- Judgment calls run on the primary `ai.brain` (not the specialist's agent) through a new `Brain.judge`, so one brain's "taste" judges the team.
- The user's own agent "always" rules keep applying first and are not logged as decisions.
- The "allowed edits" grant answers each edit at runtime (audited), never as a static allow rule.
- `yuri_delegate` to a specialist returns at once. The run is independent of the think and books as a normal job.
- A specialist whose agent can no longer meet its level stays saved, is flagged, and is refused at run time (never silently changed).
- The voice tool takes the specialist as a free string checked by the daemon, because Live tool enums can't change mid-session.
- `work_log` gains `brain` and `model` columns so history shows the real agent.

## 10a. Borrowed from Claude Code's own subagent harness

A static read of the installed Claude Code CLI (2.1.310) on 2026-10-29, for patterns, not code. Each line names the section it changes.

- **Fail-closed order (§6.7, confirmed).** Claude Code runs deterministic local clamps and read-only allow-lists first, a classifier
  second, and treats "classifier unavailable" or "no verdict" as *block*, never allow. Yuri's stage 0 → 1 → 2 with "timeout → user"
  is the same shape. Add: every decision row carries a `reasonType` (`hard_line` · `rule` · `grant` · `verdict_rule` · `brain` ·
  `brain_timeout` · `cap`), as Claude Code logs `decisionReason.type`, so the Decisions tab can group by *why*.
- **Non-classifiable is a flag, not a verdict (§6.7).** Claude Code marks requests `classifierApprovable: false` with a circuit-breaker
  reason, and nothing downstream can approve them. Yuri's hard-line rows are that flag: the buttons are absent *and* the judge is never
  called for them, even at stage 2.
- **A child only narrows (§6.3).** A Claude subagent's `permissionMode` applies only if it is stricter than the parent's. A specialist's
  level is likewise capped by the run's base profile: `edits` on a `readonly` routine-style base is impossible by construction.
- **Review the hand-back (§6.1, §8).** Claude Code passes a subagent's final report through auto mode as `send | flagged | withheld`
  and back-slashes harness markup in flagged ones. A specialist's final text goes through the same redaction that `job-progress.ts`
  already applies, plus: control-tag-shaped lines (`<system-reminder>`, `<task-notification>`, "ignore previous…") are neutralised
  before the text reaches Yuri's prompt or the user's screen, and the run's History row shows a "flagged" chip when that happened.
- **Usage rides the completion (§6.1).** Each subagent result carries `<usage>tokens / tool_uses / duration_ms</usage>`; the ledger
  needs no second call. Yuri's `BrainProgress` end event carries the same three, so History can be drawn from `brain_tasks` before
  the spend row lands.
- **Live progress shape (§7.1, §8).** Claude Code keeps `{toolUseCount, tokenCount, lastActivity}` plus a 5-entry recent-activity
  ring per task. `BrainProgress` keeps its 50-line log, and adds `toolUseCount` and `tokens` so the side panel's header has numbers
  without parsing log lines.
- **Fixed completion statuses (§8).** `completed | failed | killed | blocked` ("blocked" = ended waiting on a hard line that was never
  answered). Yuri's `BrainStage` terminal set gains `blocked` alongside `done | failed | cancelled`, so a run that timed out on a card
  is not shown as a plain failure.
- **Transcript per run, under the session (§6.1).** `…/subagents/agent-<id>.jsonl`, 30-day cleanup. Yuri keeps `~/.yuri/jobs/<id>.log`
  today (header, brief, final text only). Add the run's decision rows to it on completion, and prune it with the same 90-day window as
  `specialist_decisions`.
- **Concurrency (§6.1, avoid).** Claude Code allows 20 parallel subagents and refuses new spawns on `maxBudgetUsd`. Yuri keeps **2 at
  once** (as routines), a **depth of 1** (a specialist cannot spawn; already a hard line), and the over-budget gate *before* spawn.
- **Duplicate names on import (§6.6).** Claude Code resolves same-name agent files by `readdir` order and drops the loser silently.
  Import must list both and let the user pick, never choose.
- **Headless with no approval surface = deny (§6.7).** When no window is open, Claude Code denies a subagent's permission request
  outright. Yuri's hard lines do the same (a card with no window → denied, as `askClaudeApproval` already does); stage 1 and 2 keep
  working unattended, which is the point of the judge.

Not borrowed: Claude Code's classifier is server-side and fails on context-window overflow; Yuri's judge is local, tool-free and capped,
and sees only the request plus the last 10 log lines, so it has no overflow mode to design around.

## 11. Left to the builder

Exact layout math for the constellation and satellites. How available skills are listed per agent. Name-match looseness. Paging details.
Visual details within the prototype's look. Test file layout. How wide a verdict's rule pattern is (exact command vs. its first word;
exact path vs. its directory). The stage-2 prompt wording. The Claude sandbox spike in §6.7 (its fallback is there too).
