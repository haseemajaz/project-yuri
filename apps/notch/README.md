# @yuri/notch — standalone Agent Notch (skeleton)

The notch without Yuri: it runs the `@yuri/agent-watch` `WatchEngine` in its own Electron main
process and renders the same notch UI that lives in `apps/desktop-ui/src/renderer/notch/`. There is
no daemon, no voice, no memory, and it never reads or writes `~/.yuri`. It is a skeleton: it builds
and runs from the repo, and it is deliberately **not** part of `pnpm package`.

## Run

```bash
pnpm install
pnpm --filter @yuri/notch dev:standalone  # electron-vite dev (not named `dev`, so root `pnpm dev` skips it)
pnpm --filter @yuri/notch build    # out/
pnpm --filter @yuri/notch test
pnpm --filter @yuri/notch typecheck
```

Settings live in `~/Library/Application Support/AgentNotch/settings.json` (not `~/.yuri/notch.json`).
The app owns the master switch: `enabled` is always forced on.

## Do NOT run it alongside Yuri's notch watch

Both bind `~/Library/Application Support/AgentNotch/hook.sock`. Whoever starts second gets
`AgentNotchBusy`: this app then shows the link as down and retries every 30 s, so quit one of them
(or turn off agent watching in Yuri) first.

## How it reuses the UI

- `src/renderer` aliases `@yuri-ui` to `apps/desktop-ui/src/renderer` (Vite alias + tsconfig `paths`);
  nothing is copied. It imports the notch components, `notch-ui-state` and `index.css` (tokens and
  `notch.css`) from there.
- `useStandaloneNotchHost` implements `NotchHost` over the preload API (`window.agentNotch`):
  sessions, approvals, questions, settings and installing/removing the watch hooks. It leaves out
  `actions`, `usage` and `yuri`, which is how the UI hides send/start/resume, Recent, the usage
  strip and the voice controls.
- `src/shared/engineToHost.ts` is the pure engine → host mapping (tested).
- `src/main/index.ts` reuses `apps/desktop-ui/src/main/notch-window.ts` (window, geometry, shortcut,
  IPC) as is.

## What is missing / known rough edges

- No packaging, signing, notarization or auto-update.
- No actions without a daemon: typing into iTerm, start/resume/handoff, Recent, transcripts, voice
  approvals, "Reach Yuri" installs. Hooks are watch + approve only; OpenCode/Antigravity/Hermes
  history readers need a sqlite opener, which this app does not bundle (so those degrade to hook
  data only).
- `StandaloneNotchApp.tsx` mirrors the shell logic of desktop-ui's `NotchApp.tsx` (folding, banners,
  focus), because `NotchApp` is wired to Yuri's socket and voice. Follow-up: extract a host-neutral
  `NotchShell({ host })` in desktop-ui and render it from both.
- `NotchSettingsView` still shows Yuri-only rows (the "Live in the notch" switch, "Show Yuri's jobs",
  voice approvals, "This is me"); they are inert here. Gating them on `host.yuri` is a desktop-ui change.
- Not tried on a real notch display; verified by typecheck, unit tests and `electron-vite build` only.
