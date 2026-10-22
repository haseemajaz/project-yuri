# Yuri Notch — Phase 1 (notch shell + Yuri) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Yuri's tray with a notch window, behind a master switch. The notch shows
Yuri (voice state, avatar), her jobs, tasks and pending approvals in one list, with banners,
a global shortcut, a pill on screens without a notch, and its own settings file.

**Architecture:**
- **`packages/agent-watch`** (new): a browser-safe, Yuri-free package with the shared notch
  types, the settings schema and pure session helpers. The socket/adapter engine arrives in
  Phase 2 under a separate `./node` entry.
- **Electron main** owns `~/.yuri/notch.json`, the notch `BrowserWindow` (a fixed-size,
  transparent, click-through panel at the top centre), the shortcut, and the tray-or-notch
  switch.
- **The renderer's `notch/` module** draws everything through a `NotchHost` interface. Its
  Yuri implementation wraps the existing stores and `useDaemonSocket`.
- **No daemon changes in this phase.**

**Tech Stack:** TypeScript (strict), Electron 35 + electron-vite 3, React 19, zustand 5,
vitest 3.2.6, pnpm workspaces + turbo.

**Spec:** `docs/superpowers/specs/2026-10-20-yuri-notch-design.md` (mockups:
`docs/superpowers/specs/2026-10-20-yuri-notch-mockups.html`). Phases 2 (watching +
approvals) and 3 (talk) get their own plans after this one lands.

## Global Constraints

- **No `git commit` / `git push` / PRs.** The maintainer commits manually (CLAUDE.md §1.2).
  Every task ends with a **Checkpoint** (stop, report the passing output) instead of a commit.
- Done means typecheck → test → build pass for every affected package, with the output
  shown (CLAUDE.md §1.1). For desktop-ui, use its `typecheck` script, never
  `tsc --noEmit` on `tsconfig.json`.
- Rebuild `packages/agent-watch` (`pnpm --filter @yuri/agent-watch build`) after editing it,
  before desktop-ui typechecks (CLAUDE.md §1.3).
- No new Gemini `generateContent` calls (spec §4, CLAUDE.md §6).
- Pin new dependency versions exactly. This phase adds **no** new third-party dependencies.
- **`packages/agent-watch` imports nothing from Yuri** (`@yuri/*`, daemon, desktop-ui) and
  nothing from Node (`node:*`) in its `.` entry, because the renderer bundles it.
- **Styling uses only the existing tokens** in `apps/desktop-ui/src/renderer/styles/base.css`
  (`--bg --panel --panel2 --ink --mut --dim --acc --acc-ink --line --line2 --good --warn
  --danger --plan --mono --body`). No new colour values except pure black `#000` for the
  notch body.
- **Settings defaults** (spec §5.5):

  | Field | Default |
  |---|---|
  | `enabled` | `false` |
  | `showYuriJobs` | `true` |
  | `voiceApprovals` | `true` |
  | `watch` | all `false` |
  | `typeIntoITerm` | `false` |
  | `holdSeconds` | `30` (clamped 10–300) |
  | `alerts` | `'banner'` |
  | `shortcut` | `'Alt+Space'` |
  | `pillWithoutNotch` | `true` |
  | `showOverFullScreen` | `true` |
  | `setupDone` | `false` |

- **Banner** stays `20_000` ms, paused while the pointer is on it. × dismisses it without
  answering. The `'card'` alert style never times out; `'off'` shows no banner.
- **Folded idle must run no animation loop.** The animated `<Avatar>` canvas is mounted only
  in the open panel's header. The folded ear uses static CSS that animates only while Yuri
  is listening or speaking.
- **Multi-window rules (CLAUDE.md §8).** The notch window holds its own socket. Side effects
  happen only when `isPrimary`. Mute goes through `lib/mute.ts`, and cross-window channels
  come from `lib/bus.ts`.
- **When the notch is on, it hosts the wake-word listener** (today the tray window does:
  `useWakeWordSync('host')` + `useWakeWord` in `MiniYuriInterface.tsx`). Exactly one window
  hosts it at any time.

## Review Focus

1. **A corrupt, empty or hand-edited `notch.json`** (bad JSON, wrong types,
   `holdSeconds: 9999`) must load as defaults or clamped values. It must never crash main
   or keep the tray from appearing. → Task 1 (`parseNotchSettings` garbage cases) and
   Task 3 (`loadNotchSettings` on an unreadable file).
2. **A shortcut already taken by another app** (`globalShortcut.register` returns false)
   must keep the previous shortcut working and tell the user. → Task 5 (`applyShortcut`
   fallback test).
3. **Display changes** (plugging in an external monitor, closing the lid, a resolution
   change) must move the notch to the right display, and show the pill when that display
   has no notch. → Task 4 (`chooseNotchDisplay` / `computeNotchLayout` cases).
4. **The daemon down or restarting** (`connection.link === 'down'`) must show "Yuri's daemon
   isn't running" in the header with an empty Yuri group. No crash, no stale approvals that
   can't be answered. → Task 6 (`headerLine` + `toYuriSessions` with an empty link-down
   snapshot).
5. **A burst of approvals at once, or one answered elsewhere** (the dashboard toast) must
   give one banner per new request, newest shown. The banner and card must disappear when
   the request resolves anywhere. → Task 2 (`bannerFor` with several new and resolved
   requests).

---

### Task 1: `@yuri/agent-watch` package with types and settings schema

**Files:**
- Create: `packages/agent-watch/package.json` (copy `packages/connectors/package.json`;
  name `@yuri/agent-watch`, version `0.1.0`, the same scripts and devDependencies,
  `"exports": { ".": "./dist/index.js" }`)
- Create: `packages/agent-watch/tsconfig.json` (identical to `packages/connectors/tsconfig.json`)
- Create: `packages/agent-watch/src/index.ts` (re-exports `types`, `settings`, `sessions`)
- Create: `packages/agent-watch/src/types.ts`
- Create: `packages/agent-watch/src/settings.ts`
- Test: `packages/agent-watch/src/settings.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export type AgentKind = 'yuri' | 'opencode' | 'claude' | 'gemini'
  export type SessionState = 'working' | 'waiting' | 'asks' | 'idle' | 'done' | 'error' | 'not_responding'
  export interface RequestChoice { id: string; label: string; primary?: boolean }
  export interface PendingRequest {
    id: string; kind: 'approval' | 'question'; title: string; detail?: string
    choices: RequestChoice[]; askedAt: number
  }
  export interface NotchSession {
    id: string; agent: AgentKind; source: 'yuri' | 'user'; name: string
    folder?: string; where?: string; state: SessionState; activity?: string
    model?: string; effort?: string; contextPct?: number
    pending: PendingRequest[]; startedAt: number; updatedAt: number
  }
  ```
- Produces (`settings.ts`):
  ```ts
  export type AlertStyle = 'off' | 'banner' | 'card'
  export interface NotchSettings {
    version: 1; enabled: boolean; showYuriJobs: boolean; voiceApprovals: boolean
    watch: { claude: boolean; opencode: boolean; gemini: boolean }
    typeIntoITerm: boolean; holdSeconds: number; alerts: AlertStyle; shortcut: string
    pillWithoutNotch: boolean; showOverFullScreen: boolean; setupDone: boolean
  }
  export const DEFAULT_NOTCH_SETTINGS: NotchSettings
  export const HOLD_SECONDS_MIN = 10, HOLD_SECONDS_MAX = 300
  export function parseNotchSettings(raw: unknown): NotchSettings
  export function mergeNotchSettings(cur: NotchSettings, patch: Partial<NotchSettings>): NotchSettings
  ```
  `parseNotchSettings` starts from the defaults and copies each field only when its type is
  right. `watch` is merged key by key. `holdSeconds` is rounded and clamped. An unknown
  `alerts` value falls back to `'banner'`. `mergeNotchSettings` runs the merged result back
  through `parseNotchSettings`.

- [ ] **Step 1: Write the failing tests** in `settings.test.ts`:
  - `parseNotchSettings(undefined)`, `(null)`, `('x')`, `([])` each `toEqual(DEFAULT_NOTCH_SETTINGS)`.
  - `parseNotchSettings({ enabled: 'yes', alerts: 'loud', shortcut: 5 })` keeps the defaults
    for all three.
  - `parseNotchSettings({ holdSeconds: 9999 }).holdSeconds === 300`; `({ holdSeconds: 2 })` → `10`;
    `({ holdSeconds: 45.6 })` → `46`.
  - `parseNotchSettings({ watch: { claude: true } }).watch` `toEqual({ claude: true, opencode: false, gemini: false })`.
  - `mergeNotchSettings(DEFAULT_NOTCH_SETTINGS, { enabled: true, holdSeconds: 0 })` →
    `enabled === true`, `holdSeconds === 10`.
  - `DEFAULT_NOTCH_SETTINGS` matches the Global Constraints table exactly (one `toEqual`
    against a literal).
- [ ] **Step 2:** `pnpm install && pnpm --filter @yuri/agent-watch test` → FAIL (module not found).
- [ ] **Step 3:** Implement `types.ts`, `settings.ts` and `index.ts` per the Interfaces.
- [ ] **Step 4:** `pnpm --filter @yuri/agent-watch test && pnpm --filter @yuri/agent-watch typecheck && pnpm --filter @yuri/agent-watch build` → all pass; `packages/agent-watch/dist/index.js` exists.
- [ ] **Step 5: Checkpoint.**

### Task 2: Pure session helpers (grouping, counts, banners)

**Files:**
- Create: `packages/agent-watch/src/sessions.ts`
- Test: `packages/agent-watch/src/sessions.test.ts`

**Interfaces:**
- Consumes: `NotchSession`, `PendingRequest`, `SessionState` (Task 1).
- Produces:
  ```ts
  export const YURI_GROUP_KEY = 'yuri'
  export interface SessionGroup { key: string; title: string; sessions: NotchSession[] }
  export function groupSessions(sessions: NotchSession[]): SessionGroup[]
  export type CountKey = 'asks' | 'working' | 'idle' | 'done' | 'error'
  export function stateCounts(sessions: NotchSession[]): Record<CountKey, number>
  export interface BannerItem { key: string; sessionId: string; kind: 'asks' | 'done' | 'error'; title: string; line: string }
  export function bannerFor(prev: NotchSession[], next: NotchSession[]): BannerItem[]
  export const BANNER_MS = 20_000
  ```
  - **`groupSessions`:**
    - `source: 'yuri'` sessions go to the group `{key: 'yuri', title: "Yuri's jobs"}`, which
      always comes first when it is non-empty.
    - User sessions are grouped by `` `${where ?? 'Terminal'} › ${folder ?? '~'}` `` (key = the
      title). These groups are ordered by their newest `updatedAt`, descending.
    - Within a group: sessions with `pending.length > 0` first, then by `updatedAt` descending.
  - **`stateCounts`:** `asks` = sessions with pending requests. Every other session counts
    under its state, where `waiting` and `not_responding` count as `idle`.
  - **`bannerFor`:**
    - One item per `PendingRequest` id present in `next` but not in `prev` (kind `'asks'`,
      key = request id, title = `` `${session.name}` ``, line = `request.title`).
    - One item per session whose state changed into `done` or `error` (key =
      `` `${id}:${state}` ``, line = `activity ?? ''`).
    - Order: newest last.

- [ ] **Step 1: Write the failing tests:**
  - `groupSessions` puts the Yuri group first, even when a user session is newer.
  - `groupSessions` sorts a session with a pending request above a newer one without.
  - `groupSessions` titles a user session with `where: 'iTerm', folder: '~/work/api'` as
    `'iTerm › ~/work/api'`.
  - `stateCounts` on `[asks-session, working, waiting, done]` →
    `{asks:1, working:1, idle:1, done:1, error:0}`.
  - **Review Focus 5:** `bannerFor(prev, next)`, where `next` adds 3 new requests across 2
    sessions and drops 1 request from `prev`, gives exactly 3 `'asks'` items in arrival
    order, and none for the dropped one.
  - `bannerFor` on `working → done` gives one `'done'` item. `done → done` gives none.
- [ ] **Step 2:** `pnpm --filter @yuri/agent-watch test` → the new tests FAIL.
- [ ] **Step 3:** Implement `sessions.ts` and export it from `index.ts`.
- [ ] **Step 4:** test + typecheck + build for `@yuri/agent-watch` → pass.
- [ ] **Step 5: Checkpoint.**

### Task 3: Main process settings file, IPC and preload bridge

**Files:**
- Create: `apps/desktop-ui/src/main/notch-settings.ts`
- Test: `apps/desktop-ui/src/main/notch-settings.test.ts`
- Modify: `apps/desktop-ui/package.json` (add dependency `"@yuri/agent-watch": "workspace:*"`)
- Modify: `apps/desktop-ui/electron.vite.config.ts` (main and preload use
  `externalizeDepsPlugin({ exclude: ['@yuri/agent-watch'] })`, so the package is bundled
  into main rather than resolved at runtime from the packaged app; see CLAUDE.md §5)
- Modify: `apps/desktop-ui/src/preload/index.ts` (add the bridge below)
- Modify: `apps/desktop-ui/src/main/index.ts` (register the IPC handlers inside `app.whenReady`)

**Interfaces:**
- Consumes: `NotchSettings`, `parseNotchSettings`, `mergeNotchSettings` (Task 1).
- Produces (main):
  ```ts
  export const NOTCH_SETTINGS_PATH: string // join(homedir(), '.yuri', 'notch.json')
  export function loadNotchSettings(path?: string): NotchSettings      // never throws
  export function saveNotchSettings(s: NotchSettings, path?: string): void // atomic: write tmp, rename; mkdir -p
  ```
- IPC channels (handled in main; the shapes are the contract for Tasks 5–8):
  - `notch-settings-get` → `NotchSettings`
  - `notch-settings-set` (patch) → `{ settings: NotchSettings; shortcutError?: string }`.
    It saves, then calls `applyNotchSettings(prev, next)` (Task 5), then sends
    `notch-settings-changed` to **every** window.
- Produces (preload, on `window.yuri`):
  ```ts
  getNotchSettings(): Promise<NotchSettings>
  setNotchSettings(patch: Partial<NotchSettings>): Promise<{ settings: NotchSettings; shortcutError?: string }>
  onNotchSettings(cb: (s: NotchSettings) => void): () => void
  ```

- [ ] **Step 1: Write the failing tests** (use a temp dir under `os.tmpdir()`):
  - `loadNotchSettings(missingPath)` `toEqual(DEFAULT_NOTCH_SETTINGS)`.
  - **Review Focus 1:** a file containing `{not json` → defaults. A file containing `""` →
    defaults. A directory at that path → defaults (no throw).
  - `saveNotchSettings({...DEFAULT_NOTCH_SETTINGS, enabled: true}, p)` then
    `loadNotchSettings(p).enabled === true`. No `*.tmp` file is left in the directory.
  - Saving into a dir that doesn't exist yet creates it.
- [ ] **Step 2:** `pnpm --filter @yuri/desktop-ui exec vitest run src/main/notch-settings.test.ts` → FAIL.
- [ ] **Step 3:** Implement `notch-settings.ts`. Then wire the dependency, the electron-vite
  exclude, the IPC (the `applyNotchSettings` call is a no-op stub until Task 5) and the preload.
- [ ] **Step 4:** the test passes, then
  `pnpm --filter @yuri/agent-watch build && pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui build` → pass.
- [ ] **Step 5: Checkpoint.**

### Task 4: Notch geometry and display choice (pure)

**Files:**
- Create: `apps/desktop-ui/src/main/notch-geometry.ts`
- Test: `apps/desktop-ui/src/main/notch-geometry.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Rect { x: number; y: number; width: number; height: number }
  export interface DisplayLike { id: number; internal: boolean; bounds: Rect; workArea: Rect }
  export interface NotchLayout { displayId: number; hasNotch: boolean; notchWidth: number; notchHeight: number; window: Rect }
  export const NOTCH_WINDOW = { width: 720, height: 660 }
  export const NOTCH_WIDTH_ESTIMATE = 200   // pt; real notches are ~180–200 pt, ears are drawn outside this
  export const PILL_HEIGHT = 32
  export function chooseNotchDisplay(displays: DisplayLike[], primaryId: number): DisplayLike
  export function computeNotchLayout(d: DisplayLike): NotchLayout
  ```
  - `chooseNotchDisplay` picks the first `internal` display, else the primary, else
    `displays[0]`.
  - `computeNotchLayout`:
    - `menuBar = workArea.y - bounds.y`
    - `hasNotch = internal && menuBar >= 30`
    - `notchHeight = hasNotch ? menuBar : PILL_HEIGHT`
    - `notchWidth = hasNotch ? NOTCH_WIDTH_ESTIMATE : 0`
    - `window` is `NOTCH_WINDOW`, centred horizontally on `bounds`, at `y = bounds.y`

  Add a comment that a Swift helper reading `NSScreen.safeAreaInsets` can later replace
  the heuristic (spec §5.3, builder's call).

- [ ] **Step 1: Write the failing tests** (Review Focus 3):
  - 14" MacBook Pro `{internal: true, bounds: {0,0,1512,982}, workArea: {0,38,1512,944}}` →
    `hasNotch: true, notchHeight: 38, window: {x: 396, y: 0, width: 720, height: 660}`.
  - MacBook Air without a notch `{internal: true, workArea.y: 25}` → `hasNotch: false, notchHeight: 32`.
  - External display `{internal: false, bounds.x: 1512, width: 2560, workArea.y: 25}` →
    `hasNotch: false` and `window.x === 1512 + 920`.
  - `chooseNotchDisplay([external(primary), internal], externalId)` returns the internal
    display. With the lid closed (`[external]`), it returns the external one.
- [ ] **Step 2:** run the file → FAIL. **Step 3:** implement. **Step 4:** run it → PASS.
- [ ] **Step 5: Checkpoint.**

### Task 5: Notch window lifecycle, shortcut, and the tray-or-notch switch

**Files:**
- Create: `apps/desktop-ui/src/main/notch-window.ts`
- Test: `apps/desktop-ui/src/main/notch-window.test.ts` (pure parts only)
- Modify: `apps/desktop-ui/src/main/index.ts`:
  - extract the tray setup (currently in `whenReady`, from `// Setup Tray` to the
    `tray.on('right-click')` block) into `createTray()` / `destroyTray()`
  - at startup, call `loadNotchSettings()`, then either `createNotchWindow()` or
    `createMiniWindow()` + `createTray()`
  - in the `show-mini-window` handler, when the notch is active, send `notch-command`
    `'open'` instead
- Modify: `apps/desktop-ui/src/preload/index.ts`

**Interfaces:**
- Consumes: `NotchLayout`, `computeNotchLayout`, `chooseNotchDisplay` (Task 4);
  `loadNotchSettings` (Task 3).
- Produces (pure, tested):
  ```ts
  export interface ShortcutApi { register(acc: string, cb: () => void): boolean; unregister(acc: string): void }
  export function applyShortcut(api: ShortcutApi, prev: string | null, next: string, cb: () => void): { active: string | null; error?: string }
  ```
  If `next === prev`, it is a no-op. Otherwise it unregisters `prev` and registers `next`.
  If that fails, it re-registers `prev` and returns
  `error: 'That shortcut is already used by another app.'`.
- Produces (Electron side, manual verification):
  `createNotchWindow(settings)`, `destroyNotchWindow()`,
  `applyNotchSettings(prev, next): { shortcutError?: string }` (the Task 3 stub becomes this).
  - **Window:** `type: 'panel'` (first check that Electron 35's `BrowserWindowConstructorOptions`
    typings accept `'panel'` on macOS; if they don't, omit it and rely on `showInactive()`
    plus focusing only on command, which keeps the active app focused), `transparent: true`, `frame: false`, `hasShadow: false`,
    `resizable: false`, `movable: false`, `focusable: true`, `skipTaskbar: true`, `show: false`,
    the preload, loading `#/notch` (same `rendererDevURL` / `loadFile` pattern as
    `createMiniWindow`). Then:
    `setAlwaysOnTop(true, 'screen-saver')`,
    `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: settings.showOverFullScreen })`,
    `setIgnoreMouseEvents(true, { forward: true })`, `showInactive()`.
  - It applies `trackVisibility`, `attachContextMenu` and the same `setWindowOpenHandler`
    as the mini window.
  - **Layout:** `setBounds(layout.window)`. The layout is recomputed and re-sent (as
    `notch-layout`) on `screen` `display-added`, `display-removed` and
    `display-metrics-changed`. When `!layout.hasNotch && !settings.pillWithoutNotch`, the
    window is hidden.
  - **IPC from the renderer:**
    - `notch-interactive` (boolean) → `setIgnoreMouseEvents(!b, { forward: true })`
    - `notch-focus` → `win.focus()` (used only for the shortcut and composer clicks)
  - **IPC to the renderer:** `notch-layout` (NotchLayout) and `notch-command`
    (`'toggle' | 'open' | 'fold'`). The shortcut sends `'toggle'` and then focuses the window.
  - **`applyNotchSettings`:**
    - `enabled` off → on: destroy the tray and the mini window, create the notch.
    - `enabled` on → off: the reverse.
    - `shortcut` changed: `applyShortcut`.
    - `showOverFullScreen` or `pillWithoutNotch` changed: re-apply them.
- Preload additions on `window.yuri`:
  ```ts
  onNotchLayout(cb: (l: NotchLayout) => void): () => void
  onNotchCommand(cb: (c: 'toggle' | 'open' | 'fold') => void): () => void
  setNotchInteractive(b: boolean): void
  focusNotch(): void
  ```
  Plus a `notch-layout-get` invoke for the initial value: `getNotchLayout(): Promise<NotchLayout>`.

- [ ] **Step 1: Write the failing tests** (Review Focus 2), with a fake `ShortcutApi`
  recording calls:
  - `applyShortcut(api, 'Alt+Space', 'Cmd+Shift+Y', cb)`, where register succeeds →
    `{active: 'Cmd+Shift+Y'}`, and `unregister('Alt+Space')` was called.
  - register fails for `'Cmd+Space'` → `{active: 'Alt+Space', error: 'That shortcut is already used by another app.'}`,
    and `'Alt+Space'` is registered again.
  - `prev === next` → no calls.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement the pure part, then the Electron part
  and the `index.ts` changes.
- [ ] **Step 4:** test passes, then `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui build` → pass.
- [ ] **Step 5: Manual check** (`pnpm dev`, after setting `"enabled": true` in
  `~/.yuri/notch.json` by hand):
  - no tray icon appears
  - a transparent window is at the top centre (an empty `#/notch` page is fine until Task 7)
  - clicks pass through to the app underneath
  - ⌥Space logs or delivers `notch-command`
  - setting `enabled: false` and relaunching brings the tray and the mini window back
- [ ] **Step 6: Checkpoint.**

### Task 6: `NotchHost` and the Yuri host (data mapping)

**Files:**
- Create: `apps/desktop-ui/src/renderer/notch/host.ts` (interface only)
- Create: `apps/desktop-ui/src/renderer/notch/yuri-sessions.ts` (pure mapping)
- Test: `apps/desktop-ui/src/renderer/notch/yuri-sessions.test.ts`
- Create: `apps/desktop-ui/src/renderer/notch/useYuriNotchHost.ts` (the hook that builds the host)

**Interfaces:**
- Consumes: `NotchSession`, `PendingRequest`, `NotchSettings` (Tasks 1–2); `JobView` /
  `visibleJobs` (`stores/jobs.ts`); `TaskViewUI` (`stores/routines.ts`); `ApprovalRequest` /
  `pendingApprovals` / `approvalWho` (`stores/permissions.ts`); `DisplayState` / `LinkStatus`
  (`stores/connection.ts`).
- Produces (`host.ts`). The notch UI imports only this, the agent-watch types and the style
  tokens:
  ```ts
  export interface NotchHost {
    sessions: NotchSession[]
    link: 'up' | 'connecting' | 'down'
    settings: NotchSettings
    setSettings(patch: Partial<NotchSettings>): Promise<{ shortcutError?: string }>
    answer(requestId: string, choiceId: string): void
    yuri?: { state: DisplayState; muted: boolean; toggleVoice(): void; toggleMute(): void; Avatar: React.ComponentType<{ size: 'ear' | 'header' }> }
  }
  ```
- Produces (`yuri-sessions.ts`):
  ```ts
  export const DONE_WINDOW_MS = 30 * 60_000
  export function toYuriSessions(input: { jobs: JobView[]; tasks: TaskViewUI[]; approvals: ApprovalRequest[]; now: number }): NotchSession[]
  export function approvalToRequest(r: ApprovalRequest): PendingRequest
  export function headerLine(link: NotchHost['link'], state: DisplayState | undefined): string
  ```
  - **Jobs** become `{ id: 'job:'+id, source: 'yuri', agent: job.agent ∈ {opencode, claude, gemini} ? job.agent : 'opencode', name: brief || task (first 60 chars), folder: cwd, state: running→'working' | completed→'done' | failed→'error', model, startedAt: startTime, updatedAt: endTime ?? startTime }`.
    Cancelled jobs, and done or failed jobs older than `DONE_WINDOW_MS`, are dropped.
  - **Tasks** become `{ id: 'task:'+id, agent: 'yuri', name: label, state: 'working', activity: cadence }`.
  - **Approvals:**
    - An approval with `job.id` attaches to that job's session and sets its state to `'asks'`.
    - Any other approval becomes its own session `{ id: 'approval:'+id, agent: 'yuri', name: approvalWho(r), state: 'asks' }`.
    - `approvalToRequest`: title = `r.action`, detail = `r.target ?? r.patterns.join(' ')`.
      The choices are `[{id:'once', label:'Yes', primary:true}]`, plus
      `{id:'always', label:'Always'}` when `r.always.length > 0`, plus `{id:'reject', label:'No'}`.
  - **`headerLine`:**
    - `'down'` → `"Yuri's daemon isn't running"`
    - `'connecting'` → `'Connecting…'`
    - otherwise by state: `'listening'` → `'Listening · say "approve" or click'`,
      `'speaking'` → `'Speaking'`, `'disconnected'` → `'Voice off · click her to talk'`,
      anything else → `'Here'`.
- `useYuriNotchHost()` wires the stores and `window.yuri` settings into a `NotchHost`:
  - `answer` → `sendRawJSON({ type: 'permission_reply', id, reply: choiceId })`, then
    `usePermissionsStore.getState().markSending(id)` (as `Dashboard.tsx:260` does).
  - `toggleVoice` uses `useSharedSession`'s `sharedConnect` / `sharedDisconnect`.
  - `toggleMute` → `toggleMicMutedShared`.
  - `sessions` is `[]` when `settings.showYuriJobs` is false.

- [ ] **Step 1: Write the failing tests:**
  - A running opencode job → one `'working'` session with id `'job:j1'`.
  - A completed job ending 31 min before `now` → dropped; one ending 5 min before → `'done'`.
  - An approval with `job: {id:'j1'}` → session `job:j1` has `state 'asks'` and one pending
    request whose choices are `once / reject` (with no `always` when `r.always` is `[]`).
  - An approval without a job → session `'approval:<id>'`.
  - **Review Focus 4:** `toYuriSessions({jobs:[], tasks:[], approvals:[], now})` → `[]`;
    `headerLine('down', 'listening') === "Yuri's daemon isn't running"`.
- [ ] **Step 2:** `pnpm --filter @yuri/desktop-ui exec vitest run src/renderer/notch` → FAIL.
- [ ] **Step 3:** implement `host.ts`, `yuri-sessions.ts` and `useYuriNotchHost.ts`.
- [ ] **Step 4:** tests pass; `pnpm --filter @yuri/desktop-ui typecheck` passes.
- [ ] **Step 5: Checkpoint.**

### Task 7: Notch UI — folded, banner, open list, approval cards

**Files:**
- Create: `apps/desktop-ui/src/renderer/notch/notch-ui-state.ts` (pure reducer) and `notch-ui-state.test.ts`
- Create: `apps/desktop-ui/src/renderer/notch/NotchApp.tsx` (root: socket, wake-word host, host hook, layout, commands)
- Create: `apps/desktop-ui/src/renderer/notch/{Folded,Banner,OpenPanel,SessionRow,RequestCard,EarAvatar}.tsx`
- Create: `apps/desktop-ui/src/renderer/styles/notch.css` (imported by `NotchApp.tsx`)
- Modify: `apps/desktop-ui/src/renderer/App.tsx` (route `#/notch` → `<NotchApp />`; keep `#/mini`)

**Interfaces:**
- Consumes: `NotchHost` (Task 6); `groupSessions`, `stateCounts`, `bannerFor`, `BANNER_MS`
  (Task 2); `window.yuri.onNotchLayout / onNotchCommand / setNotchInteractive / focusNotch`
  (Task 5).
- Produces (`notch-ui-state.ts`):
  ```ts
  export type NotchView = 'folded' | 'open'
  export interface NotchUiState { view: NotchView; pointerInside: boolean; pending: 'open' | 'fold' | null; tab: 'sessions' | 'settings' }
  export type NotchUiEvent =
    | { type: 'pointer'; inside: boolean } | { type: 'timer' } | { type: 'command'; command: 'toggle' | 'open' | 'fold' }
    | { type: 'escape' } | { type: 'tab'; tab: NotchUiState['tab'] }
  export const OPEN_DELAY_MS = 150, FOLD_DELAY_MS = 400
  export function notchUiReducer(s: NotchUiState, e: NotchUiEvent): NotchUiState
  ```
  - The pointer entering while folded sets `pending: 'open'`. The pointer leaving while open
    sets `pending: 'fold'`. Re-entering clears a pending fold.
  - `timer` applies whatever is pending.
  - `command` acts at once and clears pending.
  - `escape` folds.
  - The `NotchApp` schedules the timer with `OPEN_DELAY_MS` / `FOLD_DELAY_MS` according to
    `pending`.

**Rendering rules (from the mockups, spec §6):**
- **Hit-testing.** Every visible surface (the folded strip, banner, open panel) carries
  `data-notch-hit`. A `mousemove` listener on `document` calls
  `setNotchInteractive(!!target.closest('[data-notch-hit]'))` only when the value changes,
  and dispatches `pointer` events.
- **Folded.** A black shape at the top centre:
  - width = `notchWidth + 2 × 70`, height = `notchHeight`, radius `0 0 14px 14px`
  - in pill mode, it is 150 px wide at `top: 4px`, radius `14px`
  - left ear: `EarAvatar` (static CSS orb / Mochi face, with a CSS-only pulse while
    `state ∈ {listening, speaking}`)
  - right ear: a coloured dot + count for each non-zero `stateCounts` key
    (asks=`--acc`, working=`--good`, idle=`--warn`, done=`--plan`, error=`--danger`)
  - with any `asks > 0`: the glow and an `N asks` pill instead of the dots
- **Banner.**
  - It fades in under the notch, at `top: notchHeight + 8px`, 400 px wide.
  - It is fed by `bannerFor(prev, next)` on every `sessions` change (a ref keeps `prev`) and
    shows the newest item. It respects `settings.alerts`: `'off'` → none, `'banner'` →
    auto-hide after `BANNER_MS` (paused while pointer is inside), `'card'` → no timeout.
  - × hides it without answering. Clicking it sends `command: 'open'`.
  - It is removed as soon as its request is no longer pending.
- **Open panel.** 640 px wide, radius `0 0 22px 22px`.
  - Header: `host.yuri.Avatar` at size `'header'` (the only animated canvas), the name, the
    `headerLine`, and the counts.
  - Rail with two tabs: Sessions and Settings. Recent and Usage arrive in Phase 3.
  - The list is `groupSessions` → group title + `SessionRow`s (two lines, as in mockup 3).
    Each pending request renders a `RequestCard` under its row: one button per choice
    (`primary` → `.b.pri`, ↩ answers the primary choice of the focused card) and the hint
    `🎙 or say "approve"`, shown only if `host.yuri` exists.
  - Clicking Yuri's avatar → `toggleVoice`.
  - ↑↓ move the selection across rows and request cards (the selected row gets `.sel`), ↩
    answers the selected card's primary choice, and Esc folds. ⌘F belongs to Recent
    (Phase 3).
  - Opening by command calls `focusNotch()`. Opening by hover never takes focus.
- **Wake word.** `NotchApp` calls `useWakeWordSync('host')`, `useWakeWord(...)` (as in
  `MiniYuriInterface.tsx:40-60`: chime, then open the notch instead of `showMiniWindow`,
  then `sharedConnect`) and `useEffect(subscribeMicMuted, [])`.
- **Reduce Motion.** Under `prefers-reduced-motion: reduce`, there are no fades or pulses;
  states change instantly.

- [ ] **Step 1: Write the failing reducer tests:**
  - folded + `pointer inside` → `pending 'open'`; then `timer` → `view 'open'`.
  - open + `pointer outside` → `pending 'fold'`; `pointer inside` again → `pending null`;
    `timer` → stays open.
  - `command toggle` on folded → open, and on open → folded, both with `pending null`.
  - `escape` on open → folded.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement the reducer, then the components and CSS.
- [ ] **Step 4:** `pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui build` → pass.
- [ ] **Step 5: Manual check in `pnpm dev`** with `enabled: true`. Compare against mockups 1–3 and 6:
  - Folded: the strip sits over the notch, clicks outside the strip reach the app beneath,
    and Activity Monitor shows the notch renderer near 0% CPU while folded and idle.
  - Hover opens it after a short delay, and leaving folds it. ⌥Space toggles it and focuses
    it, and Esc folds it.
  - Start an opencode job by voice or the dashboard: its row appears under "Yuri's jobs".
    When it hits a permission, the notch glows, the banner appears, the card answers it,
    and the dashboard's toast clears too.
  - Answering in the dashboard instead clears the notch card and banner.
  - Plug in or unplug an external display: the notch follows the built-in display, and on
    the external display alone it becomes the pill.
  - Saying "Hey Yuri" with voice off chimes, opens the notch and starts voice.
- [ ] **Step 6: Checkpoint.**

### Task 8: Settings — the notch's own tab, Yuri's master switch, first-run card

**Files:**
- Create: `apps/desktop-ui/src/renderer/notch/NotchSettingsView.tsx`
- Create: `apps/desktop-ui/src/renderer/notch/FirstRunCard.tsx`
- Modify: `apps/desktop-ui/src/renderer/components/views/SettingsView.tsx` (a new
  `<Section title="Notch">` after "Appearance")

**Interfaces:**
- Consumes: `NotchHost.settings` / `setSettings` (Task 6); `window.yuri.getNotchSettings`
  / `setNotchSettings` / `onNotchSettings` (Task 3); `Section`, `Switch` from `components/ui`.
- **The `NotchSettingsView` rows** (mockup 5, Phase 1 subset):
  - Live in the notch (`enabled`)
  - Show Yuri's jobs and routines (`showYuriJobs`)
  - Alerts: a three-way segmented control `Off · Banner · Card until handled` (`alerts`)
  - Shortcut: a text field holding an Electron accelerator. It saves on blur or Enter and
    shows `shortcutError` inline in `--danger`.
  - On screens without a notch (`pillWithoutNotch`)
  - Show over full-screen apps (`showOverFullScreen`)

  The "Watch my own sessions", voice-approval and hold-time rows are Phase 2. Do not
  render placeholders for them.
- **Yuri's Settings → "Notch" section:** one `Switch` for `enabled`, with the note "Yuri
  lives in the notch instead of the menu bar. Turning it off brings the tray back.", and a
  hint showing the current shortcut. It reads and writes through
  `window.yuri.getNotchSettings` / `setNotchSettings` and stays in sync through
  `onNotchSettings`.
- **`FirstRunCard`:**
  - Shown at the top of the open panel while `settings.setupDone === false`.
  - Content: "Yuri lives here now", the shortcut, the alert-style choice, and **Done**
    (sets `setupDone: true`).
  - The notch opens itself once on the first launch with `enabled` true and `setupDone`
    false (a `command: 'open'` from `NotchApp` on mount).

- [ ] **Step 1:** No new pure logic, so there's no failing test to write. Settings
  round-tripping is already covered by Tasks 1 and 3.
- [ ] **Step 2:** Implement the three pieces.
- [ ] **Step 3:** `pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui build` → pass.
- [ ] **Step 4: Manual check in `pnpm dev`:**
  - Turn "Notch" on in the dashboard's Settings: the tray disappears and the notch appears
    with the first-run card.
  - Press Done, then reopen: no card.
  - Change the shortcut to one that's taken (e.g. `Cmd+Space`): the inline error shows and
    the old shortcut still works.
  - Switch alerts to Off: an approval still glows the notch but shows no banner.
  - Turn "Live in the notch" off from inside the notch: the notch closes, and the tray and
    mini window return.
  - "Hey Yuri" still works with the tray.
  - The `~/.yuri/notch.json` contents match the toggles.
- [ ] **Step 5: Checkpoint.**

### Task 9: Whole-phase verification

**Files:** none new.

- [ ] **Step 1:** `pnpm build && pnpm typecheck && pnpm --filter @yuri/agent-watch test && pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/daemon test` → all pass (the daemon is unchanged; it's run to prove that).
- [ ] **Step 2: Packaged check** (CLAUDE.md §5).
  - `pnpm package`, then copy `Yuri.app` to `/Applications`.
  - Launch it from Finder with `enabled: true`.
  - The notch appears and nothing logs `Cannot find module '@yuri/agent-watch'` (it must be
    bundled into main by the Task 3 exclude).
- [ ] **Step 3:** Re-run the Task 7 and 8 manual checklists on the packaged app, plus a
  full-screen app (the notch is visible over it by default and hidden when
  `showOverFullScreen` is off).
- [ ] **Step 4: Checkpoint.** Report every command's output and each manual check as
  passed, or failed with what was seen. The maintainer commits.
