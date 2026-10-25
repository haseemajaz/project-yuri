# Task C3 report
Implemented `apps/daemon/src/brain/claude/always.ts` (`claudeAllowRule`, `persistClaudeAlways`) + `always.test.ts` (10 tests); playbook entry added.
Rules: Bash exact command (null if multi-line/>300/empty); Edit/Write abs path -> `//` (R30), relative as given, null on parens/newlines; mcp tools matched /^mcp__[\w-]+__[\w-]+$/; Agent/Task/AskUserQuestion/unknown -> null.
File: dir 0700, file 0600 via temp+rename, other keys kept, deduped, corrupt file left untouched, no write for null rule. Path injected; tests use temp dirs.
## TDD
RED: `npx vitest run src/brain/claude/always.test.ts` -> "1 failed ... no tests" (module ./always missing).
GREEN: same -> 10 passed. `tsc --noEmit` clean. Full daemon suite: 2042 passed / 14 skipped (baseline 2032/14 + 10).
Files: always.ts, always.test.ts, docs/thinkers/adapter-playbook.md.
Concern: not wired into run.ts (C4 passes `persistClaudeAlways(file)` to RunApprovals and `--settings`).
