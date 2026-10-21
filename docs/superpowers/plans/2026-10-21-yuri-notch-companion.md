# Notch Companion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Listening cue on the folded notch, a mini companion bubble while talking (main window unfocused), and a companion header stage in the open notch.
**Spec:** `docs/superpowers/specs/2026-10-21-yuri-notch-companion-design.md` (approved).
**Tech:** Electron + React 19, TypeScript, vitest 3.2.6. No new deps. No new Gemini calls.

## Global Constraints
- No commits by implementers. Reuse `components/shell/{Avatar,Mochi,MochiPeachArt,Orb}.tsx`, `lib/presence.ts`, `stores/appearance.ts` (the avatar the user picked).
- Bubble/cue never take focus; click-through intact (only the shape/bubble is interactive).
- Bubble linger after quiet: **4000 ms**. Doze after **3 min** with no voice/agent/user activity. Hold-to-talk threshold **450 ms**; tap = poke.
- Reduce motion → no animation (static poses). Nothing loops forever except the subtle listening breath (stops under reduce motion).
- Usage chips move to notch settings; the voice chip shows no "/20".

## Review Focus
1. Main window focused → never a cue or bubble (even mid-conversation); focus regained mid-bubble → bubble folds.
2. Typing in another app while the bubble opens → keystrokes never go to the notch.
3. Voice turned off mid-bubble → bubble folds, cue disappears.
4. Rapid speak / quiet / speak → bubble stays open (linger timer resets), no flicker.
5. Hold-to-talk vs tap vs drag on the folded notch → each gesture does exactly one thing (drag threshold 4 px wins over hold).

### Task 1: State model + main-window focus signal
**Files:** `apps/desktop-ui/src/renderer/notch/companion-state.ts` (+test); `notch/notch-ui-state.ts` (+test: new view `'companion'`); `apps/desktop-ui/src/main/{index,notch-window}.ts` + preload (`main-window-focus` IPC: dashboard focus/blur → notch); notch host gets `mainFocused`.
- Pure: `companionView({voiceOn, mainFocused, convo: 'idle'|'user'|'thinking'|'speaking', quietSince, now, notchOpen}) → 'none'|'cue'|'bubble'` (bubble while convo≠idle or now−quietSince<4000; never when mainFocused or notchOpen); `companionMood({yuri, agents events, idleMs, poke}) → mood` mapped onto the avatar's existing moods; `classifyPress(dxy, ms)` → 'drag'|'hold'|'tap'.
- Conversation signal from the notch's own socket: `user_transcription` / utterance → 'user', daemon state thinking/speaking, quiet when listening/idle.
- [ ] Failing tests (incl. Review Focus 1, 3, 4, 5 as pure cases) → implement → desktop-ui test/typecheck.

### Task 2: UI — cue, bubble, header stage, settings chips
**Files:** `notch/NotchViews.tsx` (cue on the folded shape; bubble view sized ~90 px; no focus), `notch/NotchApp.tsx` (wire companionView; bubble tap → open; the window's interactive region covers the bubble), new `notch/CompanionStage.tsx` (header: avatar via Avatar/presence with mood + gaze-follow + poke/hold-to-talk + name/status), `notch/NotchSettingsView.tsx` (usage chips section moved here; voice chip without /20 — fix in `recent.ts usageStripModel`), `styles/notch.css` (+ reduce-motion), tests for any new pure helper.
- [ ] Failing tests for helpers (voice chip limit, hold-to-talk wiring model) → implement → desktop-ui test/typecheck/build.

### Task 3: Verification
- [ ] Full typecheck/tests/build; add TESTING section F (cue, bubble while another app is focused, folds after 4 s, never with main window focused, header reactions, poke, hold-to-talk, usage chips in settings).
