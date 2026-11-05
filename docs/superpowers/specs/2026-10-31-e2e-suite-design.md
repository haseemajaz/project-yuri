# Yuri end-to-end test suite — design

Status: draft for the maintainer's review (2026-10-31). Branch `feat/e2e-suite`.

## Why
Every change to Yuri is checked by unit tests and then by hand, walking `docs/TESTING-*.md` in the running app. The
bugs of the last week (an effort the daemon refused, a card one letter wide, a drawer on the wrong side, orbs sized wrong,
a job cap nobody saw) were all found by the maintainer, by hand, after the tests passed. The suite should catch that class
before a human does, without spending money or Gemini quota on every run.

## Goals
- Run a real daemon (and, in layer 1, the real Electron app) end to end, isolated from the maintainer's own Yuri.
- Deterministic and free by default: no Gemini, no paid model, no network, no user tools.
- Turn the manual walks in `docs/TESTING-*.md` into named tests, section by section, over time.
- A small, opt-in, budgeted layer that uses real agents and real voice.

## Non-goals
- Replacing unit tests. Pure logic keeps its `*.test.ts`.
- Testing third-party services (Google connectors, opencode providers) beyond a smoke check.
- Pixel-perfect visual testing of the particle orbs (they are drawn as reduced-motion stills).

## Anti-goals (a failure even if it "works")
- A test run that touches `~/.yuri`, the user's opencode DB, the Keychain, their agents, or their running Yuri.
- A test-only door left open in the shipped app.
- A suite so slow or flaky that it is skipped.

## Layers
| Layer | Drives | Real AI | When |
|---|---|---|---|
| 0 · Daemon contract | the daemon alone, over its WebSocket | none — fake brain, test tool calls | every change, ~1 min |
| 1 · App screens | the Electron app via Playwright, seeded data | none | every change, ~3–5 min |
| 2 · Real agents | a fixture repo + real opencode / Claude Code / agy, cheapest models | yes, small | nightly / on demand |
| 3 · Voice | a recorded WAV through Chromium's fake mic into real Gemini Live | yes, Gemini | nightly, a few turns |

This spec details layers 0 and 1 and the hooks they need; layers 2 and 3 get their own spec once 0–1 are reliable.

## Isolation: test mode
One env flag, `YURI_E2E=1`, set only by the harness. With it:

- **Home.** The harness starts the daemon with `HOME=<temp dir>`. Every Yuri path is built from `os.homedir()`, which
  follows `$HOME`, so `~/.yuri`, the opencode XDG dirs and the AgentNotch dir all land in the temp dir with no path changes.
  (`brain-config.ts` points `OPENCODE_DB` at `~/.local/share/opencode/opencode.db` — under the temp HOME that is an empty
  DB, which is what we want.)
- **Ports.** The harness writes the temp `config.json` with free ports for `server.port`, `opencode.port`,
  `connectorAgentPort` and `connectorRedirectPort` (all already config keys). No env overrides are added.
- **Off in test mode** (each checked in one place, at its start call):
  - connector hub start (it reads the real macOS Keychain, which `HOME` does not isolate) — the endpoint still starts,
    with an in-memory secret store;
  - agent watch / notch hook server (it would contend with the user's Yuri for `hook.sock`);
  - `warmThinker` (it would download opencode into the temp HOME) and the period roller;
  - embed backfill and memory extraction/compaction (they call Gemini);
  - the home calendar glance;
  - MCP servers from config (the temp config has none, so nothing to do).
- **The renderer** reads the WebSocket port from the daemon instead of the hard-coded 9600 in `useDaemonSocket.ts` and
  `setup-state.ts` (layer 1 only; already read from config by `readDaemonPort`).

## The fake brain
`apps/daemon/src/brain/fake-brain.ts`: a `Brain` with honest, configurable capabilities that **replays a script** instead
of calling a model. In test mode it is registered under the id `opencode` in place of the real opencode brain, so every
think, job and specialist run reaches it with no changes to callers or to `BrainId`. (The 11 direct `opencodeBrain.`
call sites stay pointed at the real, never-started opencode; any test that reaches one fails loudly, which is a finding.)

A script is a JSON file the harness passes per run, matched by a substring of the task:
```json
{ "match": "review", "steps": [
  { "stage": "thinking", "log": "Reading files" },
  { "permission": { "tool": "edit", "input": { "path": "src/a.ts" } } },
  { "stage": "writing" },
  { "usage": { "tokens": 1200, "costUsd": 0.01 } },
  { "answer": "Two issues found." }
] }
```
Steps drive `onStage`, `onSession`, `onPermission` (through the same `RunApprovals` / grant-check path a real run uses, so
the judge, hard lines and Decisions rows are exercised), `onSpend`, and the final text. A `delay` per step keeps timing
realistic; a `hang` step lets tests exercise timeouts and cancel.

## The test tool-call door (layer 0)
Typed text and voice tools only reach Yuri through a live Gemini session. For layer 0 the daemon accepts one extra
WebSocket message **only in test mode**: `e2e_tool_call {name, args, requestId}` → `toolAgent.handleToolCall(name, args)`
→ `e2e_tool_result {requestId, result}`. It plays the part of Gemini choosing a tool; everything after it is the real path.

Guard rails: handled only when `YURI_E2E=1` was set at daemon start AND the socket passed the normal token + origin check;
`YURI_E2E` is never set by Electron's `fork()`, and a unit test asserts the packaged main process never sets it; the
handler is absent from the message switch otherwise (refused as unknown, like any bad type).

## Harness
`apps/e2e/` (new workspace package, private):
- `harness/daemon.ts` — `startDaemon({ scripts, config, seed })`: make the temp HOME, write `config.json` (free ports, no
  Gemini key, `ai.brain` unset), optionally seed `yuri.db` through memory-engine's `openDb(path)`, spawn the built daemon
  (`node apps/daemon/dist/index.cjs`) with `HOME`, `YURI_E2E=1`, `YURI_E2E_SCRIPTS`; wait for `daemon-token`; return a
  client and `stop()`.
- `harness/client.ts` — a WS client with the token and an allowed Origin; `send`, `request(type, payload)` (by
  `requestId`), `waitFor(type, predicate, timeout)`, and a recorded message log attached to failures.
- `harness/cleanup.ts` — kill the process group, then any child left behind (opencode, agents), then remove the temp dir;
  runs on test end and on SIGINT. Keep the temp dir with `YURI_E2E_KEEP=1` for debugging.
- Vitest as the runner (already the repo's), its own config, `pnpm e2e` (layer 0) and `pnpm e2e:app` (layer 1).

Layer 1 adds Playwright's Electron launcher (`_electron.launch`) against the built app with the same harness: fixed clock
(`page.clock`), `prefers-reduced-motion: reduce`, a fixed window size, and screenshot comparison for a short list of
screens with approved baselines under `apps/e2e/baselines/`.

## First tests (from `docs/TESTING-specialists.md`)
Layer 0: create/validate specialists (incl. opencode "Default" effort); dispatch a specialist via `e2e_tool_call
dispatch_subagent` → `brain_tasks` shows its stages → result announced; a group of two → one combined announcement; a
hard-line request → user card + Decisions row "Your call"; an in-folder edit at "Edits its folders" → Yuri allows, row
"Its folders"; time limit → run ends with the limit message; cancel.
Layer 1: Team → Live with two scripted runs (orbs, labels, no tethers at rest); satellite click opens the right drawer;
specialist card layout with a long model id; the form's model picker grouped and searchable.

## Decided with the maintainer (2026-10-31)
1. **Two kinds of test.** Flow checks (does the daemon do the right thing once a tool is chosen) use the test-only
   `e2e_tool_call` door — free, deterministic, every change. Checks of Yuri's **real behaviour** (does she pick the right
   tool, specialist, group from what was said) use **real Gemini Live with typed text**: the harness opens a session
   (`start_session`) and sends `user_text`, exactly as the composer does — no audio. These are layer 0-live: opt-in
   (`YURI_E2E_LIVE=1`), the Gemini key copied from the maintainer's config into the temp config for that run only, a few
   turns per run, and they assert on tool calls and resulting state, never on her wording. The fake brain still does the
   actual work, so a live test costs Live turns only.
2. Fake brain registered **as** `opencode` in test mode (no type changes).
3. Layer 0 first, then layer 1, in this branch.

## Calls I made (check these)
- `HOME` redirection instead of a `YURI_HOME` refactor of ~45 call sites: far smaller, and `os.homedir()` already honours it.
- Keychain is the one thing `HOME` does not isolate, so the connector hub is off in test mode (endpoint on, memory secrets).
- Runner is Vitest (repo standard); Playwright only for layer 1's Electron launch and screenshots.
