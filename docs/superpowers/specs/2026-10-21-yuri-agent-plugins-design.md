# Yuri agent plugins — design

Date: 2026-10-21 · Status: draft for approval · Builds on
[`2026-10-20-yuri-notch-design.md`](./2026-10-20-yuri-notch-design.md) (§14 named this
direction; Phase 2 of that spec is built). Where this document and the notch spec's §7 Phase 3
disagree, this document wins.

## 1. Intent

Yuri and the notch stop being only a window onto the user's coding agents and start working
*with* them. Each agent (Claude Code, OpenCode, the Antigravity CLI `agy`; Hermes and others
later) gets a Yuri **agent plugin**. Through it the user can talk to a running session, start or
resume one, hand work from one agent to another, and the agents can reach Yuri in return.

**Why:** the user runs several agents in iTerm2. Phase 2 lets the notch watch them and answer
their approvals; everything else still means switching to the right terminal tab. The user
wants to nudge an agent, start work and pass results between agents from the notch or by
voice, without hunting for tabs.

## 2. Goals (first version)

1. **One plugin shape** for every agent, with declared **capabilities**. The notch shows only
   what an agent's plugin supports:
   - `watch`: session state, model, activity (Phase 2 — all three agents today);
   - `approve`: answer its permission prompts and questions (Phase 2 — Claude Code, OpenCode,
     agy);
   - `act`: send a message into a session, start a session, resume one, read its transcript
     and changes;
   - `reach Yuri`: the agent can notify the user, ask them something by voice, save to Yuri's
     memory, and use the user's connected tools through her.
2. **Talk to sessions** (the part that must feel solid first): from the notch or by voice, send
   a message into one of the user's running sessions and see what it's doing.
3. **Start, resume, hand off**: start a new session for an agent in a project folder, resume a
   past one, or hand the result of one session to a **fresh session of another agent**.
4. **Agents reach Yuri**: notify, ask by voice, remember, use connected tools.
5. The three Phase 2 adapters become the `watch` + `approve` half of their plugins, unchanged
   in behaviour.

## 3. Then, and later (not in the first version)

- **Then:** recent sessions (search past sessions, read them, resume one) and usage (Claude
  limits, Yuri's Gemini quota in the notch).
- **Later:** Hermes and other agents via the same plugin shape (leave room; verify each new
  agent's extension points with its docs and a spike before promising capabilities); the
  Changes/Files/History panel; crews; the standalone notch app.

## 4. Non-goals and anti-goals

- **Non-goal:** typing into terminals other than iTerm2, or into tmux panes.
- **Non-goal:** Yuri keeping her own message queue. Agents queue messages that arrive while
  they're busy.
- **Anti-goal — acting without the user.** Nothing is sent into a session, started, resumed or
  handed off unless the user clearly asked for it *and* confirmed it (§6.1). A failure here
  makes the feature unusable even if everything else works.
- **Anti-goal — the wrong tab.** A message must never land in a different iTerm session than
  the one named, nor be mixed into text the user is typing in that tab.
- **Anti-goal — noise.** Agent voice questions never interrupt Yuri mid-conversation.

## 5. The plugin shape

- A plugin is the Phase 2 `AgentAdapter` (detect, install/remove/status, parse, encode,
  readSessionInfo) **plus** a capability set and the `act` / `reach Yuri` parts it supports.
- It lives in `@yuri/agent-watch` (`./node`), stays free of Yuri imports (notch spec §5.1), so
  a future standalone notch and third-party plugins can use it. Yuri-specific glue stays in the
  daemon.
- Capabilities are **honest**: a plugin never claims what its agent can't do. The notch hides
  controls for missing capabilities rather than greying them out with errors.
- **First-version capability table** (my expectation, each verified during the build):

  | | watch | approve | act: send | act: start / resume / hand-off | reach Yuri |
  |---|---|---|---|---|---|
  | Claude Code | ✓ | ✓ | iTerm typing | new iTerm tab | ✓ (MCP) |
  | OpenCode | ✓ | ✓ | its server API (no typing) where possible, else iTerm typing | new iTerm tab | ✓ (MCP) |
  | agy | ✓ | ✓ | iTerm typing | new iTerm tab | partial — agy refuses MCP in some modes; the plugin declares what works |

## 6. Behaviour the user decided

### 6.1 Confirm before acting — always
- Every **send, start, resume and hand-off** shows exactly what will happen and waits for a yes.
  This applies to the notch and to voice alike.
- **Notch:** a confirm strip ("Send this to Claude Code · project-yuri?" + the exact text;
  Send ↵ / Edit / Cancel).
- **Voice:** Yuri reads it back ("Send to Claude in project-yuri: *also add tests* — okay?")
  and the same strip shows in the notch, so a click also confirms.
- **Voice gating** (my call, carrying Phase 2's rule): a voice-originated action needs the
  owner's voice, freshly matched (≤ 20 s), exactly like `answer_approval`; otherwise Yuri asks
  for a tap.

### 6.2 Sending to a session
- The user picks the session in the notch, or names it by voice ("tell Claude in yuri to …").
- After the confirm, it is **sent at once**; the agent's own queue handles a busy session.
  (This supersedes the notch spec's "send only when idle, else queue" — the user's decision.)
- **My calls (anti-goal: wrong tab):**
  - Target the exact iTerm session by its unique id (`ITERM_SESSION_ID`, already reported by the
    hook bridge as `term`), never "the frontmost tab". If the id is unknown or the tab is gone,
    refuse with a clear reason.
  - **Mid-typing (the user's decision):** if Yuri sees, or cannot rule out, unsent text in that
    tab's prompt, she **refuses and says why** ("You seem to be typing in that tab — I didn't
    send it") and offers **Send anyway**, which is itself an explicit click (or an owner's
    spoken "send anyway"). Unsure counts as typing: false refusals are acceptable, mixed input
    is not.
  - iTerm typing needs macOS Automation permission for iTerm2; the notch shows a clear state
    and a fix when it isn't granted. It stays behind the existing **Type into iTerm2 sessions**
    setting (off by default).

### 6.3 Start, resume, hand-off
- All three open a **new iTerm2 tab** the user can watch, in the session's (or chosen) folder,
  running the agent's own command (e.g. `claude`, `claude --resume <id>`, `opencode`, `agy`).
  Nothing is typed into an existing tab for these.
- **Hand-off** starts a **fresh session of the receiving agent**, with the giving session's
  result as its task. "Result" (my call): the giving session's last assistant reply, shown in
  the confirm so the user sees exactly what's passed.

### 6.4 Agents reach Yuri
- Any of the user's agents can, through Yuri:
  - **notify** — a notch alert;
  - **ask by voice** — Yuri asks the user aloud and returns the spoken answer to the agent;
    the question **waits until Yuri isn't mid-conversation**;
  - **remember** — save to Yuri's memory;
  - **use connected tools** (Gmail, Calendar, …) — **every use asks the user on screen first**
    (reads included — my reading of "ask me before using connected tools").
- **How (my call):** Yuri's existing loopback MCP endpoint (the one her own jobs use), added to
  each agent's MCP config by its plugin's Install, with a per-agent identity so asks and
  approvals say which agent is asking. Install shows exactly what it writes and Remove undoes it,
  like the Phase 2 hooks.

## 7. The session view (approved mockup: layout B)

- The open notch widens to two panes:
  - **Left:** the user's sessions (state dot, name, agent), with **＋ New session…** at the
    bottom.
  - **Right:** the chosen session — header (name, agent, where, model, state), **Transcript** and
    **Changes** tabs, a message box, the confirm strip (§6.1), **Open in iTerm ↗** and
    **Hand off to… ▾**.
- **Transcript sources** (my call): Claude Code's `~/.claude/projects/**/<id>.jsonl`; OpenCode's
  database / server API; agy's `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`.
  Load the most recent part first (suggest the last ~200 entries) and page older on scroll.
- **Changes**: edits from the transcript shown as diffs.
- Mockup: `.superpowers/brainstorm/…/session-view.html` (option B).

## 8. Constraints

- No new Gemini `generateContent` calls: voice runs inside the existing Live session (CLAUDE.md
  §6).
- The daemon ⇄ UI contract is handled on both sides for every new message (CLAUDE.md §4).
- Every capability sits behind a setting; every Install is reversible and shows what it writes.
- Tests never run real agent CLIs or touch the user's real configs; AppleScript / iTerm are
  mocked. Typing and voice are checked by hand in the running app.
- No new third-party dependencies (pin exactly if unavoidable).
- Yuri's own jobs stay out of this (`AGENT_WATCH_SKIP`), as in Phase 2.

## 9. Calls made after the builder check (mine — check these)

1. **Voice yes.** A spoken "yes" confirms only when it comes from the owner's freshly matched
   voice (§6.1) and only for the confirm Yuri just read back. Each pending confirm has one id,
   is shown in the notch, and **expires after 60 s** (then nothing happens; the user starts
   over). An agent's voice question (§6.4) and a send confirm are never open at the same time:
   the newer one waits, so a "yes" can't be applied to the wrong thing.
2. **One consent gate for all sends.** The **Type into iTerm2 sessions** setting gates every
   `act: send`, including OpenCode's server route — off means no sends at all, whatever the
   route.
3. **OpenCode send route.** The server API is used only for sessions on Yuri's shared OpenCode
   server (attached sessions); a plain `opencode` the user ran in a tab gets iTerm typing like
   the others. "New session" for OpenCode opens plain `opencode` in a new tab (not attached).
4. **agy "reach Yuri".** None in the first version beyond what Phase 2 already gives (its rows
   and approval cards); agy's plugin declares `reach Yuri: no`. Revisit when agy's MCP support is
   verified for interactive sessions.
5. **Agent identity.** Each plugin's Install mints its own token for Yuri's endpoint, so asks
   and tool-use approvals name the agent that truly asked; one agent can't claim to be another.
   Remove revokes it.
6. **Agent voice questions.** The agent's tool call waits up to **5 minutes** for an answer.
   Questions are delivered one at a time, oldest first, when Yuri isn't mid-conversation. If no
   voice session is up, Yuri does **not** start one (no quota spent): the question shows as a
   notch card with a text reply box instead. No answer in time → the call returns "no answer".
7. **Resume.** In the first version, resume is offered for sessions the notch already lists
   (including ended ones still shown); searching older sessions is the "Then" step.
8. **New tabs.** Commands run in the user's own login shell in the new tab (so their PATH,
   aliases and functions apply). A hand-off's task (the giving session's last reply) is written
   to a temp file and passed to the receiving agent as its first prompt by its own CLI flag or
   argument where it has one — never typed — and the file is removed afterwards. If iTerm2
   isn't running it is launched; if the folder is gone the action is refused with a reason.

## 10. Left to the builder

- The exact plugin TypeScript interface and how capabilities are declared.
- How "mid-typing" is detected in an iTerm tab (AppleScript contents of the session's
  prompt line, or a short quiet period) — must fail safe (don't send) when unsure.
- OpenCode's send route (server `prompt` on the session vs typing) per verified behaviour.
- How much transcript to load and how diffs are rendered.
- The per-agent MCP identity mechanism for "reach Yuri".
