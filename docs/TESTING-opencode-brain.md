# opencode brain (v2) — parity checklist

The switch from opencode v1 to Yuri's own pinned opencode 2.1.2 passes when every check below
behaves like today (spec §8, "works like today first"). Work top to bottom in the running app; each
check says **Do** and **Expect**. Write the result next to it (✅ / ❌ + a note). A ❌ reopens the
task named in brackets.

**Already verified live (Task 16), not in the app.** Items marked **[live ✓]** were checked against
the real 2.1.2 binary in a throwaway HOME (a copy of your opencode DB, a copy of
`~/.config/opencode`, free `opencode/*` model only), by
`apps/daemon/src/brain/opencode-brain.integration.test.ts` and by hand. They still need the in-app
pass, because the app adds the voice, the UI cards and the real connectors.

**Before you start**
1. `pnpm install && pnpm build`, then `pnpm dev` (or install the DMG from `pnpm package` and run it
   from `/Applications`).
2. The first start downloads opencode 2.1.2 (~85 MB) into `~/.yuri/opencode/2.1.2/`. The thinker
   shows *downloading* and then *ready*. **[live ✓ — download, checksum, version check]**
3. Pick a thinker model you are happy to spend on (Settings → thinker model). The checks below cost
   a few prompts each.
4. Have iTerm2 open and a scratch folder (e.g. `~/scratch/brain-test`) for anything that writes files.
5. Keep the Activity Log open (it shows every approval and auto-approval).

---

## 1. Thinking

### 1.1 Think
**Result (2026-10-23, dev):** ✅
- **Do:** say "think about the pros and cons of SQLite vs Postgres for a small app".
- **Expect:** "on it" (or similar) at once — the voice reply does not wait on opencode. The answer is
  spoken when it comes back. No approval card. In opencode's session list a "Yuri" root session
  exists and the think is a child of it, archived afterwards.
  **[live ✓ — child of the root (ruling 8), brief added to the prompt, answer returned]**

### 1.2 The brief and memory
**Result (2026-10-23, dev):** ✅
- **Do:** tell Yuri a fact ("remember I take my coffee black"), then say "think: how do I take my coffee?".
- **Expect:** the think answers from memory (the `yuri` plugin's brief and `recall` tool).
  **[live ✓ — plugin `yuri` active, brief fetched on the first prompt, `tools.yuri.recall` reaches the daemon]**

### 1.3 A memory save from opencode
**Result (2026-10-23, dev):** ✅
- **Do:** "think: decide on a name for my scratch project and remember it".
- **Expect:** a new memory appears (Memory view), tagged "(via opencode)". No approval card.

## 2. Jobs

### 2.1 A job
**Result (2026-10-23, dev):** ✅
- **Do:** "use opencode to create a README in ~/scratch/brain-test describing the folder".
- **Expect:** a job card with live progress; the file is created; "done" is spoken. Approvals: as
  today for a job (edits in your folder do not ask; outside the folder or `.env` reads do).

### 2.2 Open in terminal
**Result (2026-10-23, dev):** ✅
- **Do:** on the running/finished job card, **Open in terminal**.
- **Expect:** a new iTerm tab opens opencode 2.1.2 on that session (it shows the job's transcript).
  `echo $OPENCODE_PASSWORD` in that tab's shell after you quit opencode prints nothing.
  **[live ✓ — `opencode --server <url> -s <id>` authenticates with OPENCODE_PASSWORD (without it:
  "requires a password; set OPENCODE_PASSWORD") and opened the session in the TUI]**

### 2.3 The opencode window
**Result (2026-10-23, dev):** ✅
- **Do:** open the opencode web window from the job card.
- **Expect:** it opens signed in, on that session; no login prompt.
  **[live ✓ — pair → `/auth/connect/<code>` → 302 + session cookie. The SPA shell itself is served
  without auth; only `/api/*` sends `WWW-Authenticate: Basic`, so the Basic fallback fires on the
  page's API calls, not on the navigation]**

### 2.4 Daemon restart mid-job
**Result (2026-10-23, dev):** ✅
- **Do:** start a slow job ("use opencode to run `sleep 90` in ~/scratch/brain-test, then say done").
  While it runs, quit Yuri (tray → Quit) and start it again.
- **Expect:** the job does not run twice. After the restart it is reported as interrupted (or
  finishes if it was already done); your own opencode service does not pick it up.
  **[live ✓ — your `serve --service` resumed a running TOP-LEVEL session (control) but left Yuri's
  running child session alone, also in a different folder from the root]**

## 3. Routines — count the approvals

Today (v1) as the baseline:

| Run | Today (v1) | Expected now |
|---|---|---|
| Routine, read-only (default) | edits refused; each command asks once on screen | same: edits/writes/subagents refused (readonly profile), each `shell` asks once |
| Routine, **allow mode**, one file edit + one command | **0** cards — every opencode permission auto-approved once, logged `auto-approved` | **0** cards — `grant.check` raises each `ask` to allow (ruling 26), logged `auto-approved` with the run id; a subagent still asks |
| Allow-mode routine making one connector write (e.g. a draft email) | **0** cards (grant token) | **0** cards (grant resolved from the calling session) |

### 3.1 Read-only routine
**Result (2026-10-23, dev):** ✅
- **Do:** Routines → new → "every day at <in 2 minutes>: list the files in ~/scratch/brain-test and
  summarise them" (allow changes off). Wait for it, or **Run now**.
- **Expect:** a result card; no approval card unless it runs a command (then exactly one per command).

### 3.2 Allow-mode routine
**Result (2026-10-23, dev):** ✅
- **Do:** a routine with allow changes **on**: "create ~/scratch/brain-test/routine.txt with today's
  date, then run `ls` there". **Run now**.
- **Expect:** **zero** approval cards. The Activity Log shows each auto-approval; the run's details
  end with "## Changes Yuri approved automatically" listing them.

### 3.3 Allow mode by voice needs a tap
**Result (2026-10-23, dev):** ✅
- **Do:** by voice, "make a routine every morning that tidies my scratch folder, and let it make changes".
- **Expect:** an on-screen confirmation before it is saved (unchanged from today).

## 4. Connectors

### 4.1 Connector read
**Result (2026-10-23, dev):** ✅
- **Do:** "think: what's on my calendar tomorrow?" (with Calendar connected).
- **Expect:** **no** approval card. **[live ✓ — `tools.yuri.find_connected_tools` / `use_connected_tool`
  callable from codemode with no opencode approval; the config-level `yuri_*` allow is merged into
  every agent's rules]**

### 4.2 Connector write
**Result (2026-10-23, dev):** ✅
- **Do:** "use opencode to draft an email to myself saying hello".
- **Expect:** **exactly one** card — Yuri's connector write approval (as today). Not two: opencode itself
  does not ask for `yuri_*` tools.

### 4.3 "Always" on a connector
**Result (2026-10-23, dev):** ✅
- **Do:** repeat 4.2 and answer **Always**; then a third time.
- **Expect:** the third draft goes through with no card.

### 4.4 Your own Reach entry stays out of Yuri's server
**Result (2026-10-23, dev):** ✅
- **Do:** nothing — check the Activity Log after start.
- **Expect:** no "yuri-notch" connection errors from Yuri's server, and connector tools are not listed
  twice. **[live ✓ — a full disabled `yuri-notch` entry overrides yours; the partial `{disabled:true}`
  was dropped by 2.1.2 as malformed and is no longer used]**

## 5. Questions and workers

### 5.1 A question from Yuri's own session
**Result (2026-10-23, dev):** ✅ — with the poem prompt below. Note: "ask me which city before you start" is answered by the voice model itself before dispatch (opencode got the city in its task and made no tool calls), so that phrasing does not exercise the card. Use: "use opencode to write a two-line poem into ~/scratch/brain-test/poem.md. Don't ask me anything yourself — tell opencode to ask me for the topic with its question tool." Answer on the card (forms are not answerable by voice).
- **Do:** "use opencode to plan a trip, and ask me which city before you start".
- **Expect:** the question is spoken (one at a time, not mid-sentence) and shown as a card; answering
  by voice or tap continues the job.

### 5.2 Claude Code named by voice
**Result (2026-10-23, dev):** ✅ on re-test (Claude job used for the named task; its approval showed as a Yuri card). Earlier run ❌, fixed by (named workers + Claude Code approval_prompt card) — (a) the voice model called `think` without `workers` although the user named Claude Code (session metadata had no workers), so opencode never tried `yuri_delegate` and wrote the file itself via an approved `shell` (`cat > todo.md`); (b) a direct voice dispatch to Claude Code had its Write denied headless and there is NO approval path for Claude Code jobs into Yuri (pre-existing, same flags on main). Fix: derive workers deterministically + Claude Code `--permission-prompts host --permission-prompt-tool` → Yuri approval card. Re-test after.
- **Do:** "think about this repo's tests, and use Claude Code to run them".
- **Expect:** opencode hands the task to Claude Code (a Claude job appears); its result comes back
  into the think.

### 5.3 Delegate refused when not named
**Result (2026-10-23, dev):** ✅
- **Do:** "think about this repo's tests and run them" (no worker named).
- **Expect:** opencode does the work itself; no Claude Code or agy job is started.

## 6. The notch on your own opencode

### 6.1 Approving your TUI session
**Result (2026-10-23, dev):** ✅ — also as a grouped card (three requests from one session → one card, Allow all)
- **Do:** in iTerm run your own `opencode` (your service) in a scratch folder and ask it to create a
  file outside the folder.
- **Expect:** the approval card appears in the notch under that session; answering there clears the
  TUI prompt. Yuri's own sessions never appear as yours.
  **[live ✓ — `session.active()` is a plain `{<id>: {type}}` record, `permission.request.list({location})`
  and `form.list({location})` are `{data: [...]}`, `session.list({parentID: null, directory, search,
  archived: false})` returns the root — the shapes the notch and reconcile read]**

### 6.2 Recent
**Result (2026-10-23, dev):** ✅
- **Do:** notch → Recent.
- **Expect:** your past opencode sessions are listed; Yuri's root and its children are not shown as yours.

## 7. Packaged app (outside the repo)
**Result (2026-10-23, /Applications):** ✅

- **Do:** `pnpm package`, copy `Yuri.app` to `/Applications`, open it.
- **Expect:** first start downloads opencode into `~/.yuri/opencode/2.1.2/`; the thinker reaches
  *ready*; no "Yuri's plugin is missing" error. **[live ✓ — packaged daemon started from a copy
  outside the repo under Electron's Node: binary fetched, server started, `/api/plugin` lists `yuri`
  active from `Resources/daemon/opencode-plugin`]**

## 8. Fixes from the parity walk (2026-10-23)
**Result (2026-10-23, dev):** ✅ all —
- ⌘-Tab/Dock: Yuri is listed while the main window is open, and not with only the notch.
- Grouped approval cards in the main window and the notch: per-row answers, Allow/Reject all, one notify per burst.
- A long command scrolls inside its card; the buttons stay visible.
- A job's closing question answered by voice continues the same job (`continueJob`).
- A job in a new folder runs in that folder (per-folder roots), and the project is the folder, not a file.

## 9. Ledger cleanup (branch fix/opencode-brain-ledger, 2026-10-24)
**Result (2026-10-24, dev):** ✅ all —
- Turning OpenCode watching off disconnects from your service and clears its cards and rows; turning it back on brings back a pending card.
- A short outage of your service (under ~10 s) does not redraw its cards.
- Her question cards show "Other…" when free text is allowed; a typed answer is used.
- A job opencode hands to Claude Code gets an Activity row and a memory entry. Phrase it as "Have opencode … and have it hand … to Claude Code": a file-writing ask that only names Claude goes straight to Claude Code, by design.
- Nothing under her workspace becomes a project.
- Open in terminal types only `/bin/sh '<script>'`.
- The opencode window opens in its own session.
- Her server is recovered on 4196 after the daemon is killed.
- No secrets appear in the Activity log.

---

### Known, not regressions
- Your `superpowers` plugin and skills load into Yuri's sessions (about 11k input tokens per think;
  ruling 13 — your choice to share your setup). The `opencode-antigravity-auth` plugin loads too.
- Your local MCP servers (`chrome-devtools`, `rea`) start inside Yuri's server as well, one set per
  folder she works in; they stop with her server.
