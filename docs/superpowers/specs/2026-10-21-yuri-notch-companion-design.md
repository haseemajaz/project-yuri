# Yuri companion in the notch — design

Date: 2026-10-21 · Status: approved in chat ("yes build all three").
Builds on the notch spec and the existing avatar work (`components/shell/{Avatar,Mochi,MochiPeachArt,Orb}.tsx`,
`lib/presence.ts`, `stores/appearance.ts`).

## Intent

From anywhere on the Mac the user can see that Yuri is listening — and the open notch feels
like a companion, not a dashboard header.

## The three pieces

1. **Listening cue (folded notch).** While a voice session is on, the folded notch shows a tiny
   breathing cue (the avatar's eyes / a soft pulsing dot). No extra space. Shown only while
   Yuri's main window is NOT focused. Voice off → the folded notch looks exactly as today.
2. **Mini companion bubble.** When the user speaks to Yuri (or she answers) and the main window
   is NOT focused, the notch grows into a small bubble (~90 px) under the notch: the avatar
   reacting live (listening → thinking → speaking) and one faded, truncated line of what she is
   saying (my call). It never takes focus. It folds back ~4 s after the conversation goes quiet
   (my call). Tapping the bubble opens the full notch panel.
3. **Header stage (open notch).** The open panel's header becomes a medium (~90 px) companion
   stage: the avatar the user chose in the app (Mochi / Peach / orb) at the left, name + one-line
   status beside her.
   - Reacts to **Yuri's state** (listening / thinking / speaking / idle), to **the user's agents**
     (a short happy bounce when a session finishes; perks up and glances toward the waiting card
     when an approval/question arrives; a focus pose while agents are working), and to **the
     user** (eyes follow the cursor across the notch, brightens when the notch opens, dozes
     after a few minutes of nothing happening).
   - **Tap = poke** (a playful reaction); **press-and-hold = talk** (start voice, or stop it if on).
   - The usage chips (Gemini quota, Claude) move to notch settings; the voice chip no longer
     shows a "/20" limit (the Live voice model has no 20/day cap).

## Constraints

- Reuse the existing avatar components and moods — no new character, no new deps.
- Calm motion: short reactions, nothing loops forever; all motion off under "Reduce motion".
- No new Gemini calls — everything is driven by events Yuri already has (voice state,
  transcriptions, agent sessions/requests).
- The bubble and cue never take keyboard focus (CLAUDE.md §8: keyboard never goes into an
  invisible / passive window).
- "Main window focused" comes from Electron main (focus/blur of the dashboard window), sent to
  the notch over IPC.
- Click-through stays: only the bubble/notch shape is interactive.
