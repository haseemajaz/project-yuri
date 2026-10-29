# Mac permissions + grouped Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Yuri shows and fixes the five macOS permissions she needs (Settings area, setup rows, moment-of-need card), her click/type/press tools stop faking success, and Settings becomes a sidebar with four areas.

**Architecture:** Main (Electron) reads permission status and opens System Settings panes; the renderer holds the statuses in a store, draws them, and relays them to the daemon. The daemon detects permission failures in tools and connector calls and raises a throttled `mac_permission_needed` card that every window draws.

**Tech Stack:** TypeScript, Electron 35 (`systemPreferences`), React 19 + zustand, vitest. Daemon = Node, esbuild.

**Spec:** `docs/superpowers/specs/2026-10-29-mac-permissions-and-settings-design.md` (read it first; this plan does not repeat its reasoning).

## Global Constraints

- **Do not commit, push or open PRs.** The maintainer commits. Leave changes in the working tree.
- Match the surrounding code: TypeScript strict, existing naming, comments explain *why*, no new libraries.
- No new Gemini (`generateContent`) calls anywhere.
- Permission kinds, exactly: `'microphone' | 'screen' | 'accessibility' | 'automation' | 'full_disk'`.
- Status values, exactly: `'granted' | 'missing' | 'unknown' | 'not_needed'`. Off macOS every kind is `not_needed`.
- Card throttle: one `mac_permission_needed` per kind per **10 minutes** (`600_000` ms), never while one for that kind is open.
- A new daemon→UI message needs a `useDaemonSocket.ts` case; a new UI→daemon message a `server.ts handleMessage` case (CLAUDE.md §4).
- After editing `packages/shared-types/src`, run `pnpm --filter @yuri/shared-types build` before typechecking the apps (they import its `dist`).
- Verify per package: `pnpm --filter <pkg> typecheck`, `pnpm --filter <pkg> test`, `pnpm --filter <pkg> build`. For desktop-ui the `typecheck` script is the right one (never `tsc --noEmit` on its root tsconfig).
- Copy (user-visible text) is fixed in the spec's tables; use it verbatim.

## Review Focus

1. **A status that is unknowable shown as known.** Automation never tested → `unknown` ("Checked on first use"), never `missing`; FDA probe file absent → `unknown`. Tests in Task 4.
2. **Chrome error when FDA is granted.** `DevToolsActivePort` error with `full_disk: 'granted'` (or unknown) must NOT raise the card and must pass the original text through. Test in Task 3.
3. **Duplicate cards across windows.** Two windows open, one "Not now" → both close; a second failure within 10 min raises nothing. Tests in Task 1.
4. **A thrown/returned AppleScript error reported as success.** `executeAppleScript` returns `"Error: …"` instead of throwing — every caller must check it. Tests in Task 2.
5. **Settings area key in a broken localStorage** (throws in private mode) → falls back to the first area, no crash. Test in Task 6.

---

### Task 1: Shared types + daemon permission core (pure)

**Files:**
- Create: `packages/shared-types/src/mac-permissions.ts`; export it from `packages/shared-types/src/index.ts`
- Create: `apps/daemon/src/mac-permissions/permission-errors.ts`, `apps/daemon/src/mac-permissions/notices.ts`
- Test: `apps/daemon/src/mac-permissions/permission-errors.test.ts`, `apps/daemon/src/mac-permissions/notices.test.ts`

**Interfaces:**
- Produces (shared-types):
  ```ts
  export type MacPermissionKind = 'microphone' | 'screen' | 'accessibility' | 'automation' | 'full_disk'
  export type MacPermissionStatus = 'granted' | 'missing' | 'unknown' | 'not_needed'
  export type MacPermissionStatuses = Record<MacPermissionKind, MacPermissionStatus>
  export interface MacPermissionNeed { kind: MacPermissionKind; reason: string; feature: string }
  ```
- Produces (daemon):
  - `classifyPermissionError(text: string): { kind: 'accessibility' } | { kind: 'automation'; app?: string } | null`
    — accessibility when text matches `/-1719|-25211|assistive access/i`; automation when `/-1743|not authori[sz]ed to send apple events/i`, `app` parsed from the first `application "X"` / `"X" got an error` / `Apple events to X.` in the text when present; else null. Accessibility wins if both match.
  - `isChromeDevToolsPortError(text: string): boolean` — `/DevToolsActivePort/`.
  - `class MacPermissionNotices` with `constructor(send: (msg: Record<string, unknown>) => void, now: () => number = Date.now)`:
    - `setStatuses(s: Partial<MacPermissionStatuses>): void` — stores; for every kind now `granted` that has an open card, closes it and sends `{type:'mac_permission_resolved', kind}`.
    - `status(kind): MacPermissionStatus` — `'unknown'` until told.
    - `raise(need: MacPermissionNeed): boolean` — sends `{type:'mac_permission_needed', ...need}` and returns true, unless that kind is open or was raised < 600 000 ms ago (then false).
    - `dismiss(kind): void` — closes and sends `{type:'mac_permission_resolved', kind}`; the 10-min window still runs from the raise.

- [ ] **Step 1: Write the failing tests** — `permission-errors.test.ts`: `"execution error: System Events got an error: osascript is not allowed assistive access. (-1719)"` → `{kind:'accessibility'}`; `"Not authorized to send Apple events to Safari. (-1743)"` → automation with `app: 'Safari'`; `"Could not find DevToolsActivePort for chrome at …"` → `classifyPermissionError` null and `isChromeDevToolsPortError` true; `"random failure"` → null. `notices.test.ts` (fake `now`, collect sent messages): raise twice → second false, one message; raise at t=0, dismiss, raise at t=599_999 → false, at t=600_000 → true; `setStatuses({accessibility:'granted'})` with an open accessibility card → one `mac_permission_resolved`; `status('screen')` before any set → `'unknown'`.
- [ ] **Step 2: Run** `pnpm --filter @yuri/daemon test -- mac-permissions` → FAIL (modules missing).
- [ ] **Step 3: Implement** the types, export, build shared-types, then the two daemon modules.
- [ ] **Step 4: Run** the same tests → PASS; `pnpm --filter @yuri/shared-types build && pnpm --filter @yuri/daemon typecheck` → clean.

### Task 2: Honest Mac-control tools + daemon triggers

**Files:**
- Modify: `apps/daemon/src/tools/keyboard.ts`, `apps/daemon/src/tools/mouse.ts`
- Modify: `apps/daemon/src/agents/tool-agent.ts` (handlers `type_text`, `press_key`, `click_at`, `move_mouse_to`, `execute_applescript`, `capture_screen`; new setter)
- Test: `apps/daemon/src/agents/mac-tools.test.ts` (new)

**Interfaces:**
- Consumes: Task 1 `MacPermissionNotices`, `classifyPermissionError`.
- Produces:
  - `typeText(text): string`, `pressKey(keyCode, modifiers?): string`, `clickAt(x, y): string` — return `executeAppleScript`'s output (which starts with `"Error: "` on failure) instead of `void`; no try/catch swallowing.
  - `moveTo(x, y): string` — returns `''` on success, `"Error: …"` on a thrown shell error.
  - `ToolAgent.setMacPermissions(n: MacPermissionNotices | null): void`.
- Behaviour:
  - Each of the four tools: output starting with `Error:` → `{success:false, error}`. If `classifyPermissionError(output)` is non-null, raise `{kind, reason, feature: <tool name>}` and make `error` the spoken text, e.g. accessibility: `"Mac Accessibility permission is off for Yuri, so I couldn't click. I've put a button on screen to fix it."` (verb per tool: click / type / press that key / move the mouse).
  - `move_mouse_to` additionally refuses up front (no attempt) when `notices.status('accessibility') === 'missing'` **and** `process.versions.electron` is defined (the packaged daemon runs on Electron's Node; dev runs on system Node).
  - `execute_applescript`: `Error:` output → `success:false`; automation classification raises `{kind:'automation', reason: \`Yuri isn't allowed to control ${app ?? 'that app'}.\`, feature:'execute_applescript'}`; accessibility likewise.
  - `capture_screen` failure: if `notices.status('screen') !== 'granted'` raise `{kind:'screen', reason:"So she can see what's on your screen.", feature:'capture_screen'}` and say so in the error.
  - Accessibility reason copy: `"Click, type and press keys for you."`.

- [ ] **Step 1: Write failing tests** — mock `../tools/applescript` (`vi.mock`) to return `"Error: … not allowed assistive access. (-1719)"`; `click_at` result has `success:false`, error contains `"Accessibility"`, and a fake notices got one `raise` with `kind:'accessibility'`. Same mock returning `"ok"` → `success:true`. `execute_applescript` with `-1743 … Safari` → raise kind `automation`, reason mentions `Safari`. Without `setMacPermissions` nothing throws.
- [ ] **Step 2: Run** `pnpm --filter @yuri/daemon test -- mac-tools` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; `pnpm --filter @yuri/daemon typecheck` clean.

### Task 3: Daemon wiring — messages, hub (Chrome), iTerm

**Files:**
- Modify: `apps/daemon/src/server.ts` (create notices, inbound messages, wire tool agent + hub + action broker)
- Modify: `apps/daemon/src/connectors/hub.ts` (`HubDeps` + `callTool`)
- Modify: `apps/daemon/src/notch/actions.ts` (`ActionBrokerDeps` + every `fail('denied', DENIED_MSG)`)
- Modify: `apps/daemon/src/mac-permissions/notices.ts` (add `chromeFailureText`)
- Test: extend the existing hub test file (or new `connectors/hub-permission.test.ts`), extend `notch/actions.test.ts`, extend `mac-permissions/notices.test.ts`

**Interfaces:**
- Consumes: Task 1, Task 2 `setMacPermissions`.
- Produces:
  - `HubDeps.onToolFailure?(connectorId: string, text: string): string | void` — called in `callTool` when the result is not ok; a returned string REPLACES the result text. Errors inside it are swallowed (like `recordCall`).
  - `ActionBrokerDeps.onAutomationDenied?(app: 'iTerm'): void` — called wherever the broker returns `fail('denied', DENIED_MSG)`.
  - `chromeFailureText(text: string, notices: MacPermissionNotices): string | undefined` — when `isChromeDevToolsPortError(text) && notices.status('full_disk') === 'missing'`: raise `{kind:'full_disk', reason:"To control your Chrome tab I need to read Chrome's debugging file. Turn on Yuri in Full Disk Access, then I'll try again.", feature:'chrome-devtools'}` and return `text + " Full Disk Access is off for Yuri; I've put a button on screen to fix it."`; otherwise undefined.
  - server inbound: `mac_permissions_state` `{statuses}` → `notices.setStatuses` (keep only known kinds/values); `mac_permission_dismiss` `{kind}` → `notices.dismiss`; `mac_permission_raise` `{kind, reason, feature}` → `notices.raise` (validate `kind` is one of the five, strings capped at 300 chars; ignore otherwise).
  - server sets `onToolFailure: (_id, text) => chromeFailureText(text, notices)` and `onAutomationDenied: () => notices.raise({kind:'automation', reason:"Yuri isn't allowed to control iTerm.", feature:'iterm'})`, and `toolAgent.setMacPermissions(notices)`.
- Notices are created with the server's `broadcast`. Not added to the join snapshot.

- [ ] **Step 1: Failing tests** — hub: a fake runtime whose `callTool` rejects with `Could not find DevToolsActivePort…`; with `onToolFailure` returning `"X"` the result text is `"X"`; returning undefined keeps the original text; throwing still returns. actions: a `writeText` returning `'denied'` calls `onAutomationDenied` once with `'iTerm'`. notices: `chromeFailureText` with FDA `granted` → undefined, `unknown` → undefined, `missing` → suffixed text and one raise.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm --filter @yuri/daemon test && pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon build` → all pass.

### Task 4: Electron main — read, test, open

**Files:**
- Create: `apps/desktop-ui/src/main/mac-permissions.ts` (Electron + fs side), `apps/desktop-ui/src/main/mac-permissions-logic.ts` (pure)
- Modify: `apps/desktop-ui/src/main/index.ts` (IPC), `apps/desktop-ui/src/preload/index.ts`, and the renderer's type declaration for `window.yuri` (find where `openPrivacySettings` is typed)
- Test: `apps/desktop-ui/src/main/mac-permissions-logic.test.ts`

**Interfaces:**
- Consumes: shared-types from Task 1.
- Produces (pure, `mac-permissions-logic.ts`):
  - `type AutomationTargets = { systemEvents: MacPermissionStatus; iterm: MacPermissionStatus }` (also export from shared-types so the renderer can use it)
  - `mediaToStatus(s: string): MacPermissionStatus` — `granted`→granted; `denied|restricted|not-determined`→missing; anything else→unknown.
  - `fdaFromProbe(err: { code?: string } | null): MacPermissionStatus` — null→granted; `EPERM|EACCES`→missing; `ENOENT`→unknown; other→unknown.
  - `automationFromTargets(t: AutomationTargets): MacPermissionStatus` — any `missing`→missing; all non-`not_needed` targets `granted`→granted; all `not_needed`→not_needed; else unknown.
  - `automationFromOsa(code: number | null, stderr: string): MacPermissionStatus` — 0→granted; stderr `/-1743|not authori[sz]ed/i`→missing; else unknown.
  - `PANES: Record<MacPermissionKind, string>` — `Privacy_Microphone`, `Privacy_ScreenCapture`, `Privacy_Accessibility`, `Privacy_Automation`, `Privacy_AllFiles`.
- Produces (Electron side + IPC):
  - `readMacPermissions(): Promise<{ statuses: MacPermissionStatuses; automation: AutomationTargets }>` — mic/screen via `getMediaAccessStatus`; accessibility via `isTrustedAccessibilityClient(false)`; full_disk via `fs.promises.open(<home>/Library/Application Support/com.apple.TCC/TCC.db, 'r')` then close; automation from `~/.yuri/mac-permissions.json` (`{automation: AutomationTargets}`, written 0600; missing file → both `unknown`; iTerm `not_needed` when `/Applications/iTerm.app` is absent). Off darwin all `not_needed`.
  - `testAutomation(): Promise<AutomationTargets>` — `/usr/bin/osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'` and (if iTerm installed) `/usr/bin/osascript -e 'tell application "iTerm" to get version'`, `execFile` with 10 s timeout, mapped by `automationFromOsa`, saved to the JSON file.
  - IPC `mac-permissions` → `readMacPermissions()`; `mac-permissions-test-automation` → `testAutomation()`; `open-privacy-settings` widened to `MacPermissionKind`: microphone while `not-determined` → `askForMediaAccess('microphone')` first and return without opening the pane if granted; accessibility → `isTrustedAccessibilityClient(true)` first; then open `x-apple.systempreferences:com.apple.preference.security?${PANES[kind]}`. Validate `kind` against `PANES` (refuse anything else).
  - preload: `getMacPermissions()`, `testAutomation()`, `openPrivacySettings(kind: MacPermissionKind)`; keep `getMediaPermission`/`requestMicrophone` (setup uses them).

- [ ] **Step 1: Failing tests** for every pure function, including: `fdaFromProbe({code:'ENOENT'})` → `'unknown'`; `fdaFromProbe({code:'EPERM'})` → `'missing'`; `automationFromTargets({systemEvents:'granted', iterm:'not_needed'})` → `'granted'`; `({systemEvents:'unknown', iterm:'granted'})` → `'unknown'`; `automationFromOsa(1, 'execution error: Not authorized to send Apple events to System Events. (-1743)')` → `'missing'`; `automationFromOsa(1, 'timeout')` → `'unknown'`; `mediaToStatus('not-determined')` → `'missing'`.
- [ ] **Step 2: Run** `pnpm --filter @yuri/desktop-ui test -- mac-permissions` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS; `pnpm --filter @yuri/desktop-ui typecheck` clean.

### Task 5: Renderer store, relay, card

**Files:**
- Create: `apps/desktop-ui/src/renderer/lib/mac-permissions.ts` (pure), `apps/desktop-ui/src/renderer/stores/macPermissions.ts`, `apps/desktop-ui/src/renderer/hooks/useMacPermissions.ts`, `apps/desktop-ui/src/renderer/components/MacPermissionCard.tsx`
- Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts` (two cases), `apps/desktop-ui/src/renderer/components/Dashboard.tsx` (mount hook + card next to `ApprovalToasts`), `apps/desktop-ui/src/renderer/hooks/useScreenShare.ts` (Start Seeing failure → raise)
- Test: `apps/desktop-ui/src/renderer/lib/mac-permissions.test.ts`

**Interfaces:**
- Consumes: Task 4 bridge; Task 3 messages.
- Produces:
  - `PERMISSION_ROWS: Array<{ kind: MacPermissionKind; group: 'needed' | 'control' | 'optional'; title: string; reason: string }>` in this order — Microphone/"So she can hear you." (needed), Screen Recording/"So she can see what's on your screen." (needed), Accessibility/"Click, type and press keys for you." (control), Automation/"Control System Events and iTerm." (control), Full Disk Access/"Only needed to control your own Chrome." (optional).
  - `GROUP_TITLES = { needed: 'Needed', control: 'For controlling your Mac', optional: 'Optional' }`.
  - `missingBadgeCount(s: MacPermissionStatuses | null): number` — counts `missing` in groups `needed` and `control` only; null → 0.
  - `STATUS_LABEL: Record<MacPermissionStatus, string>` — `Granted` / `Missing` / `Checked on first use` / `Not needed on this system`.
  - `CARD_TITLE: Record<MacPermissionKind, string>` — `microphone: 'Microphone is off'`, `screen: 'Screen Recording is off'`, `accessibility: 'Accessibility is off'`, `automation: 'Automation is off'`, `full_disk: 'Full Disk Access is off'`.
  - store `useMacPermissionsStore`: `{ statuses: MacPermissionStatuses | null; automation: AutomationTargets | null; needs: MacPermissionNeed[]; setRead(r): void; open(n): void; close(kind): void }` — `open` replaces an existing need of the same kind.
  - `useMacPermissions(): { refresh(): Promise<void>; testAutomation(): Promise<void> }` — mounted in `Dashboard` (and in the tray window root if it is a separate component tree — check `MiniYuriInterface.tsx`): reads on mount, on window `focus`, and when `connection.link` becomes `up`; after every read sends `{type:'mac_permissions_state', statuses}` via `sendRawJSON`; no-ops without the bridge.
  - socket: `mac_permission_needed` → `open`, `mac_permission_resolved` → `close`.
  - card: small header "Yuri · needs a permission", `CARD_TITLE[kind]`, `reason`, buttons **Open System Settings** (`openPrivacySettings(kind)`) and **Not now** (`sendRawJSON({type:'mac_permission_dismiss', kind})`). One card per need, stacked. Style from existing tokens (follow the approval toast CSS).
  - `useScreenShare`: when `getDisplayMedia` rejects with `NotAllowedError` send `{type:'mac_permission_raise', kind:'screen', reason:"So she can see what's on your screen.", feature:'start_seeing'}`.

- [ ] **Step 1: Failing tests** for `missingBadgeCount` (full_disk missing alone → 0; accessibility + screen missing → 2; unknown not counted; null → 0) and that `PERMISSION_ROWS` kinds are exactly the five in order.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS; typecheck clean.

### Task 6: Settings sidebar (layout B) + Permissions area

**Files:**
- Create: `apps/desktop-ui/src/renderer/lib/settings-areas.ts` (pure), `apps/desktop-ui/src/renderer/components/views/SettingsNav.tsx`, `apps/desktop-ui/src/renderer/components/views/PermissionsSettings.tsx` (exports `PermissionsSettings` and `PermissionRow`)
- Modify: `apps/desktop-ui/src/renderer/components/views/SettingsView.tsx` (split sections across areas, remove the "MCP servers" section), styles in the existing view CSS under `renderer/styles/`
- Test: `apps/desktop-ui/src/renderer/lib/settings-areas.test.ts`

**Interfaces:**
- Consumes: Task 5 rows/labels/store/hook.
- Produces:
  - `type SettingsArea = 'voice' | 'brain' | 'permissions' | 'appearance'`
  - `SETTINGS_AREAS: Array<{ id: SettingsArea; title: string; sections: Array<{ id: string; title: string }> }>` — titles "Voice & listening", "Brain & memory", "Permissions", "Appearance & advanced"; sections: voice = Her voice, Wake word, How she knows you're talking to her, Microphone pipeline; brain = Her brain, Project directories, Memory vault; permissions = Needed, For controlling your Mac, Optional; appearance = Appearance, Notch, Advanced (+ Last problem only rendered when present, not listed in the nav).
  - `loadArea(storage?: Pick<Storage,'getItem'>): SettingsArea` / `saveArea(a: SettingsArea, storage?: Pick<Storage,'setItem'>): void` — key `yuri_settings_area`, every access in try/catch, unknown or failing → `'voice'`; default storage `window.localStorage` (guarded).
  - `PermissionRow({ kind, status, onFix, onTest?, automation? })` — title, reason, status pill (`STATUS_LABEL`), **Fix** when `missing`, **Test** for automation (shows per-target state when `automation` is given: "System Events: …", "iTerm: …", iTerm hidden when `not_needed`); nothing for granted/not_needed.
  - Sidebar: the open area lists its sections as sub-items; clicking a sub-item scrolls to that section (stable `id` on each Section wrapper + `scrollIntoView`). Permissions item shows `missingBadgeCount` when > 0. Only the open area's sections render. Header "Everything here saves as you change it." stays.
  - Permissions area: intro note "Yuri can't grant these herself — Fix opens the right page in System Settings."; three groups; in dev builds (`import.meta.env.DEV`) one muted line: "In development macOS judges the terminal or Electron, not Yuri.app."

- [ ] **Step 1: Failing tests** — `loadArea` with a storage whose `getItem` throws → `'voice'`; with `'permissions'` → `'permissions'`; with `'bogus'` → `'voice'`; `saveArea` with a throwing `setItem` does not throw; `SETTINGS_AREAS` has 4 areas and no section titled "MCP servers".
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS; `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui build` clean.

### Task 7: Setup gate rows

**Files:**
- Modify: `apps/desktop-ui/src/renderer/components/setup/SetupGate.tsx`

**Interfaces:**
- Consumes: Task 5 hook/store, Task 6 `PermissionRow`.
- Produces: in the existing "Optional — you can do these any time" section, replace the "Let her see your screen" step with a "Let her see and control your Mac" step listing `PermissionRow`s for **screen**, **accessibility**, **automation** (Fix/Test as in Settings). Full Disk Access is not shown. Nothing here affects `isReady`. The existing focus re-check also refreshes these.

- [ ] **Step 1:** Implement (UI only; logic is covered by Tasks 5–6 tests).
- [ ] **Step 2: Run** `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui build` → all pass.

### Task 8: Final verification

- [ ] `pnpm --filter @yuri/shared-types build && pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon test && pnpm --filter @yuri/daemon build`
- [ ] `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui build`
- [ ] Manual (packaged app from `/Applications`, user-run): Settings shows four areas; Permissions rows match System Settings; Fix opens each pane; with Full Disk Access off, asking Yuri to list Chrome pages raises the card once.
