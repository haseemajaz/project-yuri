# Notch Phase 4 (slices A, B, E) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Files + History tabs in the session view (A), Hermes as a fourth watched agent with
honest capabilities (B), and a buildable standalone-notch skeleton (E). Slices C (Terminal.app)
and D (crews) wait for the user.

**Architecture:** A is renderer + pure helpers over existing transcript/recent data; B adds a
`hermes` adapter to `@yuri/agent-watch/node` and widens the agent unions end to end; E adds
`apps/notch` that runs the WatchEngine in its Electron main process and reuses the notch renderer
through `NotchHost`.

**Tech Stack:** TypeScript, React 19, Electron (already in the repo), vitest 3.2.6. No new deps.

**Spec:** `docs/superpowers/specs/2026-10-21-yuri-notch-phase-4-design.md` (written overnight;
"my call" items unconfirmed). Depends on the agent-plugins and recent+usage plans.

## Global Constraints

- No commits/pushes. Rebuild `@yuri/agent-watch` before dependents. No new deps; no new Gemini calls.
- Hermes facts (verified locally): hooks in `~/.hermes/config.yaml` `hooks:` (YAML) with events `on_session_start`, `on_session_end`, `pre_llm_call`, `post_llm_call`, `pre_tool_call`; JSON payload on stdin; `pre_tool_call` can only block; resume `hermes --resume <id>`; sessions in `~/.hermes/state.db`; MCP via `hermes mcp add`.
- **YAML rule:** never parse/rewrite YAML. Install appends a marked block (`# >>> agent-notch` … `# <<< agent-notch`) only when the file has no top-level `hooks:` key; otherwise refuse and return the exact lines to paste. Remove deletes only the marked block. Backup first.
- Hermes capabilities: `{watch:true, approve:false, send:'iterm', launch:true, reachYuri:<verified or false>}`.
- Tests: temp HOME, fakes; never run real hermes except `--help`.

## Review Focus

1. **A `config.yaml` that already has `hooks:`** → Install refuses, shows lines, file untouched. → Task 2.
2. **Remove after the user edited inside our marked block** → only the block between markers is removed; text outside untouched. → Task 2.
3. **Files tab on a session with 500 edits** → bounded list (top 100 files by last change). → Task 1.
4. **AgentKind widening** → every switch/label over agents handles `hermes` (typecheck catches; plus a label test). → Task 3.
5. **Standalone skeleton** never starts Yuri's daemon or touches `~/.yuri`. → Task 4.

---

### Task 1: Files + History tabs (slice A)
**Files:** `apps/desktop-ui/src/renderer/notch/session-files.ts` (+test) — `filesTouched(entries: TranscriptEntry[], limit=100): Array<{file, changes, lastAt?}>`; History = recent sessions filtered by `cwd === session.cwd`; components in the session view right pane (tabs **Files** / **History**), History rows reuse Resume (past).
- [ ] Failing tests for `filesTouched` (dedupe, counts, limit) and the history filter → implement → desktop-ui test/typecheck/build.

### Task 2: Hermes adapter (slice B, package)
**Files:** `packages/agent-watch/src/node/adapters/hermes.ts` (+test): `createHermesAdapter({home, run, openDb})` — detect (`hermes --version`), plan/install/remove/status with the YAML rule and markers, bridge command `'<bridge>' hermes 3` timeout 5 for the four observer events (no `pre_tool_call` — approve:false), parse: `on_session_start`→idle, `pre_llm_call`→working, `post_llm_call`→idle, `on_session_end`→ended; sessionId = payload `session_id`; cwd from payload if present; encode → null; readSessionInfo from `state.db` (inspect schema read-only). Launch: `hermes`, `hermes --resume '<id>'`. Spike first: `hermes mcp add --help` (HTTP url + header?) → ledger; set `reachYuri`; if yes add `installReach/removeReach/reachStatus/planReach` via the CLI like Claude.
- [ ] Spike → failing tests (install on missing file / file without hooks / file WITH hooks → refuse with lines; remove restores byte-equal outside markers; parse events) → implement → agent-watch test/build/typecheck.

### Task 3: Hermes end to end (slice B, wiring)
**Files:** widen `WatchedAgent`/`AgentKind` and agent lists (agent-watch types, settings `watch.hermes` default false, capabilities, launch commands, hook-server allowlist `X-Agent: hermes`), daemon labels ("Hermes"), renderer labels/settings row.
- [ ] Failing tests for each widened table (settings parse of `watch.hermes`, capabilities, launch, hook-server accepts hermes, labels) → implement → all package tests/typecheck/builds.

### Task 4: Standalone notch skeleton (slice E)
**Files:** `apps/notch/` (`@yuri/notch`, electron-vite config mirroring desktop-ui, `src/main/index.ts` starting `WatchEngine` with its own settings file under `~/Library/Application Support/AgentNotch/`, a minimal `NotchHost` over IPC, renderer reusing `apps/desktop-ui/src/renderer/notch/*` via a path alias — no duplication), `README.md` (how to run; what's missing: packaging/signing/updates).
- [ ] Failing test: the host adapter maps engine events → `NotchHost` shape (pure) → implement → `pnpm --filter @yuri/notch typecheck && build`. Not added to `pnpm package`.

### Task 5: Verification
- [ ] `pnpm build && pnpm typecheck` + all tests; add section **D** to `docs/TESTING-notch-agents.md` (Files/History tabs; Hermes install on a config with/without `hooks:`, rows working/idle, resume; standalone skeleton launches with `pnpm --filter @yuri/notch dev`).
