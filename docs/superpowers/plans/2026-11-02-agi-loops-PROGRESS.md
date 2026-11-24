# AGI Loops — execution progress log

Branch: `agi-loops` (worktree `.worktrees/agi-loops`) · Executed via subagent-driven
development (implementer → spec review → quality review per task). The maintainer was away
for Phases A–C; every task below was built, reviewed (two-stage), and committed on the
branch. Nothing pushed anywhere; `main` untouched.

## Status at a glance

| Task | What | Status | Commits |
|---|---|---|---|
| 1 | `awareness_events` + AwarenessStore | ✅ done (spec ✅, quality ✅ after fixes) | fca9117, 3599c9e |
| 2 | Window-focus watcher (pure dedupe + async poller) | ✅ done (spec ✅, quality ✅ after async fix) | 0a5b984, bf12122 |
| 3 | Agent-session producer | 🔄 in flight | — |
| 4 | Screen sampler (policy + metering) | 🔄 in flight | — |
| 11 | Lesson store + deterministic scoring | 🔄 in flight | — |
| 5–10, 12–16 | Remaining plan tasks | ⏳ queued | — |
| 17 | DB hardening (audit findings: PRAGMAs, indexes, retention, voiceprint model col, searchSemantic trim) | ⏳ queued after Phase A | — |

## Verification discipline
Every task: TDD (failing test first), full package suite green, per-package typecheck,
build of touched packages (`dist` fresh), small commits, no push to any remote.

## Notes for Ankit on return
- DB audit findings are encoded as plan Task 17 (17a–17e + deferred items).
- Known risk tracked in reviews: the AppleScript focus poller is async now (verified
  ~0 event-loop stall), but a pending macOS Automation consent prompt will silence the
  focus stream until allowed — surfaces once/day as an actionable Activity error.
- Model note: parallel implementation/QA agents ran on free models
  (`console-nvidia/deepseek-ai/deepseek-v4.1-flash`, `console-nvidia/stepfun-ai/step-5-preview`,
  `opencode/glm-5.3-flash-free`) per your instruction; this controller re-dispatches on a
  different free model if quality or limits demand.
