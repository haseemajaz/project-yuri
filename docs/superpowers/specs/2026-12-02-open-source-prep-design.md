# Open-sourcing Yuri — design

**Date:** 2026-12-02
**Status:** proposed

---

## Intent

Publish `project-yuri` as a public repository so outside developers can run it,
understand it, and extend it. Today the repo is a solo project: the README is
written for the maintainer, there is no licence, no contribution path, and no CI
to verify anyone else's work.

**Why now:** the maintainer wants contributors. Everything below exists to lower
the distance between "a stranger finds this repo" and "a stranger lands a PR".

---

## Goals

- A stranger on a clean Mac can go from `git clone` to a running Yuri by
  following one document, without reading source.
- A contributor knows what is expected of a PR before they open one, and CI
  tells them if they got it wrong.
- The project is legally usable and forkable, with the maintainer's authorship
  protected.
- Security issues have a private reporting route that is not a public issue.

## Non-goals

- Rewriting or refactoring product code. This is documentation, licensing and
  repo plumbing only.
- Making Yuri cross-platform. It is macOS-only and the docs say so plainly.
- Removing the free-tier Gemini constraint, or paying for anything.
- Publishing the 20+ in-flight feature branches.

## Anti-goals (failure even if it technically ships)

- A setup guide that only works on the maintainer's machine. Every step must be
  reproducible from a clean checkout, or be labelled as not yet verified.
- Documentation that contradicts the code. A contributor who follows a stale
  README and hits an error stops being a contributor.
- Ceremony that deters contributors: no CLA, no mandatory issue triage forms for
  trivial fixes, no 12-step PR checklist.

---

## Constraints

- **Secrets:** none found in tracked files or in the 308-commit history. The
  `.env.example` already documents bring-your-own OAuth clients and commits no
  real values. This must stay true.
- **macOS-only, permission-heavy:** mic, Screen Recording and Automation
  permissions are required and cannot be scripted. Setup must walk them.
- **Native dependency traps:** `pnpm-workspace.yaml` `allowBuilds`, the
  better-sqlite3 hoisted-linker rebuild, and Electron's ABI for the packaged
  daemon. These are the most likely first-run failures and belong in setup, not
  in troubleshooting as an afterthought.
- **Gemini free tier:** 20 `generateContent`/day per model. Contributors will
  hit this. It must be stated before they blame the code.
- **Much of Yuri cannot be tested automatically** (voice, screen, engagement).
  Manual walks are the real QA surface, so they are part of the contract.

---

## Approaches

### A. Publish this repository in place, full history — *chosen*

Add the missing files to `main`, push to a public GitHub repo, keep all 308
commits. Feature branches stay unpushed for now.

- **For:** no secrets in history, so nothing to hide. The history is itself
  evidence this is a real, sustained project rather than a dump. Provenance and
  authorship are intact. No duplicate repo to keep in sync.
- **Against:** old commits contain stale approaches and the maintainer's local
  paths in tests. Cosmetic.

### B. Fresh sanitized fork, squashed initial commit

New repository, one "initial commit", internal docs stripped.

- **For:** guaranteed clean slate; the standard play when history is unaudited.
- **Against:** throws away the audit we already did, and with it 308 commits of
  provenance. Rejected — it solves a problem this repo does not have, and the
  decision ledgers in `docs/superpowers/` are being published deliberately.

### C. Publish in place, but prune `docs/` and squash

Middle path: keep the repo, drop the internal specs.

- **Against:** the maintainer explicitly chose to publish `docs/superpowers/`.
  The specs are the best "why is it built this way" material in the repo.
  Rejected on that decision.

**Chosen: A**, with branch pruning borrowed from the others — publish `main`
only; the 20+ WIP branches stay local until the maintainer wants them public.

---

## Decisions already made

| Decision | Choice | Why |
|---|---|---|
| Licence | **Apache-2.0** | Explicit patent grant; §5 removes the need for a CLA; enforceable attribution via NOTICE. MIT considered and rejected for lacking a patent grant on a project of this size. |
| Contributor agreement | **DCO** (`Signed-off-by`) | Apache §5 covers inbound contributions; a CLA would be friction with no added benefit. |
| `docs/superpowers/` (63 specs/plans) | **Publish** | Strongest rationale material in the repo. |
| Git history (308 commits) | **Publish in full** | Audited clean. |
| `AGENTS.md` / `CLAUDE.md` | **Publish, rewritten** | A real asset for contributors using Claude Code or opencode — but the "maintainer commits manually, no PRs" rule must be inverted. |
| `docs/TESTING-*.md` | **Publish** | These are the de-facto QA suite for the untestable surfaces. |

---

## Deliverables

### Legal and community
- `LICENSE` — Apache-2.0, copyright Ankur Sanghvi.
- `NOTICE` — attribution file referenced by the licence.
- `CONTRIBUTING.md` — DCO sign-off, branch naming, the verify-before-done rule
  (`typecheck` → `test` → `build`, with the `desktop-ui` caveat), when a manual
  walk is required, how to add a daemon↔UI message type on both sides.
- `CODE_OF_CONDUCT.md` — Contributor Covenant 2.1.
- `SECURITY.md` — private disclosure route. Non-trivial here: Yuri holds
  Keychain tokens, mints per-run bearer tokens for spawned agents, and
  auto-approves writes under routine grants.

### Contributor setup
- `docs/SETUP.md` — the clean-Mac walkthrough: macOS permissions, Node 22 /
  pnpm 11, `allowBuilds`, the better-sqlite3 rebuild, Gemini key, and what
  degrades gracefully when opencode / Claude Code / agy are absent.
- `README.md` — restructured for a public audience, with setup delegated to
  `docs/SETUP.md`. **Correction required:** the speaker-ID section still
  describes transformers.js / WavLM / `sharp`; this was replaced by WeSpeaker
  ResNet34 on 2026-11-17.
- `AGENTS.md` / `CLAUDE.md` — golden rule 2 rewritten for a PR-based workflow.

### Repo plumbing
- `.github/workflows/ci.yml` — `typecheck` + `test` + `build` on PRs to `main`.
- `.github/ISSUE_TEMPLATE/` — bug report, feature request, plus `config.yml`.
- `.github/pull_request_template.md` — change summary, test plan, manual-walk box.
- `.github/dependabot.yml` — weekly pnpm + Actions updates.
- `CODEOWNERS` — maintainer on everything initially.

---

## Left to the builder

- Exact CI runner choice (`macos-latest` is required for the Electron build; a
  cheaper `ubuntu-latest` job may cover typecheck/test if the native deps allow).
  Verify rather than assume.
- Whether `cleanup.js` at the repo root is still used; if dead, say so rather
  than silently deleting it.
- The `/Users/ankur` paths in 9 test and doc files are cosmetic. Fix where it is
  a one-line change; do not restructure tests for it.
