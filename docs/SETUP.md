# Setting up Yuri

This guide takes a clean Mac to a running Yuri. It is written for someone who
has never seen this repo. Follow it in order — several steps fail confusingly
if done out of sequence.

**Time:** about 20 minutes, most of it waiting on `pnpm install`.

---

## 1. What you need first

### macOS

Yuri is **macOS-only** and will not run on Linux or Windows. She drives the
macOS environment directly: screen capture, AppleScript for focus tracking,
iTerm2 automation, and the macOS Keychain for credentials. This is not a
portability gap that is going to be closed casually — it is most of what she
does.

Apple Silicon or Intel both work. Intel Macs without AVX2 cannot run the
pinned opencode binary; everything else still works.

### Node and pnpm

| Tool | Version | Note |
|---|---|---|
| Node | **22 or newer** | Developed on Node 24. |
| pnpm | **11** | The repo pins `pnpm@11.5.2` via `packageManager`. |

```bash
node -v    # v22.x or newer
corepack enable && corepack prepare pnpm@11.5.2 --activate
pnpm -v    # 11.5.2
```

Using `npm` or `yarn` here will not work — this is a pnpm workspace and the
native-dependency gating lives in `pnpm-workspace.yaml`.

### A Gemini API key

Yuri's voice layer is Gemini Live. Get a key from
[Google AI Studio](https://aistudio.google.com/apikey). The free tier is enough
to try her out — read [the quota reality](#6-the-gemini-quota-reality) before
you judge her behaviour.

### Optional, add later

None of these block first launch:

- **opencode** — Yuri's default "thinker". She downloads and runs her *own*
  pinned opencode server into `~/.yuri/opencode/`; your installed copy is never
  run by her. She does read your `~/.config/opencode` for providers and logins,
  so if you already use opencode she inherits your setup.
- **Claude Code** or **Antigravity (`agy`)** — alternative brains. Install and
  sign in, then pick one in Settings → Her brain.
- **`uv` / `uvx`** — required only for the Gmail/Calendar connector. Yuri never
  installs it for you; without it those cards show `not_installed`.
- **iTerm2** — needed only for Agent Notch (watching your own coding sessions).

---

## 2. Install

```bash
git clone <your-fork-or-this-repo> project-yuri
cd project-yuri
pnpm install
```

### If `pnpm install` fails with `ERR_PNPM_IGNORED_BUILDS`

This is the single most common first-run failure, and it is deliberate.

`pnpm-workspace.yaml` has an `allowBuilds:` block that decides which native
dependencies may run install scripts. It is an explicit allowlist:

```yaml
allowBuilds:
  '@google/genai': true
  better-sqlite3: true
  electron: true
  esbuild: true
  onnxruntime-node: false   # prebuilt binaries ship in the tarball
  protobufjs: true
```

`onnxruntime-node` is `false` on purpose — its prebuilt napi binaries arrive in
the tarball, and its install script only fetches GPU providers Yuri does not
use. If pnpm reports an *unresolved* entry, resolve it in that file rather than
passing `--no-strict-peer-dependencies` or similar.

> Note: `allowBuilds:` in `pnpm-workspace.yaml` is what pnpm 11 reads.
> `package.json`'s `pnpm.onlyBuiltDependencies` is ignored.

### If `better-sqlite3` fails to load later

The repo uses `nodeLinker: hoisted`. The binary built under `.pnpm/...` is
**not** shared with the hoisted copy, so running the built daemon directly
(`node dist/index.cjs`) can fail even though tests pass. Build the hoisted copy:

```bash
cd node_modules/better-sqlite3 && npm run build-release && cd -
```

This catches people out because `tsx` and `vitest` resolve the `.pnpm` copy —
dev and tests can be perfectly green while the built daemon is broken.

---

## 3. Grant macOS permissions

macOS asks for each of these **once, ever**, and a denied prompt is
exceptionally annoying to recover from. Yuri's first-run gate explains each one
before triggering it, so **let the app ask you** rather than pre-granting.

| Permission | Needed for | Blocks startup? |
|---|---|---|
| **Microphone** | hearing you at all | **Yes** |
| **Screen Recording** | "Start Seeing", screen questions | No |
| **Automation** (System Events / iTerm2) | focus tracking, Agent Notch typing | No |

Only a Gemini key and microphone access gate the app. Everything else is
offered and can be declined.

In development the app appears as **"Electron"** in
System Settings → Privacy & Security, not as "Yuri". Look for it there when
granting Screen Recording.

---

## 4. First run

```bash
pnpm dev
```

This starts both halves: the daemon (`tsx watch`) on `ws://localhost:9600`, and
the Electron app. A setup gate appears for the Gemini key and the microphone.

Paste your Gemini key into the setup screen. **You do not need a `.env` file** —
every setting lives in `~/.yuri/config.json` and is edited in the app.

If you prefer a `.env`, copy `.env.example` to `.env` and uncomment what you
need. Those values are imported into `config.json` **once**, on first start,
and then ignored — so a stale `.env` line can never silently undo a change you
made in Settings.

### What to expect

- Press the push-to-talk key (Space by default) and speak, or turn on the
  engagement gate and just talk.
- Yuri will not respond to everything she hears. The engagement gate decides
  whether she was actually addressed. If she seems deaf, check
  Settings → how the gate is configured before assuming a bug.
- Opening the app costs no quota. Only turning voice on starts a Gemini
  session.

### Development notes

- **Daemon** hot-reloads on `src` changes.
- **Workspace packages** do not. After editing `packages/*/src`, rebuild that
  package (`pnpm --filter @yuri/<name> build`) and restart the daemon — imports
  resolve through the built `dist`.
- **Electron main-process** changes need a full restart (quit from the tray).

---

## 5. Where your data lives

Everything Yuri knows is local, under `~/.yuri/`:

| Path | What |
|---|---|
| `config.json` | all settings (no platform secrets) |
| `yuri.db` | SQLite: conversation, memories, voiceprints, activity, spend |
| `identity.md`, `policy.md`, `playbook.md`, `user.md` | her personality layers |
| `people/<id>.md` | per-person profiles |
| `models/speaker/` | the speaker-embedding model, downloaded once |
| `opencode/<version>/` | her own pinned opencode binary |
| `logs/` | daemon and opencode server logs |

Platform tokens (GitHub, Slack, Google) live in the **macOS Keychain**, never
in `config.json` and never in the repo.

**To reset completely:** quit Yuri and remove `~/.yuri/`. This deletes every
memory and voiceprint and cannot be undone.

---

## 6. The Gemini quota reality

Read this before concluding something is broken.

The Gemini **free tier allows 20 `generateContent` requests per day, per
model**. After that every call returns `429 RESOURCE_EXHAUSTED`.

Yuri is engineered around this constraint rather than ignoring it:

- Wake-word, classifier and memory use **different models**, so they draw on
  separate daily buckets.
- A **fast path** answers follow-ups with no API call at all when she is
  already engaged with the same speaker.
- A **circuit breaker** pauses cheap-model calls after a 429.
- The classifier **fails open** — if it errors, she responds rather than going
  mute.
- Day compaction is metered to at most 1 call per day, 5 per day overall.

None of this beats the daily cap. If you hit it constantly, the real fix is
**enabling billing** on your API key — not a code change. The Live voice model
and embeddings draw on separate buckets from the cheap flash models.

---

## 7. Verify your setup

```bash
pnpm typecheck   # all packages
pnpm test        # vitest across the workspace
pnpm build       # catches bundling issues tests miss
```

All three should pass on a clean checkout. If they do, your environment is
sound and any remaining problem is in your configuration, not your install.

For the end-to-end suite (no Gemini, no paid model, no network):

```bash
pnpm --filter @yuri/e2e e2e
```

---

## 8. Packaging a desktop app

```bash
pnpm package
```

Produces `Yuri.app` via electron-builder. Two things will mislead you:

1. **The packaged daemon runs on Electron's Node, not yours.** Its native
   modules must match Electron's ABI, not your system Node's.
   `scripts/stage-daemon-deps.mjs` handles this by fetching better-sqlite3's
   Electron prebuild — which is also why `npmRebuild: false` is deliberate.

2. **Test the app from outside the repo.** While `Yuri.app` sits in
   `apps/desktop-ui/dist/`, Node resolves the daemon's external modules by
   walking up into the workspace's `node_modules`, so everything appears to
   work. From `/Applications` it dies on `require('better-sqlite3')`. Copy
   `Yuri.app/Contents/Resources/daemon` to `/tmp` and run it there before you
   believe a build.

---

## Troubleshooting

**"Start Seeing" does nothing.**
Screen Recording permission is missing. System Settings → Privacy & Security →
Screen Recording, and enable **Electron** (in dev) or **Yuri** (packaged). The
daemon logs permission status at startup.

**She asks who I am every session.**
The speaker model needs to load and a name needs binding. Tell her your name
once — she calls `remember_speaker` and it persists. If the model download
looks corrupt, delete `~/.yuri/models/speaker/` so it refetches.

**Thinker shows "failed".**
The agent is not installed, too old, or not signed in. Fix that, then
Settings → Her brain → **Refresh**. Status is cached, so Refresh is required —
it will not clear on its own.

**Thinker shows "version mismatch".**
Your own opencode has migrated the shared database past the version Yuri pins.
The fix is a Yuri update that bumps `OPENCODE_VERSION`, not a retry.

**An MCP server will not connect.**
A `400` saying *"transport is set to sse, not streamable-http"* means the
transport does not match. Either switch the server to streamable-http, or add
it in Yuri as SSE.

**Port 9600 is in use.**
Change it in Settings → Advanced, or set `YURI_PORT` before first start.

---

## Next steps

- [README.md](../README.md) — what Yuri can do, and the architecture.
- [CLAUDE.md](../CLAUDE.md) — the working guide: where everything lives, the
  daemon↔UI contract, and the invariants.
- [CONTRIBUTING.md](../CONTRIBUTING.md) — how to get a change merged.
