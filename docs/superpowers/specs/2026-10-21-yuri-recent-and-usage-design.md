# Recent sessions + usage in the notch — design

Date: 2026-10-21 · Status: **written overnight without the user — every decision below marked
"(my call)" is for the user to check.** The user approved the direction ("talking first, then
recent sessions and usage") and asked for the remaining phases to be built while away.
Builds on `2026-10-21-yuri-agent-plugins-design.md` (§3 "Then") and the notch spec §7 Phase 3.

## 1. Intent

After talking to sessions works, the user wants to (a) find and reopen past sessions of any of
their agents without hunting through terminals, and (b) see at a glance how much of their
Claude limits and Yuri's Gemini quota is left.

## 2. Goals

1. **Recent sessions** — a **Recent** tab in the notch's left pane (beside the live list):
   - lists the user's past Claude Code, OpenCode and agy sessions, newest first (my call: last
     30 days, at most 200 rows), each with agent, title/first prompt, folder, last activity;
   - a search box filtering by title / first prompt / folder (my call: local substring match,
     case-insensitive — no model calls);
   - selecting a row shows its transcript read-only in the right pane (the Transcript tab of
     layout B) and offers **Resume** (opens a new iTerm2 tab with the agent's resume command,
     confirmed first, exactly like the live "resume" action).
2. **Usage** — a compact usage strip at the top of the notch's open panel:
   - **Gemini quota (Yuri)**: from the existing usage meter (`usage_snapshot`) — today's calls
     per model bucket vs the free-tier 20/day, with the cooling-down state when a 429 latched;
   - **Claude limits**: only if Claude Code exposes them to tools (see §4 spike); otherwise the
     strip shows each live Claude session's **context size in tokens** ("84k context", from its transcript usage; the window size is not in a transcript, so no %), and
     says "Claude limits aren't available" (my call: honest absence, no scraping).

## 3. Non-goals / anti-goals

- No new Gemini `generateContent` calls (search is local).
- Never writes to the agents' history files; reading is read-only, tail-bounded.
- Resume never types into an existing tab (same rule as the plugins design).
- This build does not install or change the user's Claude `statusLine`. The notch spec planned an OPTIONAL status-line command that chains to the user's own (it forbids only clobbering it); that opt-in is not built here and TESTING E asks the user.

## 4. Facts to verify first (spike)

- Whether Claude Code 2.1.x passes rate-limit data to hooks or the status line input (e.g. a
  `rate_limits` object). If it does **only** via the status line, the notch cannot read it
  without installing a status line → show "not available" (anti-goal above).
- OpenCode session list columns (`session`: id, title, directory, time_updated, parent_id) and
  agy's `conversation_summaries` (title, last_modified_time, workspace_uris).

## 5. How (my calls)

- `@yuri/agent-watch/node`: `listRecentSessions(opts:{home, days, limit, openDb}) →
  RecentSession[]` `{agent, sessionId, title, cwd?, updatedAt, firstPrompt?}`:
  - Claude: `~/.claude/projects/*/*.jsonl` by mtime; title = first user prompt (bounded read
    of the head, ≤ 64 KB); cwd from the record's `cwd` field.
  - OpenCode: `session` table (top-level only, `parent_id IS NULL`), read-only.
  - agy: `conversation_summaries` (title, last_modified_time — same parser as Phase 2), cwd
    from `workspace_uris`.
- Daemon: `agent_recent_get {query?}` → asker `agent_recent {sessions}`; Resume reuses the
  broker's `resume` with a pinned `{agent, sessionId, cwd}` (no live row needed).
- Usage: `usage_snapshot` is already sent; the notch reads it (new notch subscription on
  link up). Claude context tokens (input + cache read + cache creation) from the live session's latest assistant `usage` record.

## 6. Constraints

Same as the plugins plan (no commits, fakes in tests, no new deps, both-sides WS contract,
notch CSS guard). Read paths are validated (session ids `^[A-Za-z0-9._-]+$`).

## 7. Left to the builder

Row layout details, search debounce, how many transcript entries to preview.
