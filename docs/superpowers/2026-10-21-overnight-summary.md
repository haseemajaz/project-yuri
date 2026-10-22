# Overnight build — summary for the morning (2026-10-21)

Nothing is committed or pushed. Everything is in the working tree on `feat/notch-phase-1`
(on top of the commit `cbdb39e`). Start with **`docs/TESTING-notch-agents.md`** — the step-by-step
live checks — then skim the decisions below.

## What was built

| Phase | What | Design | Plan | Status |
|---|---|---|---|---|
| Notch Phase 2 (earlier) | Watching your Claude Code / OpenCode / agy sessions + approvals | `specs/2026-10-20-yuri-notch-design.md` | `plans/2026-10-20-yuri-notch-phase-2.md` | Built; live checks parked → TESTING **A** |
| Agent plugins (first version) | Talk to sessions (confirm-first send), start / resume / hand-off in new iTerm2 tabs, agents reach Yuri (notify / ask by voice / remember / connected tools), session view layout B, voice tools | `specs/2026-10-21-yuri-agent-plugins-design.md` (approved) | `plans/2026-10-21-yuri-agent-plugins.md` | Built, reviewed, final review fixed → TESTING **B** |
| Recent + usage | Recent tab (search, read, resume past sessions), usage strip (Gemini quota, Claude context tokens) | `specs/2026-10-21-yuri-recent-and-usage-design.md` (**my calls**) | `plans/2026-10-21-yuri-recent-and-usage.md` | Built, reviewed → TESTING **C** |
| Notch Phase 4 (slices A, B, E) | Files + History tabs; Hermes as a 4th agent; standalone notch skeleton (`apps/notch`) | `specs/2026-10-21-yuri-notch-phase-4-design.md` (**my calls**) | `plans/2026-10-21-yuri-notch-phase-4.md` | Built, reviewed → TESTING **D** |
| Phase 4 slices C, D | Terminal.app support; crews | same | — | **Not built — your decision** (TESTING **E**) |

Final state: `pnpm build && pnpm typecheck` clean; tests — daemon 1398, desktop-ui 347,
agent-watch 391, notch 12, memory-engine 109, others pass.

## Decisions I made that you should check (most important first)

1. **Every voice "yes" must come after Yuri's read-back** (a fix from the final review: the model
   could otherwise confirm its own proposal in one turn). Each voice confirm is now its own utterance.
2. **One consent gate**: *Type into iTerm2 sessions* (off by default) gates every send, start,
   resume and hand-off; **Open in iTerm ↗** (focus only) is not gated.
3. **Typing safety**: a send is refused when the tab isn't the agent's prompt (shell, permission
   menu, ended session) — Send anyway only overrides "you seem to be typing". Multi-line sends are
   refused ("Send one line at a time").
4. **Agents reach Yuri** on a fixed local port **4198** with a per-agent token; each connected-tool
   use asks every time (no Always); agent questions are read as quoted, untrusted text.
5. **Hand-off** text is prefixed "Handed off from <Agent> (<folder>):" and passed via a private
   temp file (never typed). No hand-off *to* Hermes (no interactive first-prompt flag).
6. **Hermes**: rows + send + start/resume; **no** approval cards (its hooks can only block) and
   **no** Reach Yuri (its MCP add stores the token as a secret). Yuri never rewrites Hermes's YAML;
   with an existing `hooks:` section Install shows the lines to paste instead.
7. **Claude limits**: not shown — Claude Code only gives them to a status line (your notch spec
   planned an optional chained status line; not built — your call). Context shows as tokens.
8. **Recent**: last 30 days, 200 rows, local search; resume of a past session goes through the
   same confirm + gates as live.
9. **Idle OpenCode/agy rows** hide after 30 min (you asked).
10. **Standalone notch** runs its own watcher; it must not run while Yuri runs (same hook socket);
    `pnpm --filter @yuri/notch dev:standalone`. Not packaged.

Every decision, with its reason and its cost if wrong, is in the plan ledgers:
`.superpowers/sdd/2026-10-21-yuri-agent-plugins/progress.md`,
`.superpowers/sdd/2026-10-21-yuri-recent-and-usage/progress.md`,
`.superpowers/sdd/2026-10-21-yuri-notch-phase-4/progress.md` (lines starting `Ruling:`).

## Known gaps (deferred minors — none blocking)

Listed per plan in the same ledgers (lines `minor (deferred)`) and in each `final-review.md`.
The ones you may notice first:
- The "you seem to be typing" check is tuned from screenshots; real screens may cause false refusals (Send anyway works). Hermes's prompt is never recognised yet → every Hermes send needs Send anyway.
- A failed click-confirm of a voice-proposed strip shows no refusal text.
- The standalone app duplicates ~120 lines of the notch shell and still shows Yuri-only settings rows; it has never been launched.
- Recent rows aren't keyboard-navigable.

## What needs you
1. Run `docs/TESTING-notch-agents.md` sections A–D (tell me the check number for anything off).
2. Decide section E (Terminal.app, crews, Hermes Reach Yuri, a Claude-limits status line).
3. Review the CLAUDE.md diff, then commit when happy (nothing is committed).
