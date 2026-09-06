# CLAUDE.md — working in the Yuri repo

Guidance for AI agents (and humans) making changes here. Read this before editing.
For product/architecture overview, see [README.md](./README.md).

---

## 1. The golden rules

1. **Verify before claiming done.** A change is complete only after you have run, and shown
   passing output for: `typecheck` → `test` → `build` for every affected package. For
   `desktop-ui`, `tsc --noEmit` against its solution-style `tsconfig.json` checks NOTHING —
   its `typecheck` script runs `tsconfig.web.json` and `tsconfig.node.json` directly instead. Never say
   "fixed"/"working" without evidence. Tests failing or skipped must be stated plainly.
2. **Don't commit or push unless explicitly asked.** The maintainer commits manually. No PRs,
   no `git commit`, no `git push` on your own initiative.
3. **Rebuild a workspace package after you edit it.** The daemon and apps import packages via
   their **built `dist`** (package `exports` point at `dist/index.js`). If you change
   `packages/*/src`, run that package's `build` (or `turbo build`) before the daemon will see
   the new types/code, or its typecheck will report stale errors.
4. **Match the surrounding code.** TypeScript, existing naming, existing patterns. Comments
   explain *why*, not *what*. Don't introduce new libraries or patterns when an existing one fits.
5. **Respect the free-tier reality.** This project runs on Gemini's free tier (20 req/day per
   model). Do not add new per-utterance or per-frame Gemini calls without a strong reason and a
   quota story (cooldown / fast-path / model bucket). See §6.
6. **Be honest about limits.** If something can't be fixed in code (e.g. a hard daily quota),
   say so and name the real fix (billing), rather than implying a code change solves it.

---

## 2. Commands

```bash
pnpm install                 # respects pnpm-workspace.yaml allowBuilds (see §5)
pnpm dev                     # turbo dev: daemon (tsx watch) + Electron (electron-vite)
pnpm build                   # turbo build: all packages + daemon esbuild bundle + renderer
pnpm typecheck               # turbo typecheck (dependsOn ^build)
pnpm package                 # build + electron-builder → desktop app

# Per package (run from repo root)
pnpm --filter @yuri/daemon test
pnpm --filter @yuri/memory-engine build
```

Quick local typecheck of one app without turbo overhead:
`cd apps/daemon && ../../node_modules/.bin/tsc --noEmit`.

---

## 3. Where things live

| Concern | File(s) |
|---|---|
| WS server, Gemini Live session, engagement gate, speaker ID, screen frames | `apps/daemon/src/server.ts` |
| Config resolution (DEFAULT ← config.json ← env) | `apps/daemon/src/config.ts` |
| Shared config/types (single source of truth) | `packages/shared-types/src/config.ts` |
| Live system prompt assembly | `apps/daemon/src/system-instruction.ts` |
| Voice-callable tools | `apps/daemon/src/agents/tool-agent.ts` |
| The "thinker" brain | `apps/daemon/src/brain/opencode-brain.ts` |
| Memory extraction (post-conversation) | `apps/daemon/src/brain/extract-memory.ts` |
| SQLite stores + schema | `packages/memory-engine/src/{db,conversation-store,person-store,…}.ts` |
| Speaker voiceprints (WASM) | `packages/voice-engine/src/speaker-id.ts` |
| MCP client + transports | `packages/mcp-client/src/{client,transport,types}.ts` |
| MCP lifecycle in daemon | `apps/daemon/src/mcp/server-manager.ts` |
| Background tasks | `apps/daemon/src/tasks/task-scheduler.ts` |
| Electron main (windows, tray, screen capture, daemon spawn) | `apps/desktop-ui/src/main/index.ts` |
| Renderer UI shell (rail · stage · orb · dock) | `apps/desktop-ui/src/renderer/components/{shell,views,ui}` |
| Design system (tokens, all styling) | `apps/desktop-ui/src/renderer/styles/*.css` |
| Orb geometry + state derivation (pure) | `apps/desktop-ui/src/renderer/lib/orb.ts` |
| Renderer state / transport | `apps/desktop-ui/src/renderer/{hooks,stores,lib}` |
| Mic → daemon socket | `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts` |
| Utterance segmentation / audio | `apps/desktop-ui/src/renderer/lib/audio.ts` |

A config field touched in the UI generally flows: **renderer store → `sendRawJSON({type:'update_*'})`
→ daemon handler → `saveConfig()` → `~/.yuri/config.json`**, and back via an `*_config` /
snapshot message on connect.

---

## 4. The daemon ⇄ UI contract

The renderer and daemon talk over one WebSocket (`ws://localhost:9600`). When you add a
message type, handle it on **both** sides:
- Daemon emits via `this.send(ws, {...})` or `activityLog.onChange`; handle inbound in
  `server.ts handleMessage`.
- Renderer handles inbound in `useDaemonSocket.ts` (`switch (payload.type)`) and sends via
  `sendRawJSON`.

Existing inbound-to-UI types include: `audio`, `user_transcription`, `model_transcription`,
`status`, `interrupted`, `engagement`, `person`, `engagement_config`, `activity`,
`activity_snapshot`, `memory_sync`, `mcp_servers_update`, `project_dirs`, `error`,
`backend_tool_start`/`backend_tool_end`.

**Browser tools** (`BROWSER_TOOLS` in `server.ts`) are the other half of the contract: the daemon
forwards them as `tool_call` and the renderer executes them and replies with `tool_response`. Add a
tool to *both* the set in `server.ts` and the `switch` in `useDaemonSocket.ts handleToolCall`, or
Yuri calls it and never gets an answer.

---

## 5. Build & native-dependency gotchas (these have bitten us)

- **pnpm native builds are gated in `pnpm-workspace.yaml` `allowBuilds:`** (NOT
  `package.json`'s `pnpm.onlyBuiltDependencies`, which pnpm 11 ignores). Built: `better-sqlite3`,
  `electron`, `esbuild`, `@google/genai`, `protobufjs`. **Not** built: `onnxruntime-node: false`,
  `sharp: false` (speaker ID uses the WASM backend). Unresolved placeholder values →
  `ERR_PNPM_IGNORED_BUILDS` on install/typecheck.
- **Daemon esbuild externals.** `apps/daemon` bundles to one CJS file and must keep native /
  unbundleable modules external: `better-sqlite3`, `@huggingface/transformers`,
  `onnxruntime-node`, `sharp`. Forgetting an external → *"No loader is configured for .node files"*.
- **better-sqlite3 + hoisted linker.** With `nodeLinker: hoisted`, the built binary under
  `.pnpm/...` is NOT shared with the hoisted copies. For `node dist/index.cjs` to load it, build
  the copy directly: `cd node_modules/better-sqlite3 && npm run build-release`. tsx/vitest resolve
  the `.pnpm` copy, so dev/tests can pass even when the root copy is unbuilt — don't be fooled.
- **transformers.js model.** Defaults to downloading `Xenova/wavlm-base-plus-sv` on first use
  into `node_modules/@huggingface/transformers/.cache`. A corrupt/partial download throws
  `Protobuf parsing failed` — clear that cache to re-download. For packaged/offline builds,
  vendor the model and set `localModelPath`.

---

## 6. Gemini quota — the dominant operational constraint

Free tier = **20 `generateContent` requests/day per model**. The codebase already mitigates,
and you must not regress these:
- **Model split**: wake-word (`wakeModel`), classifier (`engagement.classifierModel`), and
  memory (`memoryModel`) use **distinct** models → separate daily buckets. Don't collapse them
  back to one model.
- **Fast path**: `handleUtterance` responds without any Gemini call when already engaged with
  the same speaker. Keep cheap follow-ups off the API.
- **Circuit breaker**: `cheapModelCoolingDown` / `noteQuotaError()` — on a 429, pause
  wake-word/classifier calls for the suggested cooldown. New cheap-model call sites should
  respect the cooldown.
- **Fail-open**: when the classifier errors, treat the utterance as addressed (respond) rather
  than dropping it — never let an API failure make Yuri mute.
- **No retrying daily quota**: `withRetry` (extract-memory) retries 503 only, not 429/per-day.

The Live voice model (`gemini-3.1-flash-live-preview`) and embeddings (`gemini-embedding-001`)
are separate buckets from the cheap flash models.

---

## 7. Error surfacing

User-visible failures go through the **activity log** as `{kind:'error', status:'failed'}`
(`activityLog.record(...)`), which streams to the UI and is shown both in the **Activity Log
modal** and as an **`ErrorToaster`** toast in the main window. Surface new operational failures
there (quota, MCP, model load), de-duped so you don't spam (e.g. once per cooldown). Don't bury
a real failure in `console.error` alone.

---

## 8. Engagement / speaker invariants (don't break these)

- Gemini Live `automaticActivityDetection` stays **disabled**; turns are gated manually with
  `activityStart`/`activityEnd`. Loose audio/video sent outside an activity window may be dropped.
- The **current screen frame** (`lastVideoFrame`) is re-attached inside the addressed-turn
  activity window so Yuri answers about what's on screen. Don't remove that without another way
  to bind screen context to the turn.
- Speaker name persistence is the `remember_speaker` tool → `personStore.setName` (a DB write,
  no LLM). Recognition depends on the voiceprint model loading; degrade gracefully (treat as the
  primary user) when it can't.
- Voice embeddings/centroids reuse `cosineSim`/`blobToVec`/`vecToBlob` from memory-engine — use
  these, don't hand-roll vector math.
- **Both windows hold their own socket.** The daemon is built for it: `clients` is a set, state is
  broadcast to all of them, a joining window gets a full snapshot, and the single Live session is
  started for the first client and closed when the last leaves. Don't reintroduce an "owner"
  window that alone connects — the other one then sees almost nothing *and* has its outgoing
  messages silently dropped. `useSharedSession` syncs **intent** (connect/disconnect), never state.
- **Exactly one window is `primary`.** The daemon follows window focus (`claim_session`) and tells
  each window its role (`session_role`). Primary alone plays her voice, feeds the mic, and
  **executes** browser tools — `tool_call` is broadcast so both activity feeds agree, so anything
  with a side effect must be gated on `isPrimary` or it runs twice. Display-only tools go in
  `DISPLAY_ONLY_TOOLS` and are applied in every window.
- **Cross-window channels come from `lib/bus.ts`.** Never create a `BroadcastChannel` in a
  component and close it in a `[]`-deps cleanup: StrictMode's double-mount closes it and nothing
  recreates it (creation happens during render), so the feature dies silently in dev only.
- **Mute is cross-window.** Mute goes through `lib/mute.ts` (`setMicMutedShared`), never
  `useAudioStore.setMicMuted` directly, or one window shows muted while the other keeps sending
  her audio. Muting stops the mic, so she cannot hear "unmute": the on-screen button (top strip +
  tray) is the only way back, and `set_mute`'s tool description tells her to say so before muting.

---

## 9. Data, migrations, and persistence

- SQLite lives at `~/.yuri/yuri.db` (WAL). `db.ts migrate()` is idempotent
  (`CREATE TABLE IF NOT EXISTS`) and uses `addColumnIfMissing()` for new columns on existing
  tables — follow that pattern; never assume a fresh DB.
- Stores are **synchronous** (better-sqlite3) and take embeddings/data from callers — keep them
  free of network/model deps (the embedder/voiceprint is computed by the caller).
- Personality/profile markdown lives under `~/.yuri/` and `~/.yuri/people/`; read via
  `readYuriFile`, write via `writeYuriFile` (creates parent dirs).

---

## 10. Process / workflow

- For non-trivial features, design first (the `docs/` folder holds prior specs + plans). Prefer
  small, verifiable steps.
- Use `*.test.ts` (vitest) next to source. Add tests for store logic, pure functions, and
  predicates. For voice/screen/engagement, note that full coverage needs a manual run in the app.
- When you finish substantive work, do a manual end-to-end check in the running app where the
  behavior is user-facing (audio, screen, engagement) — typecheck/tests alone don't prove those.
- Keep secrets out of the repo: API keys live in `.env` / `~/.yuri/config.json`, never committed.
