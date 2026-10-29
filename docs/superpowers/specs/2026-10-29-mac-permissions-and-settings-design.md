# Mac permissions in Yuri + a grouped Settings page — design

Date: 2026-10-29. Status: draft for approval.

## Why

On 2026-10-29 the user asked Yuri to click a login button in their own Chrome. It failed with
`Could not find DevToolsActivePort`, which really meant "macOS won't let Yuri read Chrome's data
folder" (Full Disk Access). Finding that out took a debugging session. Yuri needs several macOS
permissions to do her job, and today she only checks two (Microphone, Screen Recording) and only at
setup. Clicks and typing fail silently: `clickAt`, `typeText` and `pressKey` swallow their errors
and the voice tools report success anyway.

The user wants one place in Yuri to see and fix every permission she needs, and a moment-of-need card
when she hits one that is missing. Separately, the Settings page has grown into one long, cluttered
scroll and should be grouped.

These are two pieces of one change: the Permissions area is one of the new Settings areas.

## Goals

1. **A Permissions area in Settings** listing five macOS permissions with a live status and a way to
   fix each one.
2. **One optional setup step** for the non-blocking permissions, after the existing microphone step.
3. **A "needs a permission" card** when a feature fails because a permission is missing, with a button
   that opens the exact System Settings pane. She also says so in her spoken reply.
4. **Settings regrouped** into a sidebar with four areas and sub-items (layout B, below).
5. **Honest failures:** click, type and press-key tools stop reporting success when macOS blocked them.

## Non-goals

- Yuri cannot grant permissions herself: macOS doesn't allow it. She checks status and opens the pane.
- No Windows or Linux work. Off macOS the Permissions area shows "Not needed on this system".
- No new settings, and no change to what any existing setting does. The regroup only moves sections.
- No fix for the opencode brain's own `chrome-devtools-mcp@latest` (in the user's `~/.config/opencode`).

## Anti-goals (a failure even if it works)

- **Nagging.** Full Disk Access is never pushed at setup and never raised unprompted. The card appears
  only when a feature the user asked for actually failed. Each permission raises at most one card per
  10 minutes.
- **A row that lies.** If a status can't be known, the row says so ("Checked on first use"). It must not
  show Granted or Missing as a guess.
- **Triggering prompts out of the blue.** Checks that could raise a macOS prompt (Automation) run only
  when the user presses Test or uses the feature.
- **New Gemini calls.** None (CLAUDE.md §6).

## The five permissions

| Permission | Group | Why Yuri needs it (row text) | How status is read |
|---|---|---|---|
| Microphone | Needed | So she can hear you. | `systemPreferences.getMediaAccessStatus('microphone')` (exists today) |
| Screen Recording | Needed | So she can see what's on your screen. | `getMediaAccessStatus('screen')` (exists today) |
| Accessibility | For controlling your Mac | Click, type and press keys for you. | `systemPreferences.isTrustedAccessibilityClient(false)` (never prompts) |
| Automation | For controlling your Mac | Control System Events and iTerm. | No silent check exists. Status comes from the last real use or a Test. |
| Full Disk Access | Optional | Only needed to control your own Chrome. | Probe: try to read a file macOS protects. Unreadable → Missing. |

Status values: `granted`, `missing`, `unknown` (shown as "Checked on first use"), `not_needed` (off
macOS).

**Automation** has two targets, System Events and iTerm. One row shows both target names, each with its
own state (iTerm only if it's installed). **Test** runs a harmless AppleScript per target (System Events:
the name of the frontmost process; iTerm: its version). That may show macOS's own prompt the first time,
which is expected because the user pressed it. Error `-1743` ("not authorized to send Apple events")
means Missing. The last known result is remembered across restarts, and real uses update it.

**Full Disk Access probe:** read a file that only Full Disk Access unlocks and that exists on every Mac.
`~/Library/Application Support/com.apple.TCC/TCC.db` is the usual candidate; the builder confirms which
file is reliable on macOS 27. `EPERM` → Missing, readable → Granted, file absent → `unknown`. The probe
runs in the **main** process. The daemon is a child of Yuri.app, so macOS answers it the same way. In dev
the answer belongs to the terminal or Electron binary, not Yuri.app; the row's note says so in dev builds.

**Fix** opens the pane: `x-apple.systempreferences:com.apple.preference.security?<pane>` with
`Privacy_Microphone`, `Privacy_ScreenCapture`, `Privacy_Accessibility`, `Privacy_Automation`,
`Privacy_AllFiles`. Extend the existing `open-privacy-settings` IPC to the new kinds. For Accessibility,
Fix first calls `isTrustedAccessibilityClient(true)`, which makes macOS add Yuri to the list, then opens
the pane. The Microphone row keeps today's ask-first behaviour (`askForMediaAccess` while still
undetermined).

**Re-check:** every status is read again when any Yuri window regains focus, and when the Permissions
area opens. Automation is not re-tested on focus; its remembered state stays.

## Where it shows

### Settings → Permissions (layout B)

Three groups in this order: **Needed**, **For controlling your Mac**, **Optional**. Each row has the name,
the one-line reason, a status pill, and a button: **Fix** when Missing; **Test** for Automation; nothing
when Granted. A short note above the list explains that Yuri can't grant these herself and that Fix
opens System Settings. The sidebar's Permissions item shows a badge with the number of Missing rows in
Needed and For controlling your Mac. Full Disk Access never counts toward the badge.

### First-run setup

`SetupGate` keeps its two blocking steps (Gemini key, microphone). After the microphone step comes **one
optional step** listing Screen Recording, Accessibility and Automation with the same rows and buttons,
plus **Skip** / **Continue**. Full Disk Access is not shown. The step never blocks readiness, and it is
shown once: after Skip or Continue it doesn't come back (remembered).

### The card at the moment of need

When a feature fails because of a permission, the daemon sends a new message to the UI,
**`mac_permission_needed`** `{kind, reason, feature}` (broadcast, so every window can draw it). The
renderer shows a card like the mockup: "Yuri · needs a permission", a title ("Full Disk Access is off"),
the reason in plain words, and **Open System Settings** / **Not now**. Open System Settings goes through
the same IPC as Fix. After the user comes back and focus returns, the card closes by itself if the
status is now Granted.

Her spoken line needs no new model call. The failing tool's result text says what's missing ("Mac
Accessibility permission is off for Yuri, so I couldn't click. I've put a button on screen to fix it."),
and the voice model reads it out.

Per CLAUDE.md §4 the new message is handled on both sides: daemon emit, and a `useDaemonSocket` case.
Not in the join snapshot: a stale card after a reconnect isn't useful.

### Triggers (all four chosen by the user)

| Feature | Permission | How the failure is detected |
|---|---|---|
| `click_at`, `type_text`, `press_key` | Accessibility | **Try, then read the error.** Stop swallowing errors in `tools/mouse.ts` and `tools/keyboard.ts`. An AppleScript "not allowed assistive access" error (`-1719` / `-25211`, matched on code and text) fails the tool and raises the card. The pushed status is never used to refuse these, because it can be stale and in dev it describes Electron, not the terminal. *(my call)* |
| `move_mouse_to` | Accessibility | `CGEventPost` fails silently without permission, so this one alone is refused when the latest pushed Accessibility status is `missing` **and** the daemon runs inside the packaged app. In dev it always tries. *(my call)* |
| `execute_applescript`, iTerm sends/launches (`notch/` reach, `packages/agent-watch` `iterm.ts`) | Automation | AppleScript error `-1743` raises an Automation card naming the target app, whatever the app. The remembered row state is updated only for System Events and iTerm, the two the row shows. "Not allowed assistive access" from System Events maps to Accessibility instead. *(my call)* |
| Chrome connector | Full Disk Access | Detected in the **hub**, so it covers every consumer (voice, brain jobs, thinks): any connector tool error whose text contains `DevToolsActivePort`, while Full Disk Access is currently `missing`. It is matched on the error text, not on a connector id, because the connector is a user-added custom one. If FDA is Granted, the original error passes through unchanged: the cause is then remote debugging being off, and the card would mislead. *(my call)* |
| Screen | Screen Recording | No turn inspection (that would need a model call). Two triggers: the `capture_screen` tool failing, or no image, while the pushed Screen status is not granted; and the renderer's Start Seeing (`getDisplayMedia`) failing or being refused. The renderer raises the latter itself through the same card component. *(my call)* |

**Throttle and dismissal live in the daemon** *(my call)*. The daemon sends `mac_permission_needed` at
most once per permission kind per 10 minutes, and never while a card for that kind is already open. **Not
now** in any window sends `mac_permission_dismiss` `{kind}` to the daemon. The daemon broadcasts
`mac_permission_resolved` `{kind}`, and every window closes its card. A `granted` status relayed for that
kind also resolves it. Start Seeing failures are renderer-side, so the renderer asks the daemon to raise
that card (`mac_permission_raise` `{kind:'screen'}`); the same throttle applies.

The daemon can't call Electron APIs, so it needs the statuses from main through the renderer. Proposed
shape: the renderer sends **`mac_permissions_state`** `{statuses}` to the daemon whenever it reads them
(on connect, on focus). The daemon keeps the latest copy. The builder may choose a different route if
it is simpler; the daemon must not shell out to guess these itself.

## Settings regroup (layout B)

The Settings view becomes a left sidebar and a content pane. The sidebar lists four areas. The open area
expands to show its sections as sub-items, and clicking one scrolls to that section. Only the open area's
sections are rendered in the content pane. Settings reopens on the last area used (per window,
`localStorage`, wrapped in try/catch like `yuri_avatar`).

| Area | Sections (existing, unchanged inside) |
|---|---|
| **Voice & listening** | Her voice · Wake word · How she knows you're talking to her (engagement gate, recognise speakers, remember what isn't for her) · Microphone pipeline |
| **Brain & memory** | Her brain (incl. Smart model choice) · Project directories · Memory vault |
| **Permissions** | Needed · For controlling your Mac · Optional (new) |
| **Appearance & advanced** | Appearance · Notch · Advanced · Last problem |

The **MCP servers** section (today only a note pointing to Integrations) is **removed**. The header line
"Everything here saves as you change it." stays. "Last problem" appears only when there is one, as today.

Styling uses the existing design-system tokens in `renderer/styles/*.css`; no new colours. The badge
reuses an existing warning tone. Mockups for reference: `.superpowers/brainstorm/…/settings-layout.html`
(option B, and the card).

## Constraints

- Verify before done: `typecheck` → `test` → `build` for `desktop-ui` and `daemon` (desktop-ui's
  `typecheck` script, not `tsc --noEmit` on the solution tsconfig).
- Pure logic gets vitest tests next to it: status mapping, error → permission mapping (including the
  `DevToolsActivePort` + FDA-granted case), badge count, card throttle.
- A manual check in the packaged app is needed for the real TCC behaviour, run from `/Applications` (CLAUDE.md §5).
- Don't commit unless asked.

## Decided by the user

Location (Settings area + setup), all five permissions, the card with a Fix button, sidebar layout B,
FDA optional with an explanation, re-check on focus, the four areas, MCP stub removed, all four triggers,
and one optional setup step.

## My calls (check these)

- Group names (Needed / For controlling your Mac / Optional) and the row wording.
- FDA excluded from the badge and from setup; Automation tested only on demand.
- One card per permission per 10 minutes; the card is not replayed on reconnect.
- The renderer relays statuses to the daemon via `mac_permissions_state`.
- The setup step is shown once and remembered.
- Settings remembers the last area per window.
- Triggers try first and read the error, rather than refusing on the relayed status (except
  `move_mouse_to` in the packaged app).
- The Chrome check sits in the hub, covers every consumer, and matches on the error text.
- Screen triggers are the screenshot tool and Start Seeing failing; no inspection of what the turn is about.
- Automation cards name any app; the row tracks only System Events and iTerm.
- The throttle and Not now are daemon-side and shared by every window.

## Left to the builder

Component split, file names, exact probe file for FDA, where the "setup step seen" flag is stored, the
cache time for the Accessibility pre-check, and how the sidebar scroll-to-section is done.
