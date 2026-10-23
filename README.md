# Yuri — Desktop AI Voice Companion

Yuri is a always-available, voice-first AI assistant for macOS. She listens, sees your
screen, talks back in real time, runs tools on your machine, remembers people and past
conversations, and can schedule background tasks — all from a desktop app backed by a
local daemon.

> **Status:** active development on `main`. Commits are made manually by the maintainer.

---

## Table of contents

- [What Yuri can do](#what-yuri-can-do)
- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Prerequisites](#prerequisites)
- [Setup](#setup)
- [Running in development](#running-in-development)
- [Building & packaging](#building--packaging)
- [Configuration](#configuration)
- [Runtime data & files](#runtime-data--files-yuri)
- [Key subsystems](#key-subsystems)
- [Testing & verification](#testing--verification)
- [Troubleshooting](#troubleshooting)
- [Conventions](#conventions)

---

## What Yuri can do

- **Real-time voice conversation** via Gemini Live (speech in, speech out).
- **Engagement gate** — responds only when she's actually being addressed, not to ambient
  speech or you talking to someone else. Two modes: an always-on classifier, or
  "Hey Yuri" wake-word only. See [Engagement & speaker awareness](#engagement--speaker-awareness).
- **Speaker awareness** — local voiceprints tell speakers apart and recognize a returning
  person across sessions; she keeps a per-person profile and greets you by name.
- **Live screen vision** — share your screen and ask "what is this?"; frames stream into the
  multimodal session and the current frame is attached to each question.
- **Tools** — control macOS (shell, AppleScript, keyboard/mouse, apps, files, clipboard,
  screen capture), search the web, and call any connected **MCP server** (stdio / SSE /
  Streamable HTTP, with auth headers).
- **Two-tier brain** — a fast voice model for conversation delegates hard reasoning to an
  **opencode "thinker"** that runs asynchronously in the background.
- **Federated memory** — SQLite-backed conversation history + durable facts/preferences,
  semantic recall, and layered markdown personality files.
- **Background tasks** — interval / timer / until-condition jobs that speak and log results.
- **Activity Log + error toasts** — a live feed of what Yuri is doing, with failures
  (quota, MCP, voice-model) surfaced as on-screen toasts.

---

## Architecture

Yuri is a pnpm + Turborepo monorepo with two apps and several shared packages.

```
┌─────────────────────────────┐         WebSocket (ws://localhost:9600)
│  apps/desktop-ui (Electron) │◀───────────────────────────────────────┐
│  • main: window/tray, screen │                                        │
│    capture handler, spawns   │                                        │
│    the daemon when packaged  │                                        │
│  • renderer: React UI, mic   │                                        │
│    capture, audio playback   │                                        │
└─────────────────────────────┘                                        │
                                                                        ▼
                                                  ┌──────────────────────────────────┐
                                                  │  apps/daemon (Node)                │
                                                  │  • server.ts: WS server, Gemini    │
                                                  │    Live session, engagement gate,  │
                                                  │    speaker ID, screen frames        │
                                                  │  • orchestrator: tools + MCP +     │
                                                  │    opencode brain + task scheduler │
                                                  │  • brain/: opencode thinker, recall,│
                                                  │    memory extraction                │
                                                  └──────────────────────────────────┘
                                                       │            │            │
                                       ┌───────────────┘            │            └────────────┐
                                       ▼                            ▼                         ▼
                              SQLite (~/.yuri/yuri.db)     opencode server          MCP servers
                              conversations, messages,     (127.0.0.1:4196,         (stdio / sse /
                              embeddings, memories,        the "thinker")           streamable-http)
                              tasks, persons
```

**Two-tier brain.** The voice layer is **Gemini Live** (`gemini-3.1-flash-live-preview`)
for low-latency speech. Anything non-trivial is delegated to the **opencode thinker** via
the async `think` tool — Yuri says "let me think on that", keeps talking, and relays the
answer when it returns. The thinker is Yuri's own pinned opencode v2 server, which reads
the user's opencode config (`~/.config/opencode`) and logins, so their
providers/models/agents/MCP all apply.

**Daemon ⇄ UI.** The renderer captures the mic, segments it into utterances, and sends them
over a WebSocket to the daemon, which decides whether to forward each to Gemini Live. Model
audio, transcripts, activity events, engagement state, and errors flow back over the same
socket.

---

## Repository layout

```
apps/
  daemon/                 Node daemon — the brains. Bundled with esbuild for prod.
    src/
      server.ts           WS server, Gemini Live session, engagement gate, speaker ID
      orchestrator.ts     Wires tool-agent + MCP manager + opencode brain + scheduler
      config.ts           loadConfig() — merges DEFAULT_CONFIG ← ~/.yuri/config.json ← env
      system-instruction.ts  Assembles the Live system prompt from layered blocks
      activity-log.ts     In-memory ring buffer of ActivityEvents, streamed to UI
      agents/tool-agent.ts  Registers all voice-callable tools
      brain/              opencode-brain (thinker), recall (embeddings), extract-memory
      mcp/server-manager.ts  Starts/stops MCP servers, registers their tools
      tasks/              Background task scheduler + stop-when predicates
      tools/              macOS + web tool implementations
  desktop-ui/             Electron app (electron-vite: main / preload / renderer)
    src/main/index.ts     Windows, tray, screen-capture handler, daemon spawn (packaged)
    src/renderer/         React UI (components / hooks / stores / lib)

packages/
  shared-types/           Config + message + tool types shared across the repo
  memory-engine/          SQLite (better-sqlite3) — conversation/person/task/memory stores
  voice-engine/           Provider abstraction (Gemini Live / OpenAI Realtime), speaker ID
  mcp-client/             Hand-rolled MCP client + transports (stdio / sse / http)
  tool-system/            Tool registry + permission tiers
  agent-core/             Core agent types/utilities
  vision-engine/          Vision types

docs/                     Design specs and implementation plans (historical record)
```

---

## Prerequisites

- **macOS** (Yuri controls the macOS environment; screen capture needs Screen Recording permission).
- **Node 22+** and **pnpm 11** (`packageManager` pins `pnpm@11.5.2`).
- A **Gemini API key** (`YURI_GEMINI_API_KEY`). See the [quota note](#a-note-on-gemini-free-tier-quota).
- **opencode v2** with your providers set up (`~/.config/opencode` and the logins in its database)
  for the thinker brain. Yuri downloads and runs her own pinned opencode (2.1.2, checksum-verified,
  into `~/.yuri/opencode/`) and shares your setup; your installed `opencode` is never run by her. If
  your opencode migrates its database past what the pin understands, the thinker stops with
  "version mismatch" until Yuri is updated.
- (Optional) MCP servers you want Yuri to use.

---

## Setup

```bash
pnpm install
cp .env.example .env   # if present; otherwise create .env (see Configuration)
```

`pnpm install` is governed by `pnpm-workspace.yaml`:
- **`allowBuilds:`** lists which native deps may run install scripts. `better-sqlite3`,
  `electron`, `esbuild`, `@google/genai`, `protobufjs` are **built**; `onnxruntime-node` and
  `sharp` are **not** (`false`) — speaker embeddings run on the transformers.js **WASM**
  backend, so the native ORT binding and image-only `sharp` are intentionally skipped.
- Leaving those entries as unresolved placeholders makes `pnpm install` fail with
  `ERR_PNPM_IGNORED_BUILDS`.

---

## Running in development

```bash
pnpm dev
```

`turbo dev` runs everything: the daemon (`tsx watch src/index.ts`) and the Electron app
(`electron-vite dev`). The daemon listens on `ws://localhost:9600`.

- **The daemon hot-reloads on `src` changes** (tsx watch). But changes to a **workspace
  package** (e.g. `@yuri/mcp-client`) require rebuilding that package's `dist` and
  restarting the daemon — the daemon resolves packages via their built `dist`.
- **Electron `main`-process changes require a full app restart** (quit from the tray, relaunch).

---

## Building & packaging

```bash
pnpm build      # turbo build — compiles all packages + daemon bundle + renderer
pnpm typecheck  # turbo typecheck (depends on ^build)
pnpm package    # build, then electron-builder to produce a desktop app
```

The daemon prod bundle is a single esbuild CJS file. Native / unbundleable modules are kept
**external**: `better-sqlite3`, `@huggingface/transformers`, `onnxruntime-node`, `sharp`
(see `apps/daemon/package.json` `build` script).

---

## Configuration

Config is resolved by `apps/daemon/src/config.ts` as: **`DEFAULT_CONFIG` ← `~/.yuri/config.json` ← environment variables** (env wins). UI changes (project dirs, MCP servers, engagement settings) are persisted back into `~/.yuri/config.json`.

### Environment variables (`.env` at repo root)

| Variable | Purpose | Default |
|---|---|---|
| `YURI_GEMINI_API_KEY` | Gemini API key (required) | — |
| `YURI_PROVIDER` | `gemini` or `openai` | `gemini` |
| `YURI_GEMINI_MODEL` | (reserved) non-Live model | `gemini-2.5-flash` |
| `YURI_GEMINI_WAKE_MODEL` | Wake-word ("Hey Yuri") check | `gemini-2.5-flash-lite` |
| `YURI_GEMINI_CLASSIFIER_MODEL` | "Addressed to Yuri?" classifier | `gemini-2.5-flash` |
| `YURI_GEMINI_MEMORY_MODEL` | Memory + per-person profile extraction | `gemini-flash-latest` |
| `YURI_PORT` / `YURI_HOST` | Daemon WebSocket bind | `9600` / `localhost` |
| `YURI_THINK_PROVIDER` / `YURI_THINK_MODEL` | Override the opencode thinker model | opencode default |
| `YURI_PROJECT_DIRS` | Comma-separated dirs Yuri may work in | — |

> **Why three separate Gemini models?** The free-tier limit is **per model per day**, so the
> wake-word, classifier, and memory calls each use a *distinct* model to get their own quota
> bucket. See [the quota note](#a-note-on-gemini-free-tier-quota).

---

## Runtime data & files (`~/.yuri/`)

| Path | What |
|---|---|
| `~/.yuri/config.json` | Persisted config (project dirs, MCP servers, engagement settings) |
| `~/.yuri/yuri.db` | SQLite (WAL): conversations, messages, embeddings, memories, tasks, **persons** |
| `~/.yuri/identity.md` | Yuri's identity (personality layer) |
| `~/.yuri/policy.md` | Behavioral policy layer |
| `~/.yuri/playbook.md` | How-to / playbook layer |
| `~/.yuri/user.md` | The primary user's profile |
| `~/.yuri/people/<id>.md` | Per-person profiles, auto-maintained from conversations |

The layered `*.md` files are read at session start and composed into the Live system
instruction (`system-instruction.ts`).

---

## Key subsystems

### Engagement & speaker awareness

Gemini Live's **automatic VAD is disabled**; the daemon decides which utterances become
answered turns:

1. The renderer segments mic audio into utterances (`UtteranceSegmenter`, RMS VAD) and sends
   each to the daemon.
2. A local **voiceprint** (transformers.js / WavLM, WASM) identifies the speaker.
3. **Fast path:** if already engaged with the same speaker, respond immediately — no API call.
4. Otherwise decide entry by **gate mode**:
   - **`classifier`** — a one-shot Gemini call judges "addressed to Yuri?".
   - **`wakeword`** — only "Hey Yuri" engages (cheapest; no classifier).
5. Addressed → audio (plus the current screen frame) is bracketed by manual
   `activityStart`/`activityEnd` so Yuri answers, and a ~20s follow-up window opens.
6. Non-addressed speech is optionally captured passively (transcribed/attributed, never answered).

Returning voices are matched by cosine similarity to stored per-person centroids. Yuri binds
a name to a voiceprint via the `remember_speaker` tool (a quota-free DB write), so a recognized
person is greeted by name instead of asked again.

Settings live under **Settings → Engagement & Speaker Awareness** (activation mode, follow-up
window, recognize speakers, remember passive speech).

### MCP servers

A hand-rolled MCP client (`packages/mcp-client`) supports three transports:
- **`stdio`** — local process.
- **`http`** — Streamable HTTP (modern remote MCP); sends custom headers (e.g.
  `Authorization: Bearer …`), handles JSON or SSE responses, echoes `Mcp-Session-Id`.
- **`sse`** — legacy SSE (also forwards headers; resolves relative endpoints).

Add servers in **Settings → MCP Servers**; they persist to `~/.yuri/config.json` and reconnect
on restart.

### Memory

SQLite via `better-sqlite3` (`packages/memory-engine`). Conversation turns are stored with
embeddings for semantic recall; durable facts/preferences are extracted at conversation end;
each person has a centroid voiceprint + profile. The schema migrates idempotently on open.

---

## Testing & verification

```bash
# All tests (vitest) across packages
pnpm -r test            # or: pnpm --filter @yuri/daemon test

# Typecheck everything
pnpm typecheck

# Build everything (catches integration/bundling issues unit tests miss)
pnpm build
```

**Every change must pass typecheck + tests + build before it's considered done.** Unit tests
live next to source as `*.test.ts` (vitest). Tested areas include the memory stores
(`PersonStore`, `ConversationStore`), system-instruction assembly, task scheduler / stop-when
predicates, and audio helpers. For voice/screen/engagement behavior, do a manual end-to-end
pass in the running app (see Troubleshooting for what to look for).

---

## Troubleshooting

### A note on Gemini free-tier quota

Free-tier Gemini allows only **20 `generateContent` requests/day per model**. An always-on
assistant burns that fast, after which everything `429`s (`RESOURCE_EXHAUSTED`). Mitigations
already in place:
- **Model split** across buckets (wake-word / classifier / memory use different models).
- **Fast path** skips the classifier for same-speaker follow-ups.
- **Circuit breaker** pauses wake-word/classifier calls during a cooldown instead of hammering.
- **Fail-open** — if the classifier is unreachable, Yuri responds anyway rather than going mute.

These reduce usage but **cannot beat the daily cap**. The durable fix is **enabling billing**
on the API key. Quota hits are surfaced as an on-screen toast.

### "Start Seeing" (screen share) does nothing

macOS requires **Screen Recording** permission (System Settings → Privacy & Security →
Screen Recording) for the app (shown as "Electron" in dev). The daemon logs the permission
status on startup; failures now show an in-app error banner.

### Yuri asks who I am every session

Requires the speaker model to load and a name to be bound. If the cached model is corrupt
(`Protobuf parsing failed`), clear `node_modules/@huggingface/transformers/.cache/...` so it
re-downloads. Once recognized, tell her your name and she'll call `remember_speaker` to
persist it.

### MCP server won't connect

Check the transport matches the server: a `400` saying *"transport is set to sse, not
streamable-http"* means the server is in SSE mode — either switch the server to
streamable-http, or add it in Yuri as transport **SSE**.

---

## Conventions

See [CLAUDE.md](./CLAUDE.md) for the full contributor/agent guide (build commands, code style,
gotchas, and rules). In short:

- pnpm + Turborepo monorepo; workspace packages imported via their built `dist`.
- TypeScript everywhere; match surrounding style; comments explain *why*.
- Rebuild a workspace package after editing it before the daemon will see changes.
- Verify with typecheck + tests + build before claiming done.
- Commits are made manually by the maintainer — don't commit unless asked.
