# Yuri end-to-end tests

Spec: `docs/superpowers/specs/2026-10-31-e2e-suite-design.md`.

Every test starts a **real daemon** from the e2e build (`apps/daemon/dist-e2e/index.cjs`) in test mode, with
`HOME` pointing at a fresh temp folder: its database, config and token live there, and your own `~/.yuri`, Keychain,
agents and running Yuri are never touched. A scripted **fake brain** stands in for opencode, so specialist runs,
jobs and thinks cost nothing.

```bash
pnpm --filter @yuri/e2e e2e                     # layer 0: offline, free, ~15 s (builds dist-e2e first)
YURI_E2E_LIVE=1 pnpm --filter @yuri/e2e e2e:live   # real Gemini Live, typed text, 3 turns (uses your Gemini keys)
YURI_E2E_KEEP=1 …                               # keep the temp HOME to read daemon.log (live: keys are blanked)
pnpm --filter @yuri/e2e e2e:app                 # layer 1: the Electron app's screens (Playwright), ~30 s
```

## Layer 1 (app screens)
`harness/app.ts` launches the built app (`apps/desktop-ui/out`) with `HOME` set to a test daemon's temp home: run
unpackaged, the app never starts a daemon of its own and finds the test one through `~/.yuri` — no app changes. It
answers the macOS microphone check "granted" inside the test app's main process only, and turns on reduced motion so
orbs are stills. Specs are `app/*.app.ts`; screenshot baselines live in `app/baselines/`.

- A changed screen fails with a diff in `test-results/`. If the change is intended, look at the new image, then
  re-run with `--update-snapshots=all` (plain `--update-snapshots` rewrites only the ones that failed) and commit the new baseline — a baseline is an approval.
- Mask anything that changes run to run (times, durations, logs) with `toHaveScreenshot({ mask: [...] })`.
- The rail's buttons toggle their view: check before clicking one that may already be open.

## Not in the app
The fake brain and the `e2e_tool_call` test message are compiled out of the shipped daemon: the normal build
(`pnpm build`, `pnpm package`) defines `__YURI_E2E_BUILD__=false`; only `build:e2e` sets it true, writing
`dist-e2e/` (git-ignored, never packaged). `apps/daemon/src/e2e-mode.test.ts` fails if test code shows up in
`dist/index.cjs`.

## Writing a test
- `startDaemon({ scripts })` → `{ client, setScripts, log, stop }`; always `stop()` in `afterAll`.
- `client.request(msg, replyType)` for request/reply messages, `client.toolCall(name, args)` to play Gemini choosing a
  tool, `client.waitFor(type, predicate)` for broadcasts (`brain_tasks`, `permission_request`, …).
- Scripts (`harness/scripts.ts`, mirrored from `apps/daemon/src/brain/fake-brain.ts`) are picked by a substring of the
  whole prompt — tag tasks (`#tidy`) or match a role line (`Your role: Frontend reviewer`), since a specialist's
  good-at line is in every prompt it gets.
- Live tests assert on what Yuri DID (tool, specialist, group, resulting state), never on her wording.
