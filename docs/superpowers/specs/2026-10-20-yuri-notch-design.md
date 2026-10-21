# Yuri in the notch — design

Date: 2026-10-20 · Status: draft for review
Mockups: [`2026-10-20-yuri-notch-mockups.html`](./2026-10-20-yuri-notch-mockups.html) (approved as-is)

## 1. Intent

Yuri moves out of the menu-bar tray and into the MacBook notch. The notch becomes the
one place to see and steer **every AI agent session on the Mac**: Yuri's own jobs *and*
the Claude Code / OpenCode / Gemini CLI sessions the user starts themselves in iTerm2. It
must not interrupt what's on screen. Folded, it is a small status strip that stays quiet.
It lights up only when a session needs a decision (an approval or a question) or has
finished. Opened, it lists sessions and lets the user answer approvals (by click or by
voice) and type messages into any session.

The prior art is **Notch Crew** (notchcrew.com, v1.11.2), whose architecture was studied
on 2026-10-20 (findings in §10). We adopt its integration model and interaction model, in
Yuri's design language, and add Yuri's own layer on top: voice, her jobs, and spoken
approvals. We learn from its architecture only; no code or scripts are copied.

**Why:** the user runs several coding agents in iTerm2 and today has to watch terminals to
catch approval prompts. Yuri already runs background agents with an approval channel, but
only surfaces them in a full window or the tray. The goal is one quiet surface for both.

**Long-term:** the notch is built *inside* Yuri now, but structured so it can later be
released as its own downloadable app ("manage Claude Code and other agent sessions from
the notch, with Yuri's UI") without a rewrite.

## 2. Goals

1. A notch window that replaces the tray mini window when enabled, with the folded, alert,
   open, session and settings states shown in the mockups.
2. One session list combining Yuri's jobs and the user's own iTerm2 sessions of Claude
   Code, OpenCode and Gemini CLI, showing each session's state, current activity, model
   and context.
3. Answer approvals and questions from those sessions in the notch (by click, keyboard or
   voice), with the same choices the terminal offers. Whoever answers first wins wherever
   the agent allows it; where a hook holds the prompt, the notch hands it back to the
   terminal after a short wait (§5.1).
   **Verified limit (2026-10-20):** Gemini CLI 0.64's hooks can deny or force a prompt but
   can never approve, so Gemini approvals are shown and alerted in the notch with "Answer in
   iTerm ↗" only. Answering them from the notch needs Phase 3's iTerm typing.
4. Type messages into the user's own iTerm2 sessions from the notch, queuing them while
   the agent is busy.
5. Every capability sits behind a setting. Each agent has hook Install/Remove that shows
   exactly what it writes and is fully reversible.
6. Boundaries ready for extraction into a future standalone app (§5).

## 3. Non-goals (v1)

- A separate DMG, signing, auto-update, licensing or onboarding for a standalone app.
- A no-Yuri mode that actually runs. (The boundaries are prepared; the second host is not
  built.)
- Codex, Cursor, Antigravity, Hermes, Pi, Ollama. (The adapter interface must allow them.)
- Typing into terminals other than iTerm2 (Terminal.app, tmux, cmux…). Watching and
  approvals work in any terminal because they go through hooks; only *typing in* is
  iTerm2-only.
- Crews / multi-agent teams, worktrees, review gates.
- An embedded terminal (PTY) or windowless sessions for the user's own agents. (Yuri's own
  jobs are already windowless.)
- Editing agent settings (MCP servers, skills) from the notch.

## 4. Anti-goals (failure even if it "works")

- **Breaking the user's agents.** If Yuri is not running, has crashed, or the notch is
  disabled, every hooked agent must behave exactly as if no hook existed: it asks in the
  terminal, with no delay beyond a check that the socket exists. A hook must never leave
  an agent waiting on a dead Yuri.
- **Clobbering the user's config.** Install must never overwrite or reorder the user's
  existing hooks, status line or plugins. Remove must restore exactly what was there.
- **Unattended writes by voice.** Nothing heard (including something read aloud from an
  email or a web page) may grant a standing permission. This mirrors the routines rule.
- **Noise.** The folded notch must not animate or grow unless something needs the user.
  It must not take focus from the active app when it opens or shows a banner.
- **Quota regressions.** No new `generateContent` calls (CLAUDE.md §6).
- **Typing into the wrong place.** A message must land only in the matching session's tab,
  and only when that agent is idle at its prompt.
- **Heavy idle cost.** While folded, the notch must run no animation loop or rAF while
  nothing changes.

## 5. Architecture (decided)

```
 ┌───────────── user's iTerm2 ─────────────┐
 │ claude   opencode   gemini   (sessions) │
 └──┬──────────┬──────────┬────────────────┘
    │ hooks/plugin: POST /hook over a Unix socket (neutral path)
    ▼
 ┌──────────────── Yuri daemon ────────────────┐
 │ packages/agent-watch  (engine, no Yuri deps) │
 │   socket server · adapters (claude/opencode/ │
 │   gemini) · session registry · hook install  │
 │   · iTerm typer · message queue              │
 │ daemon glue: approvals channel, Yuri's jobs, │
 │   voice tool, WS messages                    │
 └──────────────┬───────────────────────────────┘
                │ ws://localhost:9600 (existing link)
 ┌──────────────▼───────────── desktop-ui (Electron) ─┐
 │ notch window (new BrowserWindow, main process)     │
 │ renderer notch module → talks only to a NotchHost  │
 │ interface; Yuri supplies the implementation        │
 └────────────────────────────────────────────────────┘
```

The daemon, not the notch window, owns the socket. That way approvals reach Yuri even
while the notch UI is closed or restarting.

### 5.1 `packages/agent-watch` (new workspace package)

This is the engine. It **must not import anything from Yuri** (`@yuri/*`, the daemon,
desktop-ui), so it can be lifted into a standalone app. It is pure Node and TypeScript,
built to `dist` like the other packages (CLAUDE.md §1.3). Responsibilities:

- **Hook socket server.** HTTP over a Unix domain socket, with one endpoint: `POST /hook`,
  headers `X-Agent: <claude|opencode|gemini>` and `X-Wait: <seconds>`, and the agent's
  hook JSON as the body.
  - Fire-and-forget events are answered immediately.
  - Approval and question events are held open for up to `X-Wait` seconds, then answered
    with the agent's native decision JSON once the user decides.
  - On timeout, or when the request is answered in the terminal, the reply is an empty
    body, so the agent falls back to its own prompt.
- **The socket path is neutral and stable**, for example
  `~/Library/Application Support/AgentNotch/hook.sock`. The exact product name is the
  builder's call, but it must not contain "yuri" and must not change between versions.
  The directory is 0700 and the socket 0600.
- **Adapters**, one per agent, behind a common interface:

  | Method | Purpose |
  |---|---|
  | `detect()` | Is the agent installed, and which version? |
  | `planInstall()` | A human-readable diff of what Install will write |
  | `install()` / `remove()` / `status()` | Manage and report the hooks |
  | `parseHookEvent()` | Turn a hook payload into a normalized `SessionEvent` |
  | `encodeDecision()` | Turn the user's choice into the agent's native reply |
  | `readSessions()` | State the hooks don't carry (model, context %, last activity), read from the agent's local session files |

  - **Claude Code:** hooks in `~/.claude/settings.json`.
    - At least `PermissionRequest` (approvals, answered with a decision), `Notification`
      (waiting/idle), `Stop` (turn done) and `SessionEnd`. Add `SessionStart` /
      `UserPromptSubmit` if they're needed to detect "working".
    - An optional status-line command for usage limits (`rate_limits.*`). If the user
      already has a status line, it **chains** to it.
    - State, model and context come from the `~/.claude/projects/**/*.jsonl` transcripts.
  - **OpenCode:** a single plugin file in `~/.config/opencode/plugins/`.
    - It forwards `permission.asked`, `question.asked` and `session.status`. It also
      forwards the "replied" events, so the notch clears cards that were answered in the
      terminal.
    - It answers through OpenCode's own client.
    - State comes from OpenCode's local database / session store.
  - **Gemini CLI:** hooks in `~/.gemini/settings.json`: `BeforeTool` for approvals,
    `BeforeAgent` / `AfterAgent` for working and done.
  - **The hook command for Claude and Gemini** is a tiny POSIX `sh` bridge that uses
    `/usr/bin/curl --unix-socket`. It **exits 0 silently if the socket doesn't exist** or
    the request fails. There is no Node dependency in the user's hook path.
  - Exact hook event names, payloads and reply schemas must be checked against the current
    docs for the installed CLI versions before implementation. They change often.
- **Install/Remove contract.**
  - Install shows the plan (the file and the exact entries) and backs up the file first
    (`<file>.agent-watch.bak` or a backups directory).
  - It merges entries tagged with a stable marker so they can be found later. It never
    reorders or drops the user's entries, and running it twice changes nothing.
  - Remove deletes only the tagged entries and restores a chained status line.
  - Re-installing after an update rewrites the tagged entries in place.
- **Session registry.** Sessions are normalized and keyed by agent + session id. Each has:
  - agent and folder (cwd)
  - terminal: `iterm` + tty, or unknown
  - state: `working | waiting | asks | idle | done | error | not_responding`
  - activity line, model, effort, context %
  - pending requests
  - started and updated times

  The registry emits change events.
- **iTerm typer.**
  - It finds the iTerm2 session whose `tty` matches the session's tty (the hook bridge
    reports its tty), then runs `write text` through AppleScript (`osascript`).
  - It sends only when the session is idle at its prompt; otherwise the message is queued.
  - The queue is per session and cancellable. It survives the notch closing, but not a
    daemon restart.
  - It needs macOS Automation permission for iTerm2, and shows a clear state when that
    permission isn't granted.
- **Pending-request lifecycle.**
  - Each approval or question gets an id with its own prefix (e.g. `aw-`), distinct from
    opencode's ids and Yuri's `yuri-`.
  - A request is resolved by the notch, by voice, in the terminal (the agent reports it
    replied, or the hook connection closes), or by timeout.
  - The first answer wins, and the request is then cleared everywhere.
- **Held prompts and the wait (my call, verify against the CLIs).** For Claude Code and
  Gemini the approval hook is expected to be synchronous: while the notch holds it, the
  terminal shows no prompt. OpenCode's plugin is event-based, so there both sides really
  can answer.
  - For hook-held requests the default `X-Wait` is **30 s** (a setting, 10–300 s). On
    timeout the hook returns empty and the agent shows its own prompt in iTerm. The card
    then switches to "Answer in iTerm ↗".
  - "Go to iTerm ↗" / "Answer in terminal" on a held card **releases** the request at once
    (empty reply) and focuses the tab.
  - If the CLI docs show a hook that doesn't block the terminal's own prompt, prefer it,
    and use true first-answer-wins.
- **Yuri's own runs are excluded (my call).** Every agent Yuri spawns (`job-manager.ts`
  headless `claude` / `gemini` runs, routine runs, Yuri's opencode server) gets an env
  marker (e.g. `AGENT_WATCH_SKIP=1`). The bridge and the OpenCode plugin ignore marked
  processes. This keeps:
  - one row per job, with no duplicate approvals;
  - today's safety rules unchanged: Gemini's `auto_edit` block and the routines
    allow-mode / grant rules are not bypassed through the notch.

  Yuri's runs reach the notch only through the daemon (§5.2).

### 5.2 Daemon glue (`apps/daemon/src/notch/` or similar)

- **Lifecycle.** The engine starts when **any** watch flag is on, and stops (closing the
  socket) when all are off. A failed start never throws: it is reported through the
  activity log (CLAUDE.md §7), and Yuri runs without the engine.
- **Approvals share the existing channel.**
  - Requests from watched sessions go out as `permission_request` / `permission_resolved`,
    like Yuri's and opencode's, with `who` set to the agent's name.
  - `handlePermissionReply` routes by prefix: `aw-` → agent-watch, `yuri-` → Yuri's
    brokers, anything else → opencode. Keep prefix routing (CLAUDE.md §4).
- **Yuri's jobs appear as sessions.** The existing `tasks_state` / job manager / routine
  runs are mapped into the same session shape, so the notch shows one list. Yuri's own
  opencode approvals already flow through `permission_*`, so nothing new is needed there.
- **Voice approvals.** A voice tool (e.g. `answer_approval`) lets Yuri approve or deny the
  current pending request. The rules are decided:
  - It acts only on the single current (most recent) request, and **only on `aw-`
    requests** (the user's own agent sessions, my call). Yuri's own `yuri-` approvals
    (e.g. `routine_allow_changes`, connector writes) and opencode's stay click-only, as
    they are today.
  - It works only when the speaker is the **owner** (user's decision):
    - **Who the owner is.** The user marks themselves with "This is me" in the notch
      settings / first-run setup. They pick from the people Yuri already knows, or enrol
      by speaking a sentence. This is stored as an owner flag on the person (a new column
      via `addColumnIfMissing`) and can be changed later.
    - **When Yuri isn't sure, she refuses.** "Not sure" means any of: no owner set, the
      voiceprint model isn't loaded, the match is below the confidence threshold, a
      different person matched, or the turn can't be tied to a voiceprint (e.g.
      continuous mode). Yuri then says she isn't sure it's you and asks for a tap; the
      card stays open. Unsure voices never get partial rights.
  - **Never** "always" or "allow for this session" by voice. Those are click-only.
  - It runs inside the existing Live session, so it adds no Gemini calls.
- **Questions are separate from approvals (my call).** Approvals (allow/deny-shaped)
  ride `permission_*` unchanged: `once | always | reject` already fits them. An agent's
  questions (multiple choice, possibly free text) get their own pair, e.g.
  `agent_question` / `agent_question_reply`, with options, multi-select and a text field.
  The existing approval UI and opencode's flow are untouched.
- **New WebSocket messages.** Each must be handled on both sides (CLAUDE.md §4). Names
  are the builder's call; the both-sides rule is not. Something like:

  | Direction | Message |
  |---|---|
  | Daemon → UI | `agent_sessions_state` (debounced broadcast, also in the join snapshot) |
  | Daemon → UI | `agent_watch_status` (per-agent install, detection and permission state) |
  | UI → daemon | `agent_watch_install`, `agent_watch_remove` |
  | UI → daemon | `agent_send_message`, `agent_cancel_queued`, `agent_focus_terminal` |
  | UI → daemon | `notch_config_update` |

### 5.3 Notch window (desktop-ui main process)

- **The window.** A new `BrowserWindow`: frameless, transparent, non-activating and
  always on top (`setAlwaysOnTop(true, 'screen-saver')`, `setVisibleOnAllWorkspaces(true,
  {visibleOnFullScreen: true})`). It is positioned over the notch of the display it lives
  on.
- **Click-through while folded.** Use `setIgnoreMouseEvents(true, {forward: true})`. Turn
  it off when the pointer enters the notch area or the shortcut is pressed, and back on
  when the notch folds.
- **Focus.** Opening the notch or showing a banner must not take focus from the active
  app. The notch takes keyboard focus only when the user clicks into the composer or uses
  the shortcut.
- **Notch geometry.** Electron doesn't expose the notch rectangle. The builder chooses
  between:
  - a tiny bundled Swift helper that reads `NSScreen.safeAreaInsets` /
    `auxiliaryTopLeftArea` / `auxiliaryTopRightArea`, or
  - a heuristic based on the menu-bar height, with a table of notch widths per Mac model.

  Displays without a notch get the floating pill (mockup 6). The notch lives on the
  built-in display by default and follows display changes.
- **Tray.** When "Live in the notch" is on, the tray icon and the tray mini window
  (`miniWindow` in `apps/desktop-ui/src/main/index.ts`) are not created, or are destroyed
  if they exist. Turning the setting off restores them.
- **Multi-window rules (CLAUDE.md §8).** The notch window holds its own socket and is a
  data client by default. It follows `claim_session` / `session_role`, so it never plays
  audio or executes browser tools unless it is primary. It uses `lib/bus.ts` and
  `lib/mute.ts`.
- **Shortcut.** A global shortcut (default ⌥Space, configurable) opens and folds it.

### 5.4 Notch renderer module

- It lives in its own directory (e.g. `apps/desktop-ui/src/renderer/notch/`) with its own
  entry point.
- It imports Yuri's **design tokens and styling**, because sharing Yuri's look is a
  requirement.
- It talks to data **only through a `NotchHost` interface**: the sessions stream, pending
  requests, answer, send message, cancel queued, focus terminal, settings get/set, and an
  optional `yuri` facet (voice state, avatar, start/stop voice).
- Yuri's implementation of `NotchHost` wraps `useDaemonSocket` and the existing stores. A
  future standalone app would supply a different implementation.
- The avatar reuses the orb and Mochi through `components/shell/Avatar.tsx` and
  `stores/appearance.ts`, at notch scale.

### 5.5 Settings (decided)

- Notch settings live in **their own file** (e.g. `~/.yuri/notch.json`), not in
  `config.json`, so they move with a future standalone app. The schema lives in
  `packages/agent-watch` or a small shared types module. Yuri's main Settings shows the
  master switch.
- Flags and defaults:

| Setting | Default |
|---|---|
| Live in the notch (master switch; replaces the tray) | **off** |
| Show Yuri's jobs and routines | on |
| Answer approvals by voice | on (does nothing until an owner is set) |
| This is me (voice owner) | unset; picked or enrolled in setup |
| Hold time before handing a prompt back to the terminal | 30 s (10–300 s) |
| Watch Claude Code | off (needs Install) |
| Watch OpenCode | off (needs Install) |
| Watch Gemini CLI | off (needs Install) |
| Type into iTerm2 sessions | off (asks for Automation permission when turned on) |
| Alerts | Banner (options: Off · Banner · Card until handled) |
| Shortcut | ⌥Space |
| Pill on screens without a notch | on |
| Show over full-screen apps | on |

- Turning a "Watch X" setting on runs Install, after showing the plan. Turning it off
  offers Remove.
- The first time the master switch is turned on, a setup flow runs: detect agents and
  install hooks, grant iTerm permission, pick an alert style and a shortcut. It can be
  replayed from settings.

## 6. UI behaviour (from the approved mockups)

1. **Folded.**
   - Left ear: the orb or Mochi, plus a waveform while Yuri is listening or speaking.
   - Right ear: coloured dots with a count per state.
   - The hardware camera area stays empty.
2. **Needs you.**
   - The notch glows and shows an "N asks" pill.
   - A banner appears below it for 20 s, paused while the pointer is on it. × or a swipe
     dismisses it; dismissing doesn't answer the request.
   - The alert style follows the setting.
3. **Open.**
   - Header: Yuri (avatar, voice state, hint) and counts by state.
   - Left rail: Sessions, Recent, Usage, Settings.
   - The list is grouped: Yuri's jobs first, then the user's sessions grouped as
     `iTerm › <folder>`. Sessions waiting on the user move to the top of their group.
   - Each row has two lines: state dot, name, where it runs (iTerm tab, agent) and the
     activity line, with model/effort and a context bar on the right.
   - A pending approval appears as a card right under its session, with the terminal's
     choices, keyboard support (↩ = primary choice), "Go to iTerm ↗", and a voice hint.
   - The composer sends to the selected session and says when a message will wait
     because the agent is busy.
4. **Session view.**
   - Header: back, agent, name, tab, mode and model, context %, and ↗ to focus the iTerm
     tab. For the user's own sessions, mode and model are **display-only in v1** (my call).
     Switching them would mean typing key sequences into the user's terminal. The ▾
     switchers apply to Yuri's own jobs only.
   - The conversation comes from the agent's transcript, with edits shown as diffs.
   - Queued messages are shown dashed, with × to cancel.
   - The Changes/Files/History side panel is phase 4, but the layout leaves room for it.
5. **Settings:** as in §5.5.
6. **No notch:** a floating pill at the top centre with the same content.

Across all states:
- **Keyboard:** the shortcut, ↑↓, ↩, Esc, and ⌘F (Recent search).
- **Reduce Motion** is respected.
- **Not responding:** if a message sent to a session isn't picked up within about 30 s,
  the row turns red with a hint (check the iTerm tab or a macOS dialog).

## 7. Phases

1. **Notch shell + Yuri.**
   - The agent-watch package skeleton (no adapters yet).
   - The notch window: geometry, click-through, and the folded / open / banner states.
   - Tray replacement behind the master switch.
   - Yuri's jobs and her existing approvals in the list.
   - The settings file and settings section.
2. **Watching + approvals.**
   - The socket server and the `sh` bridge.
   - The Claude Code, OpenCode and Gemini adapters with Install/Remove.
   - The session registry.
   - `aw-` approvals in the shared channel.
   - The voice-approval tool with its rules.
3. **Talk.**
   - The iTerm typer and the per-session queue.
   - The session view (transcript and diffs).
   - Recent: search past sessions and read them. "Resume" (my call) opens a **new**
     iTerm2 tab in the session's folder running the agent's own resume command (e.g.
     `claude --resume <id>`). It never types into an existing tab.
   - Usage: Claude limits via the status line, and Yuri's Gemini quota.
4. **Later.** The Changes/Files/History panel, hand-off between agents, more agents and
   terminals, crews, and the standalone app.

Each phase ships behind its settings, with tests (§9) and a manual run in the app.

## 8. Constraints

- **CLAUDE.md applies throughout:**
  - typecheck → test → build every affected package, and rebuild packages before the
    daemon sees them
  - no commits unless asked
  - the WebSocket contract is handled on both sides, and approvals keep prefix routing
  - the multi-window rules
  - errors go to the activity log
  - no new Gemini `generateContent` calls
  - dependency versions are pinned
- **Platforms:** macOS 14+, Apple silicon and Intel, MacBooks with and without a notch,
  and external displays.
- **Packaged-app gotchas (CLAUDE.md §5):** anything native (such as a Swift helper) must
  be staged into the packaged app and tested from outside the repo.
- **Privacy:** everything stays local. Never log hook payloads containing secrets, tokens
  or full commands at info level, and never send session content anywhere.
- **Performance:**
  - Folded and idle should cost close to zero renderer CPU (no rAF or animation while
    nothing changes).
  - Session files are read incrementally (tailing, not re-parsing) and debounced.

## 9. Testing expectations

- **`packages/agent-watch`** gets unit tests for:
  - each adapter's install/remove merge, using fixtures of real-world settings files
    (including existing user hooks and status lines). Install then Remove must give back a
    byte-identical, or at least semantically identical, file.
  - event parsing and decision encoding
  - registry state changes and the message queue
  - matching a tty to an iTerm session (with AppleScript mocked)
  - the socket server: holding requests, timeouts, first-answer-wins
  - the bridge exiting 0 at once when the socket is missing
- **Daemon:** prefix routing for `aw-`, and the voice-approval rules (no "always" by
  voice; the speaker check).
- **Renderer:** pure helpers (state derivation, grouping, sorting) are unit-tested. Window
  behaviour and iTerm typing are checked by hand in the running app, with real Claude
  Code, OpenCode and Gemini sessions.

## 10. Reference: what Notch Crew does (architecture notes, v1.11.2)

- **App:** a native Swift `LSUIElement` app built on an `NSPanel` via DynamicNotchKit. It
  gets the notch size from `safeAreaInsets` and uses tracking areas plus
  `ignoresMouseEvents` for hover and click-through. It uses SwiftTerm for its own PTY
  sessions, Sparkle for updates, and an Apple Events entitlement to control terminals.
- **Hooks:** one Unix-socket HTTP server inside the app. Agents reach it through a `sh` +
  `curl --unix-socket` bridge (`POST /hook`, `X-Agent`, `X-Wait`) that prints nothing if
  the app is absent.
  - Claude: `PermissionRequest`, `Notification`, `Stop`, `SessionEnd` hooks, plus a
    chained status-line script that reads `rate_limits`.
  - Gemini: `BeforeTool`, `BeforeAgent`, `AfterAgent`.
  - OpenCode: a JS plugin that forwards `permission.asked`, `question.asked` and
    `session.status`, and long-polls the app for commands (e.g. stop a subagent).
- **State and terminals:** it reads the agents' local session files for state, model and
  context. It drives iTerm2 through AppleScript (`write text`), Terminal through
  `do script`, and tmux through `send-keys`.
- **UX from its changelog worth keeping in mind:**
  - banners stay 20 s and pause while hovered
  - waiting sessions float to the top
  - "Not responding" after 30 s
  - queued messages with × to cancel
  - "N shell tasks" while background commands run
  - first answer wins between the notch and the terminal
  - Install shows exactly what it adds and keeps existing status lines

## 11. Left to the builder

- The product and socket directory name (neutral and stable), and the file layout inside
  the new modules.
- The notch geometry approach (Swift helper or heuristic).
- Exact WebSocket message names and payload shapes (the both-sides rule still applies).
- Transcript parsing per agent, and how much history the session view loads (suggest the
  newest ~40 messages plus "show earlier").
- Visual polish beyond the mockups, using existing tokens only.
- How Yuri's jobs map onto the session states.

## 12. Addendum (2026-10-20): agy replaces Gemini CLI; one shared OpenCode server

Decided by the user after Phase 1:

- **Antigravity CLI (`agy`) replaces Gemini CLI everywhere Yuri uses a CLI agent.** Google
  moved free and Google One users from Gemini CLI to agy. Yuri's Gemini **API** use (Live
  voice, text models, embeddings) is unaffected.
  - **Yuri runs tasks on agy.** It becomes a background job agent in `KNOWN_AGENTS`, in place
    of `gemini`. It is detected from the host install (`agy` on PATH), and runs headless as
    `agy -p … --output-format stream-json` in plain mode. That mode allows edits inside the
    workspace and soft-denies shell, MCP and URLs, so it never stalls. Runs resume with
    `--conversation <id>`.
  - **The notch watches the user's own agy sessions** (Phase 2), **state only.** agy 1.4.3
    hooks expose `SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`,
    `PostInvocation` and `Stop`. They have no permission-request event, no question event and
    no session-end event, and `PreToolUse` fires for every tool. So the notch shows
    working/idle for agy sessions and no approval cards. Answering agy prompts would need
    Phase 3's iTerm typing.
- **One shared OpenCode server.** Yuri no longer spawns a private `opencode serve` per daemon
  run, which leaked: six orphaned servers were found on 2026-10-20.
  - **The server.** She keeps one long-lived server on a fixed local port: a detached
    `opencode serve --hostname=127.0.0.1 --port=<p>`, password-protected, started from `~`.
    Its pid, port, version and instance id are recorded in `~/.yuri/opencode-server.json`, and
    the password is in `~/.yuri/opencode-server.password` (0600).
  - **Reuse.** Later daemon runs reuse it after an authenticated `GET /global/health` that
    matches the installed version. It outlives the daemon on purpose.
  - **The user joins it** with
    `opencode attach http://127.0.0.1:<p> --dir "$PWD" -p "$(cat ~/.yuri/opencode-server.password)"`.
    Yuri shows that command in the app, so her sessions and theirs live in one OpenCode.
  - **Yuri's tools.** Her MCP endpoint is registered per directory at runtime
    (`POST /mcp {name:'yuri', …}`, replaced on every daemon run), never written into the
    user's config or persisted.
  - **Only her own sessions.** Yuri treats permission events only for sessions she created.
    The user's attached sessions are theirs: their prompts appear in their terminal and, from
    Phase 2, in the notch as `aw-` requests through the daemon's event stream (the plugin is
    not needed on the shared server).
  - **Cleanup.** Servers Yuri starts carry `YURI_OPENCODE_OWNER=yuri` and
    `YURI_OPENCODE_INSTANCE=<id>` in their env. A one-off sweep stops the old leaked servers,
    matching all of: the SDK's exact argv shape, ppid 1, the `OPENCODE_CONFIG_CONTENT` env, and
    a cwd under the repo, the app or a temp dir. It never stops a server the user started.
  - **Correction to CLAUDE.md:** OpenCode 1.18.34 does not refuse to serve without a password
    (it only warns). A password is kept because the server is shared.

## 13. Addendum (2026-10-20): agy shell commands go through Yuri's approval

Decided by the user during the supervised run, after an agy job was blocked (`find` is a
shell command) and gave up. A throwaway test on agy 1.4.3 verified:
- a `PreToolUse` hook (matcher `run_command`) fires in headless `agy -p`;
- `{"decision":"auto_approve"}` makes a blocked command run, while `{"decision":"allow"}`
  only defers to the default policy, which still blocks it;
- `{"decision":"deny","reason":…}` blocks the command and agy is told the reason;
- the hook receives `conversationId` and `toolCall{name,args.CommandLine}`, inherits env
  vars set at launch, and agy waits for it (20 s tested).

Design:
- **Folder.** Agent jobs with no explicit folder are resolved to the project the task names
  (a known project dir, or a path in the task). The fallback stays `~/.yuri/workspace`.
- **The hook entry.** One named entry, `"yuri-approvals"`, in agy's global
  `~/.gemini/config/hooks.json`.
  - Install and Remove happen in Settings → Agents, with a backup and an install record; it
    removes exactly what it added.
  - Its command is a small `sh` bridge that exits at once unless `YURI_AGY_JOB` is set, so
    the user's own agy sessions are unaffected.
- **The ask.** Yuri's agy runs get `YURI_AGY_JOB`, plus the daemon's loopback endpoint URL
  and bearer, in their env. The bridge POSTs the hook payload to the endpoint's
  `/agy/approve` route, and the daemon raises a normal Yuri approval ("Antigravity wants to
  run `<command>`"), which is click-only (never voice).
- **The answer:**
  - `once` → `auto_approve`;
  - `always` → `auto_approve`, and the same exact command is auto-approved for the rest of
    that job;
  - `reject`, timeout, or the daemon unreachable → `deny` with a reason.
- **Not installed:** agy jobs behave as before (shell soft-denied). When a job ends after a
  denied shell command, it fails with a clear message that names the setting, or suggests
  Claude Code or opencode.

## 14. Direction after Phase 2 (2026-10-20): agent plugins

Requested by the user. This is a direction to design after Phase 2 lands, not a Phase 2
requirement. It needs its own design pass (brainstorm, then a spec addendum and a plan)
before any code.

**Idea.** Each coding agent (Claude Code, OpenCode, agy, and later others such as Hermes)
gets a Yuri **agent plugin**. Yuri and the notch connect to the agent through it, and can use
the agent's actions and tools, not only watch it.

**Why it fits.** Phase 2's `AgentAdapter` already has this shape: detect,
install/remove/status, `parse` (agent → Yuri) and `encode` (Yuri → agent). A plugin grows
that one-way, watch-and-approve adapter into a contract that works both ways.

**Capabilities.** Each plugin declares which of these it supports, and the notch shows only
those:
- **watch**: session state, model, activity (Phase 2: all three agents);
- **approve**: answer permission prompts and questions (Phase 2: Claude Code and OpenCode;
  agy only for Yuri's own jobs, §13);
- **act**: send a message, start, stop or resume a session, read the transcript. This goes
  through the agent's own API where one exists (OpenCode's server), else Phase 3's iTerm
  typer. Phase 3's typing becomes this contract's first `act` capability instead of a
  one-off;
- **tools, both ways**:
  - the agent can call Yuri (notify, ask the user, save to memory, use connected tools)
    through Yuri's loopback MCP endpoint where the agent supports MCP;
  - Yuri and the notch can call the agent's own actions and tools.

**Constraints to carry in.**
- **Agents differ, so capabilities are optional and honest.** Claude Code has hooks, MCP
  and plugins; OpenCode has JS plugins and a server API; agy has hooks only and refuses MCP
  when headless. A plugin never fakes a capability its agent lacks.
- **`act` is more powerful than `approve`.** Anything that sends input or runs a tool inside
  an agent follows the same owner-only voice rules (§5.2) and on-screen approval as
  approvals, and never `always` by voice.
- **It is the standalone app's extension point.** The contract and its packaging stay
  neutral (no Yuri imports in the package, as §5.1), so a future standalone notch and
  third-party plugins can use it.
- **New agents are verified first.** Hermes's extension points are not yet known; check
  them against its own docs and a spike before promising capabilities.
