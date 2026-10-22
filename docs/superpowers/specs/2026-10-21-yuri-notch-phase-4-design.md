# Notch Phase 4 ("Later") — design

Date: 2026-10-21 · Status: **written overnight without the user — every "(my call)" is for the
user to check.** The notch spec §7 lists Phase 4 as: the Changes/Files/History panel, hand-off
between agents, more agents and terminals, crews, and the standalone app. Hand-off shipped in the
agent-plugins build. This document scopes the rest into slices, says which are built tonight, and
which wait for the user because a wrong guess would change what gets built.

## Slice A — Files + History in the session view (build tonight)

- The right pane of layout B gains two tabs beside Transcript / Changes:
  - **Files**: the distinct files this session touched (from transcript diffs/tool calls), with
    counts and last change; clicking one shows its diffs (the Changes tab filtered). (my call)
  - **History**: past sessions of **any** agent in the same folder (the Recent list filtered by
    `cwd`), each resumable (confirmed first). (my call)
- No new reads beyond the transcript/recent readers; read-only.

## Slice B — Hermes as a fourth agent (build tonight, honest capabilities)

Verified from the installed Hermes (`~/.local/bin/hermes`, docs in
`~/.hermes/hermes-agent/website/docs/user-guide/features/hooks.md`):
- Shell hooks live in `~/.hermes/config.yaml` under `hooks:` (YAML), events include
  `on_session_start`, `on_session_end`, `pre_llm_call`, `post_llm_call`, `pre_tool_call`;
  payload JSON on stdin; first use asks for consent on a TTY (allowlist
  `~/.hermes/shell-hooks-allowlist.json`).
- `pre_tool_call` can only **block** (`{"action":"block","message":…}`) — it cannot approve.
- Sessions live in a SQLite store (`~/.hermes/state.db`); resume is `hermes --resume <id>`;
  MCP servers are added with `hermes mcp add`.

Capabilities (my calls): `watch: true` (start/end + llm pre/post → working/idle), `approve: false`
(block-only can't answer Hermes's own approval prompt — like the old Gemini case, cards would be
"answer in terminal" only, so none are shown), `send: 'iterm'`, `launch: true`
(`hermes`, `hermes --resume <id>`), `reachYuri: true` via `hermes mcp add` **if** its CLI accepts
an HTTP URL + header (verify; else false).
- **YAML safety (my call):** Yuri has no YAML library and adds none. Install writes a `hooks:`
  block only when `config.yaml` has **no** top-level `hooks:` key (appending a marked block,
  backup first); if a `hooks:` key exists, Install refuses and shows the exact lines for the user
  to paste. Remove deletes only the marked block. Hermes's consent prompt still appears on first
  use — the notch tells the user to expect it.

## Slice C — Terminal.app as a second terminal (design only — needs the user)

Typing into Terminal.app needs its own AppleScript (`do script … in tab`), its own session id
(`TERM_SESSION_ID`), and a different "is the user typing" check. The user said iTerm2 only at the
start; adding Terminal.app is a scope change → **ask in the morning** before building.

## Slice D — Crews (design only — needs the user)

"Crews" (several agents working one task together, as Notch Crew uses the word) is not defined
for Yuri yet: who splits the work, how results merge, what the notch shows. Building it from a
guess risks the wrong product → **brainstorm with the user**. Hand-off (built) is the first brick.

## Slice E — Standalone notch app (design + skeleton tonight, not shipped)

- `apps/notch` — an Electron app that reuses `@yuri/agent-watch` (watch + approve + act, no
  Yuri voice/memory), its own small daemon-less host (the engine runs in the main process),
  and the same notch renderer via the host-neutral `NotchHost` interface. (my call)
- Tonight: a design note + a buildable skeleton that starts the engine and shows the notch with
  watched sessions; packaging/signing/auto-update are left for the user to decide.

## Constraints (all slices)

Same as the plugins plan: no commits; fakes in tests; no new deps; read-only on agent stores;
every Install reversible with a backup and a plan shown first; nothing acts without a confirm.
