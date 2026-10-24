# Notch + agents — live test checklist

What only a person at the keyboard can prove. Work top to bottom; each check says **Do** and
**Expect**. Note anything that differs (a screenshot helps) and tell Claude which check number.

**Before you start**
1. `pnpm install && pnpm build` in the repo, then `pnpm dev`.
2. Open the notch (click it or Alt+Space) → ⚙ settings → make sure the notch is on.
3. Have iTerm2 open. Use scratch folders (e.g. `~/scratch/notch-test`) for anything that creates files.

---

## A. Phase 2 — watching your agents + approvals (parked earlier)

### A1. Claude Code hooks
- **Do:** settings → *Watch my own sessions* → **Claude Code** → **Install…** → **Confirm**.
- **Expect:** the confirm lists 7 hook entries; afterwards `~/.claude/settings.json` still has your
  `cc-status` hooks and `statusLine`, and a backup exists in
  `~/Library/Application Support/AgentNotch/backups/`.

### A2. Claude approvals from the notch
- **Do:** in iTerm2 run `claude` in a scratch folder; ask "run `touch notch-a2.txt`".
- **Expect:** the notch glows and a card appears under that session. **Yes** → the file is created.
- **Do:** ask again with another name → **No**. **Expect:** Claude reports "Denied from the notch."
- **Do:** ask a third time and don't touch the notch.
  **Expect:** after the hold time (default 30 s) Claude's own "Do you want to proceed?" prompt
  appears in iTerm. *Also note: did Claude's prompt show immediately or only after the 30 s?*

### A3. Claude question from the notch
- **Do:** ask Claude "ask me a multiple-choice question about which database to use".
- **Expect:** the question shows in the notch with one button per option; clicking one continues Claude.

### A4. Your own OpenCode (v2 background service)
The notch watches YOUR opencode v2 background service (found through its registration, never
started by Yuri). Yuri's thinker is a separate private server on port 4196 with its own password;
it plays no part here, and nothing is attached to it.
- **Do:** with your opencode service running (settings → OpenCode reads `built-in`), in a new
  iTerm2 tab in a scratch folder run plain `opencode` (not `--standalone`, whose sessions are not
  shown) and ask it to create a file outside the folder (e.g. `/tmp/notch-a4.txt`).
- **Expect:** its session row appears in the notch; the permission appears there too, and
  answering it in the notch clears the TUI prompt (the reply goes to your service).
- **Do:** stop your opencode service. **Expect:** within ~10 s the OpenCode row reads
  `not_running` and its cards go; Yuri does not start it. Start it again → `built-in` within ~10 s.
- **Expect:** Yuri's own sessions (titled `Yuri · …`, they share your opencode DB) never show as
  rows or cards in your notch.

### A5. Voice approval (owner only)
- **Do:** settings → **This is me** → pick yourself. Trigger a Claude approval (A2), say "approve".
- **Expect:** it's approved. Say "always" on the next one → Yuri refuses aloud ("tap Always in the
  notch") and the card stays. If possible, have someone else say "approve" → refused.

### A6. Yuri's own jobs stay out
- **Do:** ask Yuri by voice "use Claude Code to list the files in creamy-heaven".
- **Expect:** no notch card and no row in *your* sessions for that job.

### A7. Yuri closed
- **Do:** quit Yuri completely; run `claude` and trigger an approval.
- **Expect:** Claude's own prompt appears immediately (no 30 s wait). Re-open Yuri afterwards.

### A8. agy file-write approval
- **Do:** run a new `agy`, ask "create a file named notch-a8.txt".
- **Expect:** a card with the file path; **Yes** creates it (if agy still waits on its own prompt
  after Yes, report it).

### A9. Remove restores your files
- **Do:** settings → **Remove** for Claude Code, OpenCode and Antigravity.
- **Expect:** each config is back exactly as before (Claude can diff
  `~/.claude/settings.json` against the backup for you).

### A10. Background Claude sessions stay hidden
- **Do:** restart `pnpm dev` (the notch refreshes its hook script on start); let claude-mem run (or run `claude -p "hi"` in a terminal).
- **Expect:** no "observer-sessions" / headless rows in the notch; your interactive `claude` sessions still show. No row shows the model `<synthetic>`.

### A11. One voice when the notch opens mid-speech
- **Do:** with voice on, ask Yuri something long; while she is speaking, open the notch (click or Alt+Space).
- **Expect:** her voice continues once, from the same window — never two overlapping voices. After her
  turn ends, the notch (now focused) carries her next reply.

### A12. Drag the notch along the top edge
- **Do:** press on the folded notch and drag left / right. **Expect:** it slides along the top
  edge only (never down); a plain click still opens it; open it near an edge → the panel stays
  fully on screen. Restart `pnpm dev` → it comes back where you left it. Double-click → back to centre.

### A13. Not in Mission Control
- **Do:** open Mission Control / the window switcher. **Expect:** no empty "Yuri" notch window.

---

## B. Agent plugins — talk to your agents (built overnight)

Design: `docs/superpowers/specs/2026-10-21-yuri-agent-plugins-design.md` (layout B mockup approved).
The open notch is now wider (two panes: your sessions left, the chosen one right).

### B1. Turn on typing (one consent gate)
- **Do:** notch settings → **Type into iTerm2 sessions** → on.
- **Expect:** if macOS asks to let Yuri control iTerm2, click OK. If you said no earlier, the
  setting shows "Allow Yuri in System Settings › Privacy & Security › Automation".
- With it **off**, the session view shows "Turn on Type into iTerm2 sessions…" instead of the
  message box, hand-off menu and New session.

### B2. Send a message from the notch
- **Do:** run `claude` in iTerm2 (A1 hooks installed), open the notch, pick that session, type
  "also print today's date" → **Send**.
- **Expect:** a confirm strip "Send this to Claude Code · <folder>?" with the exact text →
  **Send ↵** → it appears in **that** Claude tab only (not the front tab).
- **Do:** start typing something in that Claude tab (don't press Enter), then send again from the notch.
- **Expect:** refused: "You seem to be typing in that tab — I didn't send it." with **Send anyway**.
  Send anyway → it's sent.
- **Do:** send a two-line message. **Expect:** "Send one line at a time."
- **Do:** quit Claude in that tab (`/exit`) so the tab shows a shell prompt, then (while the row
  still lingers) try to send. **Expect:** no message box on the ended row; a send that slips through
  says "That session has ended." / "That tab isn't showing Claude Code anymore." — **never** a
  Send anyway button, and nothing is typed into the shell.

### B3. Confirm expiry
- **Do:** Send → wait 61 s without confirming → click **Send ↵**.
- **Expect:** "That one has expired." — nothing is typed.

### B4. Voice
- **Do:** (owner set, A5) say "tell Claude in <folder name> to also add a test".
- **Expect:** Yuri reads it back ("Send to Claude in <folder>: … — okay?"), the strip shows in the
  notch; say "yes" → sent. Someone else's "yes", or "yes" after 60 s → refused / expired.
- **Do:** say "send anyway" after a typing refusal. **Expect:** sent.
- **Expect:** the voice strip ("… (asked by voice)") shows in **every** notch window and a click on
  its Send confirms too. It does not take keyboard focus.
- **Do:** say "run an OpenCode agent to create a file in <folder>". **Expect:** Yuri runs it as her
  OWN job (it shows under Yuri's jobs; nothing opens in iTerm2, no Start strip). By voice she only
  sends to or resumes your sessions; starting one or handing off is done from the notch.
- **Expect:** Yuri never sends in the same breath as the read-back: if she tries, she says "Say yes
  after I read it back." Only a "yes" you speak after the read-back counts (same for answering an
  agent's question: "Answer after I have asked the question.").

### B5. Transcript / Changes / Open in iTerm
- **Do:** pick a session → **Transcript** and **Changes** tabs.
- **Expect:** recent conversation and its file edits as −/+ lines. **Open in iTerm ↗** brings that tab to the front.

### B6. New session / resume / hand-off
- **Do:** **＋ New session…** → OpenCode → a project folder → confirm.
- **Expect:** a NEW iTerm2 tab opens in that folder running `opencode` — also when iTerm2 was not
  running (it may restore old windows; the command must land in the new tab, never a restored one).
- **Do:** quit a Claude session, then (while its row lingers) **Resume…** in its pane → confirm.
- **Expect:** a new tab running `claude --resume <id>` in that folder.
- **Do:** after agy answers something, pick the agy row → **Hand off to… ▾ → Claude Code** → confirm.
- **Expect:** the strip shows "Handed off from Antigravity (<folder>):" + agy's last reply; a new
  tab opens running Claude with that text as its first prompt.

### B7. OpenCode attached to Yuri's server (no typing)
- **Do:** with an `opencode` session on your service (A4), send it a message from the notch.
- **Expect:** it arrives in that TUI via your service (works even if you're typing in that tab).

### B8. Reach Yuri (your agents can reach Yuri)
- **Do:** settings → Claude Code → **Reach Yuri → Install…** → confirm (the plan shows
  `claude mcp add -s user … yuri-notch … Bearer ••••`).
- **Do:** in a NEW Claude session ask it to: "notify me via Yuri that the build finished",
  "ask me via Yuri which colour to use", "remember via Yuri that I prefer tabs".
- **Expect:** a notification; Yuri asks you aloud (only when she's not mid-sentence; with voice
  off a notch card with a reply box appears) and your answer reaches Claude; the note appears in
  Yuri's memory ("… (via Claude Code)").
- **Do:** ask it to use one of your connected tools (e.g. "list my calendar via Yuri").
- **Expect:** an approval card **every time** (no Always button).
- **Do:** OpenCode → Reach Yuri → Install, and a 60-second "ask me via Yuri" from OpenCode.
  **Expect:** the answer still arrives (OpenCode doesn't time out first).
- **Do:** Remove. **Expect:** `claude mcp list` no longer shows `yuri-notch`.

### B9. Port stability
- **Do:** restart `pnpm dev` (daemon restarts), then repeat one B8 "notify me via Yuri".
- **Expect:** it still works (Yuri's agent port stays 4198). If a busy-port error appears in the
  activity log, reinstall Reach Yuri.

---

## C. Recent sessions + usage (built overnight — design `docs/superpowers/specs/2026-10-21-yuri-recent-and-usage-design.md`, my calls unconfirmed)

### C1. Recent tab
- **Do:** open the notch → left pane **Recent**.
- **Expect:** your Claude Code, OpenCode and agy sessions from the last 30 days, newest first, each
  with a title (first prompt), folder and time. Type in the search box (try `(` or `*` too) →
  the list filters, no errors.

### C2. Read and resume a past session
- **Do:** pick a past Claude session → its transcript shows (read-only) → **Resume** → confirm.
- **Expect:** a NEW iTerm2 tab opens in that folder running `claude --resume <id>` and continues
  that conversation. With *Type into iTerm2 sessions* off, Resume is disabled with the consent hint.
- **Do:** resume a session whose folder you deleted. **Expect:** "That folder no longer exists."

### C3. Usage strip
- **Expect:** the top of the open notch shows Yuri's Gemini usage per model (today vs 20/day,
  "cooling down" after a quota error), "Claude limits aren't available", and each live Claude
  session's context size in tokens ("84k context").

---

## D. Phase 4 (built overnight — design `docs/superpowers/specs/2026-10-21-yuri-notch-phase-4-design.md`, my calls unconfirmed)

### D1. Files + History tabs
- **Do:** pick a session that edited files → **Files** tab.
- **Expect:** the files it touched with change counts; clicking one shows only that file's diffs.
- **Do:** **History** tab. **Expect:** past sessions (any agent) in the same folder, each with
  **Resume** (confirm first; consent-gated).

### D2. Hermes
- **Do:** settings → **Hermes** → **Install…**.
- **Expect:** if `~/.hermes/config.yaml` has **no** `hooks:` section, the plan shows the block it
  appends (between `# >>> agent-notch` markers) and Install works; the first Hermes run asks you
  once to allow the hooks. If it **already has** `hooks:`, Install is disabled and the exact
  lines to paste are shown — the file is not touched.
- **Do:** run `hermes` in iTerm2 and chat. **Expect:** a Hermes row going working → idle each turn
  (not "done" every turn); done after you exit.
- **Do:** send it a message from the notch. **Expect:** it always asks **Send anyway** (the notch
  can't yet recognise Hermes's empty prompt) — then it's typed into that tab.
- **Do:** Resume a past Hermes session (Recent). **Expect:** new tab running `hermes --resume <id>`.
- **Expect (by design):** no approval cards and no Reach Yuri for Hermes; no hand-off *to* Hermes
  (it has no interactive first-prompt flag).
- **Do:** Remove. **Expect:** only the marked block is gone; everything else in config.yaml unchanged.

### D3. Standalone notch skeleton (not shipped)
- **Do:** quit Yuri first (both use the same hook socket), then `pnpm --filter @yuri/notch dev:standalone`.
- **Expect:** a notch showing your watched agent sessions and their approval cards, without Yuri.
  Yuri-only settings rows still show but do nothing (known gap). Quit it before reopening Yuri.

## E. Still waiting for you (not built — need your decisions)
- **Terminal.app support** (you said iTerm2 only at the start — build it?).
- **Crews** (several agents on one task — what should it mean for Yuri?).
- **Hermes Reach Yuri** (its MCP add stores the token as a secret; needs your OK for how).
- **Claude limits** (only reachable by installing a status line — want an opt-in?).

---

## F. Companion in the notch (spec `docs/superpowers/specs/2026-10-21-yuri-notch-companion-design.md`)

### F1. Listening cue
- **Do:** turn voice on, then click into another app (Yuri's main window NOT focused).
- **Expect:** the folded notch shows a soft breathing cue. Focus Yuri's main window → the cue goes.
  Voice off → no cue.

### F2. Mini companion bubble
- **Do:** with another app focused, talk to Yuri (an addressed turn).
- **Expect:** the notch grows into a small bubble with her avatar reacting (listening → thinking →
  speaking) and one faded line of what she says; it folds back ~4 s after quiet. Keep typing in
  your app while it's open → your keystrokes stay in your app. Overheard / unaddressed talk → no bubble.
- **Do:** focus Yuri's main window mid-bubble → it folds. Turn voice off mid-bubble → it folds.
- **Do:** tap the bubble → the full notch opens.

### F3. Header companion stage
- **Expect:** the open notch header shows your chosen avatar (Mochi / Peach / orb) with name + status;
  her eyes follow your cursor; she reacts to listening / thinking / speaking; bounces when an agent
  session finishes; perks up when an approval arrives; dozes after ~3 min of nothing.
- **Do:** tap her → a poke reaction. Press and hold (~½ s) → voice turns on (or off).
  Hold-then-release does NOT also open/close anything. Holding Enter/Space doesn't toggle repeatedly.
- With the **orb** avatar, moods/pokes have no visible change (known: the orb has no moods).

### F4. Usage in settings
- **Expect:** the Gemini / Claude usage chips are gone from the header and appear in notch settings;
  the voice chip shows no "/20".

### F5. Keyboard still works
- **Do:** Alt+Space to open the notch, then Esc / arrows / Enter. **Expect:** they work (the panel has focus).
