# Contributing to Yuri

Thanks for wanting to work on Yuri. This document covers what you need to know
before opening a pull request. It is short on ceremony and specific about the
few things that genuinely matter in this codebase.

- **New here?** Start with [docs/SETUP.md](docs/SETUP.md) to get Yuri running.
- **Changing code?** Read [CLAUDE.md](CLAUDE.md). It is the working guide for
  this repo — where things live, the daemon↔UI contract, and the invariants
  that must not break. It is written for AI agents and humans equally.
- **Found a security problem?** Do not open an issue. See
  [SECURITY.md](SECURITY.md).

---

## Ground rules

### 1. Verify before you claim it works

A change is finished only when you have **run** these and seen them pass, for
every package you touched:

```bash
pnpm typecheck && pnpm test && pnpm build
```

If tests fail or you skipped something, say so plainly in the pull request. A
PR that says "should work" without output is not ready for review. This is the
single most important rule in the project.

> **`desktop-ui` trap:** `tsc --noEmit` against its solution-style
> `tsconfig.json` checks **nothing**. Its `typecheck` script runs
> `tsconfig.web.json` and `tsconfig.node.json` directly. Use the script.

### 2. Rebuild a workspace package after you edit it

Packages are imported through their built `dist` (package `exports` point at
`dist/index.js`). If you change `packages/*/src`, run that package's `build`
before the daemon sees it — otherwise its typecheck reports stale errors and
you will chase a ghost.

```bash
pnpm --filter @yuri/memory-engine build
```

### 3. Match the surrounding code

TypeScript, existing naming, existing patterns. Comments explain *why*, not
*what*. Don't introduce a new library or pattern when one already in the repo
fits — and if you believe a new one is genuinely needed, say why in the PR
rather than slipping it in.

### 4. Respect the Gemini free tier

Yuri is built to run on Gemini's free tier: **20 `generateContent` requests per
day, per model**. The codebase works hard to stay inside that — separate model
buckets for wake-word, classifier and memory; a fast path that answers without
any API call; a circuit breaker on 429s; metered day-compaction.

**Do not add a new per-utterance or per-frame model call** without a strong
reason and a quota story (a cooldown, a fast path, or its own model bucket).
Say what the quota story is in your PR. See §6 of `CLAUDE.md`.

### 5. Never let a failure be silent

User-visible failures go through the activity log as
`{kind: 'error', status: 'failed'}`, which streams to the UI as a toast. A real
operational failure buried in `console.error` alone is a bug. De-dupe so you
don't spam the feed.

### 6. Keep secrets out of the repo

API keys live in `~/.yuri/config.json` or your local `.env`, never in a commit.
Platform tokens belong in the macOS Keychain. Never log a token, a password, or
a Gemini key — and never pass one in argv.

---

## The daemon ↔ UI contract

The renderer and the daemon talk over one WebSocket. If you add a message type,
you must handle it on **both** sides, or the feature will silently do nothing:

- **Daemon** — send with `this.send(ws, {...})`; handle inbound in
  `server.ts handleMessage`.
- **Renderer** — handle inbound in `useDaemonSocket.ts` (`switch (payload.type)`);
  send with `sendRawJSON`.

Browser tools need the same treatment twice over: add the tool to the
`BROWSER_TOOLS` set in `server.ts` *and* to the `switch` in
`handleToolCall`. Miss one and Yuri calls the tool and waits forever.

`CLAUDE.md` §4 documents the existing message types. Add yours to that list in
the same PR.

---

## Tests

Tests are `*.test.ts` files next to the source, run with
[Vitest](https://vitest.dev).

**What to test:** store logic, pure functions, predicates, schedule maths,
permission and approval routing, anything with a safety invariant behind it.
These are cheap to test and they are where the real bugs live.

**What cannot be tested automatically:** voice, screen capture, engagement
gating, speaker identification, and anything needing a real agent CLI. Yuri
never runs a real `claude`/`agy`/`opencode` binary in unit tests — adapters
take an injected `run`. For these surfaces, the manual walks in `docs/` are the
test suite:

| Walk | Covers |
|---|---|
| `docs/TESTING-pluggable-brain.md` | brains, tiers, fallback |
| `docs/TESTING-specialists.md` | specialist roster, judgment, rules |
| `docs/TESTING-opencode-brain.md` | her private opencode server |
| `docs/TESTING-notch-agents.md` | agent watch, reach, approvals |
| `docs/TESTING-harness.md` | the brain harness |

If your change touches a user-facing behaviour one of those walks covers, run
the relevant part and say in the PR what you saw. "Typecheck passes" is not
evidence that voice still works.

Live tests that call real services are opt-in by environment variable
(`YURI_CLAUDE_IT=1`, `YURI_AGY_IT=1`, `YURI_OPENCODE_IT=1`) and never run in CI.

---

## Pull requests

### Branches

Branch off `main`. Name it for what it does:

| Prefix | For |
|---|---|
| `feat/` | a new capability |
| `fix/` | a bug fix |
| `docs/` | documentation only |
| `chore/` | tooling, deps, cleanup |

### Sign your commits off (DCO)

Yuri uses the [Developer Certificate of Origin](https://developercertificate.org/).
It is one line, and it means you have the right to submit the code:

```bash
git commit -s -m "fix(routines): keep a paused routine from catching up"
```

That adds `Signed-off-by: Your Name <your@email.com>`. There is **no CLA** —
the Apache-2.0 licence already covers inbound contributions.

### Keep it atomic

One PR, one concern. A bug fix plus an unrelated refactor plus a dependency
bump is three PRs. Large unsolicited rewrites are hard to review and usually
stall — open an issue first and agree on the shape.

### Describe it

Your PR needs:

- **What changed and why.** The why matters more.
- **A test plan** — the commands you ran and what you saw, plus any manual walk.
- **Anything not done or not verified.** Stating a gap is respected; a reviewer
  discovering it is not.

### Review

The maintainer reviews PRs. Expect questions about invariants — especially
around approvals, grants, spend, and quota — because those are the places where
a reasonable-looking change can quietly become unsafe. Blocking concerns are
about correctness and safety; style nits are suggestions.

---

## Working on the sharp bits

Some areas carry rules that are not obvious from the code alone. If you are
touching one, read its section in `CLAUDE.md` first:

| Area | Why it's sharp |
|---|---|
| Approvals and grants | One channel carries several brokers, routed by id prefix. Get the prefix wrong and a click on Yuri's card goes to opencode and the call waits out a 2-minute timeout. |
| The brain router | Capability checks keep unsafe work off an agent that cannot do it safely. Every skip has a reason and a test. |
| Specialists | Judgment order is hard lines → rules → model → you, failing closed. Widening it needs an on-screen yes. |
| Native dependencies | `pnpm-workspace.yaml` `allowBuilds`, the daemon's esbuild externals, and Electron's ABI for the packaged app. See `CLAUDE.md` §5 — these have all bitten before. |
| Engagement and speaker ID | Manual activity gating, the self-echo guard, barge-in on output route. Breakable in ways no test catches. |

For a non-trivial feature, design first. `docs/superpowers/specs/` holds the
prior design documents, and reading one or two is the fastest way to learn how
decisions get made here.

---

## Questions

Open a [discussion or an issue](../../issues). A question that shows the docs
were unclear is useful feedback — say so, and the docs get fixed.
