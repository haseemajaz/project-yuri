# AGI loops — market + research scan (2026-11-02)

What the big products and the open-source agents do for ambient awareness, proactive help
and self-improvement; what the research says about it; and what is realistic for Yuri
(free Gemini tier, local SQLite, one maintainer). Companion to
`2026-11-02-agi-loops-design.md` and the plan `../plans/2026-11-02-agi-loops.md`.

Dates in sources are inconsistent; status lines below are "as reported", not verified.

---

## 1. Ambient awareness — who does what

| Product | Mechanism | Lesson for Yuri |
|---|---|---|
| **Windows Recall** (Copilot+ PCs) | Periodic screenshots → local OCR + embeddings → searchable timeline. Opt-in since the 2024 backlash; filtering still leaks passwords/cards; Microsoft "rethinking" it in 2026. | Screenshots-as-history is the privacy failure mode. Yuri's "hash + one line, frame discarded" is the right side of this line. Never store frames; never OCR into a searchable blob. |
| **Copilot Vision** | Looks at the screen **only when asked**, keeps no history. Copilot's planned proactive "suggestions in notifications" were **cancelled** (Mar 2026). | Even Microsoft could not make unprompted screen suggestions land. Proactive must be rare and high-signal. |
| **Apple Siri AI** (Jun/Sep 2026) | Personal context from on-device index (Mail, Messages, Calendar, Notes, Spotlight-integrated apps) + **onscreen awareness via App Intents entity APIs** (apps declare what is on screen) + app actions. Not screenshots. | Structured signals beat pixels: the app/window-title poll is the cheap version of Apple's entity API. Prefer accessibility/structured sources over vision calls. |
| **Google Gemini "Proactive Assistance"** (Pixel 11, leaked Apr 2026) / **Gemini Intelligence** (May 2026) | Reads screen, notifications and chosen apps **on-device**; offers help before asked; multi-step actions **with user confirmation**. Successor to Magic Cue. | Confirm-before-act is universal. Matches the spec's "Do it starts a normal gated job". |
| **Rewind** (dead Dec 2025) / **Limitless** (pivoted to pendant, bought by Meta) | Always-on screen+audio recording, local, searchable. | The always-on-recording category did not survive commercially; cost/privacy/value ratio was wrong. |
| **Screenpipe** (source-available, alive) | 0.5–1 fps capture, **accessibility text first, OCR fallback**, SQLite + MP4, ~20–30 GB/month. LLMs run only on the consumer side ("pipes" on cron), **never per frame**. | Architecture confirmation: cheap deterministic capture, model calls only at read/decision time. Yuri's per-frame Gemini call is the one thing that runs against this grain. |
| **OpenClaw** | Resident gateway daemon + **heartbeat** (every 30–60 min the agent wakes, reads `HEARTBEAT.md`, decides if anything needs doing; ~2–5k tokens/run in isolated session). Native macOS app, wake word. | A scheduled "glance" beats event-driven firehose for a quota-bound brain. Yuri already has the routine runner — a heartbeat is one routine. |
| **ChatGPT Pulse** (Pro, Sep 2025) | **Overnight** synthesis of memory + chat history + Gmail/Calendar into 5–10 morning cards; thumbs up/down + "tell it in chat" as the only feedback; feedback history viewable/deletable. | Proactivity batched to one predictable moment, with explicit feedback. Yuri's morning routine + lessons is this shape. |

**Take-aways**
1. Nobody successful stores frames or summarizes every screen with a model. Capture is structured/accessibility-first and cheap; the model is applied lazily at read or decision time.
2. Unprompted suggestions are rare everywhere (cancelled at Microsoft; confirmation-gated at Google; batched to a morning card at OpenAI). Daily budgets of ~3 are in line with the field, if anything generous.
3. On-device/local is the selling point of every 2026 launch; Yuri's local SQLite story is a feature, keep it.

---

## 2. Proactive help — what the research says

- **Mixed-initiative (Horvitz)**: act only when expected utility of acting exceeds the cost of interruption; defer when uncertain. Still the reference model.
- **"Assistance or Disruption?" (CHI 2025, arXiv 2502.18658)** — proactive programming help: interventions land at **task boundaries or low-workload moments**; proactive-with-context-cues beat plain proactive; unsolicited mid-flow help is rated disruptive.
- **Interruption-budget work (arXiv 2610.24411 "Ask Less, Ask Better"; "notification budget" essays)**: a **hard per-day cap** on asks/notifications reduces attention cost more than cleverer timing; score cost by reading effort + avoidability, not just count.
- **"Precision Proactivity" (arXiv 2505.10742)**: **idle-time triggers are unreliable** — a pause is often reading or planning. Do not build a "user went quiet" detector.
- **ProMemAssist (arXiv 2507.21378)**: timing predictor weighs value vs. working-memory displacement; too heavy for Yuri but confirms "turn boundary" as the cheap proxy.
- **GIDEA (arXiv 2505.09938)**: willingness to be interrupted varies sharply by activity type → **quiet hours and per-app muting** matter more than smarter detectors.

**Implications for the plan**
- Keep `maxPerDay` (3) and per-detector cooldowns — that is the evidence-backed lever. Delivery at `turnComplete` only (already planned).
- Demote **focus-churn** (an activity-type guess the papers say misfires) to off-by-default; keep **repeated-failure** and **long-stall of a running agent** (concrete, verifiable events).
- Add **per-app mute** to the awareness config (Apple/Google both ship exclusions; GIDEA shows activity type dominates).

---

## 3. Self-improvement — what works in practice

| Approach | Core idea | Fit for Yuri |
|---|---|---|
| **Reflexion** (2023) | Turn scalar feedback into a verbal reflection stored in episodic memory, replayed next attempt. | This is exactly "lesson from not-helpful". Keep it text, keep it short. |
| **Dynamic Cheatsheet** (arXiv 2504.07952) | Memory as **bullet entries** of strategies/lessons accumulated at test time. | The lessons block should be bullets with evidence counts, not prose. |
| **ACE — Agentic Context Engineering** (ICLR 2026, arXiv 2510.04618) | Context as a **growing playbook**; generator / reflector / **curator** with **incremental** updates to avoid *brevity bias* and *context collapse* (repeated rewriting erodes detail). +9–10% on agent benchmarks, works from execution feedback without labels. | Strongest signal for the design: **never let the consolidator rewrite the playbook wholesale**. Append/merge/supersede individual bullets (the lesson-store ops are already that shape). |
| **Skill Set Optimization / ExpeL / GRASP** (2024–26) | Skills/insights refined against feedback; GRASP adds a **regression gate** before any library edit and supports removal. | A lesson's helpful/not_helpful counters are the regression gate; superseding needs a score drop, not a model opinion. |
| **Voyager** | Verified code skills in a library. (Critique: no update path once stored.) | Yuri's specialists + routines are her skill library; lessons are the update path Voyager lacked. |
| **Hermes Agent** (Nous) | After complex tasks the agent writes a markdown **skill file**, updates it mid-run when it finds a better path; sessions in SQLite+FTS5; periodic "nudges" to persist knowledge; Honcho user model. | Same architecture as Yuri (markdown + SQLite); confirms "model phrases, code decides when". |
| **Claude Code auto memory** (Feb 2026) + **Auto Dream** | Per-repo `MEMORY.md` index + topic files written by the agent; a consolidation pass between sessions. Proposed self-improve loops log CLAUDE.md suggestions for **manual review, never auto-modify**. | Validates: autonomous *append* of notes, **gated** rewrite of the instruction file. Exactly the `self_change` card rule. |
| **ChatGPT Pulse feedback** | Thumbs + chat steering; feedback viewable/deletable. | Add a "Lessons" list the user can see and delete — trust requires it. |

---

## 4. What is realistic for Yuri (free tier, local, one maintainer)

**Keep as planned (evidence-backed, cheap)**
- Focus watcher (AppleScript, 10 s, deduped) — the structured, free signal everyone converges on.
- Agent-session rows from the notch (free, highest-value: failures/stalls are the only detectors with research support).
- Lessons store + deterministic score + bullet block in the prompt (Reflexion / Cheatsheet / ACE).
- `yuri_learn` autonomous; `yuri_self_edit` append-autonomous / rewrite-carded (Claude Code's own rule).
- Weekly consolidation as curator with **incremental ops only**, never a rewrite (ACE's context-collapse warning).
- Daily suggestion budget 3, turn-boundary delivery, quiet hours.

**Change**
- **Screen sampling: not per-frame Gemini.** In order of cost:
  1. **Accessibility text, not vision** — the AppleScript poll already has the window title; add the focused document/URL where apps expose it (Safari/Chrome tab URL, Xcode/VS Code file from the title). Zero model calls; covers most of what a 12-word summary would say.
  2. **Screen summary on demand only** (Copilot Vision model): when a think needs it, or on the morning heartbeat — 1–2 calls/day, not 48.
  3. If an always-on summary stays: **≤ 8/day, ≥ 30 min gap, off by default**, and subtract it from the compaction reserve. 48/day on a 20/day-per-model tier is a budget conflict, not a tuning knob.
- **Detectors**: `repeated-failure` + `long-stall` on; `focus-churn` off by default.
- **Per-app mute list** in `awareness` config.
- **Lessons visible and deletable** in the UI.

**Defer**
- Embedding screen/agent rows into the vault index (`yuri_what_happened` time-range covers most recall; embedding volume is high).
- A timeline view / `awareness_page` WS (no consumer yet).
- Any working-memory / cognitive-load timing model — turn boundaries + budget get most of the benefit.
- Heartbeats beyond the existing morning routine: at most one "midday glance" routine, and only once lessons show suggestions are helpful.

---

## Sources

Products: [Windows Recall (Wikipedia)](https://en.wikipedia.org/wiki/Windows_Recall) · [GeekWire — Recall one year on](https://www.geekwire.com/2026/one-year-after-its-rocky-launch-microsofts-windows-recall-still-raises-security-red-flags/) · [gHacks — Copilot suggestions cancelled](https://www.ghacks.net/2026/03/16/microsoft-cancels-several-planned-copilot-integrations-in-windows-11/) · [XDA — Copilot Vision vs Recall](https://www.xda-developers.com/windows-recall-is-still-creepy-but-screen-aware-ai-is-too-good-to-ignore/) · [Apple — Siri AI](https://www.apple.com/newsroom/2026/06/apple-introduces-siri-ai-a-profoundly-more-capable-and-personal-assistant/) · [WWDC26 App Intents onscreen awareness](https://developer.apple.com/videos/play/wwdc2026/343/) · [MacObserver — what Siri can see](https://www.macobserver.com/tips/round-ups/siri-ai-personal-context-what-apple-says-it-can-see/) · [Android Authority — Proactive Assistance](https://www.androidauthority.com/pixel-11-proactive-assistance-3696051/) · [Android Police — Gemini proactive](https://www.androidpolice.com/google-gemini-wants-to-become-more-proactive-assistant/) · [Gemini Intelligence](https://knightli.com/en/2026/05/17/google-gemini-intelligence-android/) · [Rewind shut down](https://luci.memories.ai/blog/rewind-ai-shut-down-on-device-replacement) · [Screenpipe vs Limitless](https://screenpipe.com/blog/screenpipe-vs-limitless-2026) · [Screenpipe architecture](https://docs.screenpi.pe/docs/architecture) · [Screenpipe about](https://screenpi.pe/about) · [OpenClaw heartbeat](https://saulius.io/blog/openclaw-autonomous-ai-agent-framework-heartbeat-monitoring) · [OpenClaw vs Hermes](https://felipefontoura.com/articles/hermes-agent-vs-openclaw/) · [TechCrunch — ChatGPT Pulse](https://techcrunch.com/2025/09/25/openai-launches-chatgpt-pulse-to-proactively-write-you-morning-briefs) · [Tom's Guide — Pulse](https://www.tomsguide.com/ai/chatgpt-pulse-is-here-now-ai-starts-the-chat-and-curates-your-feed) · [Claude Code auto memory](https://blog.memoryplugin.com/claude-code-memory/) · [claude-code issue #24796](https://github.com/anthropics/claude-code/issues/24796) · [Hermes Agent docs](https://hermes-agent.nousresearch.com/docs) · [Inside Hermes Agent](https://mranand.substack.com/p/inside-hermes-agent-how-a-self-improving)

Research: [Assistance or Disruption? (CHI 2025)](https://arxiv.org/pdf/2502.18658) · [Ask Less, Ask Better](https://arxiv.org/html/2610.24411) · [Precision Proactivity](https://arxiv.org/pdf/2505.10742) · [ProMemAssist](https://arxiv.org/html/2507.21378v1) · [GIDEA](https://arxiv.org/pdf/2505.09938) · [Governed proactive agency](https://arxiv.org/pdf/2609.07741) · [Reflexion](https://arxiv.org/pdf/2303.11366) · [Dynamic Cheatsheet](https://arxiv.org/abs/2504.07952) · [ACE (ICLR 2026)](https://arxiv.org/html/2510.04618v2) · [Skill Set Optimization](https://arxiv.org/pdf/2402.03244) · [GRASP](https://arxiv.org/pdf/2605.29668) · [Self-evolving agents survey](https://arxiv.org/html/2507.21046v4) · [Notification budget (essay)](https://tianpan.co/blog/2026-05-13-background-agents-notification-budget-attention-economy)
