# Yuri Desktop Assistant — MVP Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a real-time multimodal AI desktop companion with voice conversation, provider abstraction (Gemini Live + OpenAI Realtime), and a solid monorepo foundation.

**Architecture:** Electron desktop UI (thin client) communicates via WebSocket with a separate Node.js daemon process (the brain). The daemon runs an agent orchestrator that coordinates voice, memory, and tool agents. Voice providers are abstracted behind a common interface so Gemini Live and OpenAI Realtime can be swapped at runtime.

**Tech Stack:** pnpm + Turborepo monorepo, Electron via electron-vite, React + TypeScript + Tailwind, Zustand state management, WebSocket IPC, Node.js daemon, SQLite (future), Web Audio API for capture/playback.

---

## Design Decisions (Finalized)

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Monorepo tooling | pnpm + Turborepo | Fast, good caching, minimal config |
| Desktop runtime | Electron via electron-vite | Fast HMR, handles main/preload/renderer cleanly |
| Architecture | Separate daemon process | Process isolation, UI independence, multi-frontend future |
| IPC protocol | WebSocket (localhost:9600) | Streaming-friendly, debuggable, universal |
| Voice providers | Gemini Live (default) + OpenAI Realtime | Provider abstraction, Gemini has native multimodal |
| Audio pipeline | PCM streaming, model-native STT/TTS | No separate STT step for MVP; Whisper later |
| UI state | Zustand | Lightweight, minimal boilerplate |
| Memory (MVP) | In-memory session store | SQLite + vector DB in Phase 5 |
| UI mode | Full assistant window | Floating orb comes later |
| Voice mode | Push-to-talk (VAD-ready architecture) | Simplest for MVP, VAD/always-listening designed in |

---

## Monorepo Structure

```
yuri/
├── apps/
│   ├── desktop-ui/                 # Electron + React (electron-vite)
│   │   ├── src/
│   │   │   ├── main/              # Electron main process
│   │   │   │   └── index.ts       # Spawns daemon, creates BrowserWindow
│   │   │   ├── preload/           # Context bridge
│   │   │   │   └── index.ts       # Exposes IPC to renderer
│   │   │   └── renderer/          # React app
│   │   │       ├── App.tsx
│   │   │       ├── stores/        # Zustand stores
│   │   │       │   ├── connection.ts
│   │   │       │   ├── conversation.ts
│   │   │       │   └── audio.ts
│   │   │       ├── hooks/
│   │   │       │   ├── useDaemonSocket.ts
│   │   │       │   ├── useAudioCapture.ts
│   │   │       │   ├── useAudioPlayback.ts
│   │   │       │   └── usePushToTalk.ts
│   │   │       ├── components/
│   │   │       │   ├── AssistantView.tsx
│   │   │       │   ├── ConversationPanel.tsx
│   │   │       │   ├── VoiceOrb.tsx
│   │   │       │   ├── InputBar.tsx
│   │   │       │   └── StatusBar.tsx
│   │   │       └── lib/
│   │   │           ├── audio-utils.ts
│   │   │           └── socket-client.ts
│   │   ├── electron.vite.config.ts
│   │   └── package.json
│   │
│   └── daemon/                     # Node.js local daemon (the brain)
│       ├── src/
│       │   ├── index.ts            # Entry point, starts WS server
│       │   ├── server.ts           # WebSocket server, request routing
│       │   ├── orchestrator.ts     # Agent orchestrator
│       │   ├── config.ts           # Configuration loading
│       │   └── agents/
│       │       ├── voice-agent.ts
│       │       ├── memory-agent.ts
│       │       ├── tool-agent.ts   # Stub
│       │       ├── planning-agent.ts # Stub
│       │       └── vision-agent.ts  # Stub
│       ├── tsconfig.json
│       └── package.json
│
├── packages/
│   ├── shared-types/               # TypeScript types shared everywhere
│   │   ├── src/
│   │   │   ├── index.ts
│   │   │   ├── messages.ts         # WebSocket message schemas (UI <-> daemon)
│   │   │   ├── agents.ts           # Agent event types
│   │   │   ├── audio.ts            # Audio format types
│   │   │   ├── tools.ts            # Tool definitions
│   │   │   └── config.ts           # Config types
│   │   ├── tsconfig.json
│   │   └── package.json
│   │
│   ├── agent-core/                 # Agent orchestrator, event bus, base class
│   │   ├── src/
│   │   │   ├── index.ts
│   │   │   ├── event-bus.ts
│   │   │   ├── base-agent.ts
│   │   │   └── types.ts
│   │   ├── tsconfig.json
│   │   └── package.json
│   │
│   ├── voice-engine/               # Audio processing, provider abstraction
│   │   ├── src/
│   │   │   ├── index.ts
│   │   │   ├── provider.ts         # VoiceProvider interface
│   │   │   ├── provider-registry.ts
│   │   │   ├── audio-utils.ts      # PCM resampling, format conversion
│   │   │   ├── providers/
│   │   │   │   ├── gemini-live.ts
│   │   │   │   └── openai-realtime.ts
│   │   │   └── types.ts
│   │   ├── tsconfig.json
│   │   └── package.json
│   │
│   ├── tool-system/                # Tool registry, permission model (stub)
│   │   ├── src/
│   │   │   ├── index.ts
│   │   │   ├── registry.ts
│   │   │   ├── executor.ts
│   │   │   └── types.ts
│   │   ├── tsconfig.json
│   │   └── package.json
│   │
│   ├── memory-engine/              # Session memory
│   │   ├── src/
│   │   │   ├── index.ts
│   │   │   ├── session-store.ts
│   │   │   ├── memory-store.ts     # Interface for future backends
│   │   │   └── types.ts
│   │   ├── tsconfig.json
│   │   └── package.json
│   │
│   └── vision-engine/              # Stub for Phase 2
│       ├── src/
│       │   ├── index.ts
│       │   └── types.ts
│       ├── tsconfig.json
│       └── package.json
│
├── turbo.json
├── pnpm-workspace.yaml
├── package.json
├── tsconfig.base.json
├── .gitignore
├── .env.example
└── docs/
    └── plans/
        └── 2026-06-22-yuri-mvp-plan.md  # This file
```

---

## WebSocket Protocol (UI <-> Daemon)

All communication is typed messages over a single WebSocket connection on `ws://localhost:9600`.

### Message Envelope

```ts
interface BaseMessage {
  id: string           // UUID, unique per message
  type: string         // discriminator
  timestamp: number    // Date.now()
}
```

### UI -> Daemon Messages

| Type | Purpose | Payload |
|------|---------|---------|
| `audio:start` | User pressed push-to-talk | — |
| `audio:chunk` | Raw audio data | `audio: ArrayBuffer` (PCM 16kHz 16-bit mono) |
| `audio:stop` | User released push-to-talk | — |
| `text:send` | Typed message fallback | `content: string` |
| `action:cancel` | Interrupt current response | — |

### Daemon -> UI Messages

| Type | Purpose | Payload |
|------|---------|---------|
| `response:audio` | Audio to play | `audio: ArrayBuffer` (PCM) |
| `response:text` | Transcript/text | `content: string`, `partial: boolean` |
| `status:update` | State change | `state: 'idle' \| 'listening' \| 'thinking' \| 'speaking'` |
| `error` | Error | `code: string`, `message: string` |

### Transport Rules

- **Binary frames** for audio chunks (`audio:chunk`, `response:audio`)
- **JSON text frames** for everything else
- Audio chunks include a 1-byte type prefix to distinguish from JSON
- Status updates drive the UI state machine

---

## Voice Provider Abstraction

### Interface

```ts
interface VoiceProvider {
  readonly name: string
  connect(config: ProviderConfig): Promise<void>
  disconnect(): Promise<void>
  sendAudio(chunk: ArrayBuffer): void
  sendText(content: string): void
  interrupt(): void
  on(event: 'audio', handler: (chunk: ArrayBuffer) => void): void
  on(event: 'text', handler: (text: string, partial: boolean) => void): void
  on(event: 'state', handler: (state: ProviderState) => void): void
  on(event: 'error', handler: (error: ProviderError) => void): void
}

type ProviderState = 'connecting' | 'ready' | 'processing' | 'speaking' | 'error'

interface ProviderConfig {
  apiKey: string
  model: string
  systemPrompt: string
  voice?: string
  audioFormat?: AudioFormat
}

interface AudioFormat {
  sampleRate: number    // 16000 (Gemini) or 24000 (OpenAI)
  channels: number      // 1
  bitDepth: number      // 16
  encoding: 'pcm'
}
```

### Providers

**Gemini Live:**
- WebSocket: `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`
- Audio: 16kHz 16-bit PCM mono (native match to internal format)
- Protocol: BidiGenerateContent streaming with `setup`, `realtimeInput`, `clientContent` messages
- Model: `gemini-2.0-flash-live-001` (or latest)

**OpenAI Realtime:**
- WebSocket: `wss://api.openai.com/v1/realtime?model=gpt-realtime-2`
- Audio: 24000Hz 16-bit PCM mono (needs resampling from internal 16kHz)
- Protocol: `session.update`, `input_audio_buffer.append`, `input_audio_buffer.commit`, `response.create`
- Auth: Bearer token in headers

### Audio Pipeline

```
Internal format: 16kHz 16-bit PCM mono

UI (mic) -> PCM 16kHz -> WS binary -> daemon -> provider adapter -> resample if needed -> model API
                                                                                            |
UI (speakers) <- PCM 16kHz <- WS binary <- daemon <- provider adapter <- resample if needed <-
```

Each provider adapter handles its own format conversion internally. The daemon always works with 16kHz PCM.

---

## Agent Orchestrator

### Event Bus

Internal pub/sub for agent-to-agent communication:

```ts
class EventBus {
  emit(event: AgentEvent): void
  on(type: string, handler: (event: AgentEvent) => void): void
  off(type: string, handler: (event: AgentEvent) => void): void
}
```

### Agent Base Class

```ts
abstract class BaseAgent {
  protected bus: EventBus
  abstract name: string
  abstract initialize(): Promise<void>
  abstract shutdown(): Promise<void>
  abstract subscribeEvents(): void
}
```

### MVP Agents

| Agent | Responsibility | MVP Scope |
|-------|---------------|-----------|
| VoiceAgent | Manages voice provider, audio routing | Full implementation |
| MemoryAgent | Stores conversation history | In-memory session store |
| ToolAgent | Executes tools | Stub with registry, no tools wired |
| PlanningAgent | Multi-step reasoning | Stub |
| VisionAgent | Screen understanding | Stub |

### Event Flow

```
user speaks -> audio:chunk -> VoiceAgent -> sends to provider
           -> provider responds -> response:audio -> broadcast to UI
           -> provider returns text -> response:text -> MemoryAgent stores it
```

---

## Desktop UI Architecture

### Electron Main Process

Minimal responsibilities:
1. Spawn the daemon process (`child_process.fork`)
2. Wait for daemon health check on `ws://localhost:9600`
3. Create BrowserWindow
4. Handle app lifecycle (quit, tray, etc.)

### React Renderer

**Stores (Zustand):**
- `connection.ts` — WebSocket connection state, reconnection logic
- `conversation.ts` — message history, transcript, partial updates
- `audio.ts` — mic active, playback active, volume levels

**Hooks:**
- `useDaemonSocket` — WebSocket lifecycle, auto-reconnect, message routing to stores
- `useAudioCapture` — Web Audio API mic capture, AudioWorklet -> PCM chunks
- `useAudioPlayback` — PCM queue -> AudioContext -> speakers, gapless scheduling
- `usePushToTalk` — keyboard listener (spacebar default), configurable key

**Components:**
- `AssistantView` — main layout container
- `ConversationPanel` — scrollable message/transcript history
- `VoiceOrb` — central visual state indicator (idle/listening/thinking/speaking)
- `InputBar` — text input fallback with send button
- `StatusBar` — connection status, active provider, settings access

### UI State Machine

| State | VoiceOrb | ConversationPanel | InputBar |
|-------|----------|-------------------|----------|
| `idle` | Subtle pulse | Shows history | Enabled |
| `listening` | Active glow + waveform | "Listening..." | Disabled |
| `thinking` | Animated spinner | Shows partial text | Disabled |
| `speaking` | Speaking animation | Streams transcript | Shows "interrupt" |

---

## Memory Engine (MVP)

```ts
interface MemoryStore {
  addTurn(turn: ConversationTurn): void
  getTurns(limit?: number): ConversationTurn[]
  clear(): void
}

interface ConversationTurn {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: number
  audioRef?: string
}

class SessionStore implements MemoryStore {
  private turns: ConversationTurn[] = []
  // In-memory for MVP, SQLite persistence in Phase 5
}
```

---

## Configuration

```ts
interface YuriConfig {
  provider: {
    active: 'gemini' | 'openai'
    gemini?: { apiKey: string; model: string }
    openai?: { apiKey: string; model: string }
  }
  voice: {
    inputDevice?: string
    systemPrompt: string
    pushToTalkKey?: string   // default: 'Space'
  }
  server: {
    port: number             // default: 9600
    host: string             // default: 'localhost'
  }
}
```

Loaded from `~/.yuri/config.json`, overridable via environment variables:
- `YURI_GEMINI_API_KEY`
- `YURI_OPENAI_API_KEY`
- `YURI_PROVIDER` (gemini | openai)
- `YURI_PORT`

---

## Implementation Tasks

### Task 1: Monorepo Scaffold

**Files:**
- Create: `package.json` (root)
- Create: `pnpm-workspace.yaml`
- Create: `turbo.json`
- Create: `tsconfig.base.json`
- Create: `.gitignore`
- Create: `.env.example`

**Step 1: Initialize git repo**

```bash
cd /Users/ankur/Projects/project-yuri
git init
```

**Step 2: Create root package.json**

```json
{
  "name": "yuri",
  "private": true,
  "packageManager": "pnpm@11.5.2",
  "scripts": {
    "dev": "turbo dev",
    "build": "turbo build",
    "lint": "turbo lint",
    "typecheck": "turbo typecheck",
    "clean": "turbo clean"
  },
  "devDependencies": {
    "turbo": "^2.5.0",
    "typescript": "^5.8.0"
  }
}
```

**Step 3: Create pnpm-workspace.yaml**

```yaml
packages:
  - 'apps/*'
  - 'packages/*'
```

**Step 4: Create turbo.json**

```json
{
  "$schema": "https://turbo.build/schema.json",
  "tasks": {
    "build": {
      "dependsOn": ["^build"],
      "outputs": ["dist/**", "out/**"]
    },
    "dev": {
      "cache": false,
      "persistent": true
    },
    "typecheck": {
      "dependsOn": ["^build"]
    },
    "lint": {},
    "clean": {
      "cache": false
    }
  }
}
```

**Step 5: Create tsconfig.base.json**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "bundler",
    "lib": ["ES2022"],
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "composite": true
  }
}
```

**Step 6: Create .gitignore**

```
node_modules/
dist/
out/
.env
.env.local
*.tsbuildinfo
.turbo/
```

**Step 7: Create .env.example**

```
YURI_GEMINI_API_KEY=
YURI_OPENAI_API_KEY=
YURI_PROVIDER=gemini
YURI_PORT=9600
```

**Step 8: Install dependencies**

```bash
pnpm install
```

**Step 9: Commit**

```bash
git add -A
git commit -m "chore: initialize monorepo with pnpm + turborepo"
```

---

### Task 2: shared-types Package

**Files:**
- Create: `packages/shared-types/package.json`
- Create: `packages/shared-types/tsconfig.json`
- Create: `packages/shared-types/src/index.ts`
- Create: `packages/shared-types/src/messages.ts`
- Create: `packages/shared-types/src/agents.ts`
- Create: `packages/shared-types/src/audio.ts`
- Create: `packages/shared-types/src/tools.ts`
- Create: `packages/shared-types/src/config.ts`

**Step 1: Create package.json**

```json
{
  "name": "@yuri/shared-types",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts"
  },
  "scripts": {
    "typecheck": "tsc --noEmit",
    "clean": "rm -rf dist"
  },
  "devDependencies": {
    "typescript": "^5.8.0"
  }
}
```

**Step 2: Create tsconfig.json**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "outDir": "./dist",
    "rootDir": "./src"
  },
  "include": ["src"]
}
```

**Step 3: Create all type files**

`messages.ts` — Full WebSocket message schema with discriminated unions for all UI<->Daemon messages.

`agents.ts` — AgentEvent types, AgentState enum, orchestrator event types.

`audio.ts` — AudioFormat interface, AudioChunk type, sample rate constants.

`tools.ts` — ToolDefinition, ToolResult, PermissionTier types.

`config.ts` — YuriConfig, ProviderConfig, VoiceConfig, ServerConfig interfaces.

`index.ts` — Re-exports everything.

**Step 4: Run typecheck**

```bash
pnpm --filter @yuri/shared-types typecheck
```
Expected: PASS

**Step 5: Commit**

```bash
git add packages/shared-types
git commit -m "feat: add shared-types package with message and config schemas"
```

---

### Task 3: agent-core Package

**Files:**
- Create: `packages/agent-core/package.json`
- Create: `packages/agent-core/tsconfig.json`
- Create: `packages/agent-core/src/index.ts`
- Create: `packages/agent-core/src/event-bus.ts`
- Create: `packages/agent-core/src/base-agent.ts`
- Create: `packages/agent-core/src/types.ts`

**Step 1: Create package.json with dependency on @yuri/shared-types**

**Step 2: Implement EventBus**

Typed event emitter with `emit()`, `on()`, `off()`, `once()`. Uses Map<string, Set<handler>>. No external dependencies.

**Step 3: Implement BaseAgent abstract class**

```ts
export abstract class BaseAgent {
  protected bus: EventBus
  abstract readonly name: string
  constructor(bus: EventBus) { this.bus = bus }
  abstract initialize(): Promise<void>
  abstract shutdown(): Promise<void>
  abstract subscribeEvents(): void
}
```

**Step 4: Run typecheck**

```bash
pnpm --filter @yuri/agent-core typecheck
```
Expected: PASS

**Step 5: Commit**

```bash
git add packages/agent-core
git commit -m "feat: add agent-core package with EventBus and BaseAgent"
```

---

### Task 4: voice-engine Package

**Files:**
- Create: `packages/voice-engine/package.json`
- Create: `packages/voice-engine/tsconfig.json`
- Create: `packages/voice-engine/src/index.ts`
- Create: `packages/voice-engine/src/provider.ts`
- Create: `packages/voice-engine/src/provider-registry.ts`
- Create: `packages/voice-engine/src/audio-utils.ts`
- Create: `packages/voice-engine/src/types.ts`
- Create: `packages/voice-engine/src/providers/gemini-live.ts`
- Create: `packages/voice-engine/src/providers/openai-realtime.ts`

**Step 1: Create package.json with ws dependency**

```json
{
  "dependencies": {
    "ws": "^8.18.0"
  }
}
```

**Step 2: Implement VoiceProvider interface**

As defined in the design section. EventEmitter-based with typed events.

**Step 3: Implement ProviderRegistry**

```ts
class ProviderRegistry {
  register(name: string, factory: () => VoiceProvider): void
  get(name: string): VoiceProvider
  list(): string[]
}
```

**Step 4: Implement audio-utils.ts**

- `resample(buffer: Int16Array, fromRate: number, toRate: number): Int16Array` — Linear interpolation resampler
- `float32ToInt16(float32: Float32Array): Int16Array`
- `int16ToFloat32(int16: Int16Array): Float32Array`
- `encodeBase64(buffer: ArrayBuffer): string`
- `decodeBase64(base64: string): ArrayBuffer`

**Step 5: Implement GeminiLiveProvider**

Connection flow:
1. Open WebSocket to Gemini BidiGenerateContent endpoint
2. Send `setup` message with model, system instruction, generation config
3. On `audio:start` — begin buffering
4. On `sendAudio(chunk)` — wrap in `realtimeInput.mediaChunks` and send
5. On receive `serverContent.modelTurn.parts[].inlineData` — emit `audio` event
6. On receive `serverContent.modelTurn.parts[].text` — emit `text` event
7. On `interrupt()` — send client content to signal interruption

Key Gemini Live protocol details:
- Setup message: `{ setup: { model: "models/gemini-2.0-flash-live-001", generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Puck" } } } }, systemInstruction: { parts: [{ text: "..." }] } } }`
- Audio input: `{ realtimeInput: { mediaChunks: [{ mimeType: "audio/pcm;rate=16000", data: "<base64>" }] } }`
- Audio output comes as base64 in `serverContent.modelTurn.parts[].inlineData.data`

**Step 6: Implement OpenAIRealtimeProvider**

Connection flow:
1. Open WebSocket to `wss://api.openai.com/v1/realtime?model=gpt-realtime-2`
2. Send `session.update` with instructions, voice, modalities
3. On `sendAudio(chunk)` — resample 16kHz->24kHz, base64 encode, send as `input_audio_buffer.append`
4. On `audio:stop` — send `input_audio_buffer.commit` then `response.create`
5. On receive `response.audio.delta` — decode, resample 24kHz->16kHz, emit `audio` event
6. On receive `response.audio_transcript.delta` — emit `text` event
7. On `interrupt()` — send `response.cancel`

Key OpenAI protocol details:
- Auth: `Authorization: Bearer <key>` header on WebSocket connect
- Session update: `{ type: "session.update", session: { modalities: ["text", "audio"], instructions: "...", voice: "alloy", input_audio_format: "pcm16", output_audio_format: "pcm16" } }`
- Audio append: `{ type: "input_audio_buffer.append", audio: "<base64 PCM 24kHz>" }`
- Audio response: `response.output_audio.delta` events with base64 audio

**Step 7: Run typecheck**

```bash
pnpm --filter @yuri/voice-engine typecheck
```
Expected: PASS

**Step 8: Commit**

```bash
git add packages/voice-engine
git commit -m "feat: add voice-engine with Gemini Live and OpenAI Realtime providers"
```

---

### Task 5: memory-engine Package

**Files:**
- Create: `packages/memory-engine/package.json`
- Create: `packages/memory-engine/tsconfig.json`
- Create: `packages/memory-engine/src/index.ts`
- Create: `packages/memory-engine/src/memory-store.ts`
- Create: `packages/memory-engine/src/session-store.ts`
- Create: `packages/memory-engine/src/types.ts`

**Step 1: Create package.json**

**Step 2: Implement MemoryStore interface**

```ts
interface MemoryStore {
  addTurn(turn: ConversationTurn): void
  getTurns(limit?: number): ConversationTurn[]
  getByRole(role: 'user' | 'assistant'): ConversationTurn[]
  clear(): void
  size(): number
}
```

**Step 3: Implement SessionStore (in-memory)**

Simple array-backed store. Max turns configurable (default 100). FIFO eviction.

**Step 4: Run typecheck, commit**

```bash
git add packages/memory-engine
git commit -m "feat: add memory-engine with in-memory session store"
```

---

### Task 6: tool-system Package (Stub)

**Files:**
- Create: `packages/tool-system/package.json`
- Create: `packages/tool-system/tsconfig.json`
- Create: `packages/tool-system/src/index.ts`
- Create: `packages/tool-system/src/registry.ts`
- Create: `packages/tool-system/src/executor.ts`
- Create: `packages/tool-system/src/types.ts`

**Step 1: Create package with ToolRegistry and ToolExecutor interfaces**

ToolRegistry: `register()`, `get()`, `list()`, `getByPermission()`
ToolExecutor: `execute(toolName, args)` — returns ToolResult
PermissionTier enum: `Safe`, `Approval`, `Sensitive`

This is a stub — no actual tools implemented yet. The interfaces are ready for Phase 3.

**Step 2: Commit**

```bash
git add packages/tool-system
git commit -m "feat: add tool-system package stub with registry and executor interfaces"
```

---

### Task 7: vision-engine Package (Stub)

**Files:**
- Create: `packages/vision-engine/package.json`
- Create: `packages/vision-engine/tsconfig.json`
- Create: `packages/vision-engine/src/index.ts`
- Create: `packages/vision-engine/src/types.ts`

**Step 1: Create minimal package with VisualContext type**

```ts
interface VisualContext {
  activeApp: string
  windowTitle: string
  visibleText: string[]
  uiElements: UIElement[]
  timestamp: number
}
```

Empty implementation, wired into the monorepo. Ready for Phase 2.

**Step 2: Commit**

```bash
git add packages/vision-engine
git commit -m "feat: add vision-engine package stub"
```

---

### Task 8: Daemon App

**Files:**
- Create: `apps/daemon/package.json`
- Create: `apps/daemon/tsconfig.json`
- Create: `apps/daemon/src/index.ts`
- Create: `apps/daemon/src/server.ts`
- Create: `apps/daemon/src/orchestrator.ts`
- Create: `apps/daemon/src/config.ts`
- Create: `apps/daemon/src/agents/voice-agent.ts`
- Create: `apps/daemon/src/agents/memory-agent.ts`
- Create: `apps/daemon/src/agents/tool-agent.ts`
- Create: `apps/daemon/src/agents/planning-agent.ts`
- Create: `apps/daemon/src/agents/vision-agent.ts`

**Step 1: Create package.json**

Dependencies: `ws`, `@yuri/shared-types`, `@yuri/agent-core`, `@yuri/voice-engine`, `@yuri/memory-engine`, `@yuri/tool-system`, `@yuri/vision-engine`

Dev dependencies: `tsx` (for running TypeScript directly during dev)

Scripts:
```json
{
  "dev": "tsx watch src/index.ts",
  "build": "tsc",
  "start": "node dist/index.js"
}
```

**Step 2: Implement config.ts**

Load config from `~/.yuri/config.json` with env var overrides. Validate required fields. Create default config if not found.

**Step 3: Implement server.ts**

WebSocket server using `ws`:
- Listen on `localhost:9600` (configurable)
- Accept connections
- Parse incoming messages (JSON for text, binary for audio)
- Route to orchestrator
- Broadcast outgoing events to connected clients
- Health check endpoint: respond to ping

```ts
class DaemonServer {
  private wss: WebSocketServer
  private orchestrator: AgentOrchestrator

  start(port: number): void
  broadcast(message: BaseMessage): void
  broadcastBinary(data: ArrayBuffer): void
  stop(): void
}
```

**Step 4: Implement orchestrator.ts**

```ts
class AgentOrchestrator {
  private bus: EventBus
  private agents: Map<string, BaseAgent>

  async initialize(): Promise<void>  // init all agents
  async shutdown(): Promise<void>    // shutdown all agents
  handleMessage(message: BaseMessage): void  // route to appropriate agent
  onOutgoing(handler: (msg: BaseMessage) => void): void  // register callback for UI-bound messages
}
```

**Step 5: Implement VoiceAgent**

The core MVP agent. Responsibilities:
- Owns a VoiceProvider instance
- On `audio:start` — notify provider, update status to 'listening'
- On `audio:chunk` — forward to provider via `sendAudio()`
- On `audio:stop` — notify provider, update status to 'thinking'
- On provider `audio` event — broadcast `response:audio` to UI
- On provider `text` event — broadcast `response:text` to UI, store in MemoryAgent
- On provider `state` change — broadcast `status:update`
- On `action:cancel` — call `provider.interrupt()`

**Step 6: Implement MemoryAgent**

Wraps SessionStore. Subscribes to `response:text` events and stores completed turns.

**Step 7: Implement stub agents**

ToolAgent, PlanningAgent, VisionAgent — extend BaseAgent with empty implementations.

**Step 8: Implement index.ts (entry point)**

```ts
const config = loadConfig()
const server = new DaemonServer(config)
await server.start()

process.on('SIGINT', () => server.stop())
process.on('SIGTERM', () => server.stop())
```

**Step 9: Test daemon starts**

```bash
pnpm --filter @yuri/daemon dev
```
Expected: WebSocket server listening on port 9600

**Step 10: Commit**

```bash
git add apps/daemon
git commit -m "feat: add daemon app with agent orchestrator and voice agent"
```

---

### Task 9: Desktop UI — Electron Shell

**Files:**
- Create: `apps/desktop-ui/package.json`
- Create: `apps/desktop-ui/electron.vite.config.ts`
- Create: `apps/desktop-ui/tsconfig.json`
- Create: `apps/desktop-ui/tsconfig.node.json`
- Create: `apps/desktop-ui/tsconfig.web.json`
- Create: `apps/desktop-ui/src/main/index.ts`
- Create: `apps/desktop-ui/src/preload/index.ts`
- Create: `apps/desktop-ui/src/renderer/index.html`
- Create: `apps/desktop-ui/src/renderer/main.tsx`
- Create: `apps/desktop-ui/src/renderer/App.tsx`

**Step 1: Create package.json**

```json
{
  "name": "@yuri/desktop-ui",
  "version": "0.0.1",
  "private": true,
  "main": "./out/main/index.js",
  "scripts": {
    "dev": "electron-vite dev",
    "build": "electron-vite build",
    "preview": "electron-vite preview"
  },
  "dependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "zustand": "^5.0.0"
  },
  "devDependencies": {
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "electron": "^35.0.0",
    "electron-vite": "^3.0.0",
    "@vitejs/plugin-react": "^4.0.0",
    "tailwindcss": "^4.0.0",
    "@tailwindcss/vite": "^4.0.0",
    "typescript": "^5.8.0"
  }
}
```

**Step 2: Create electron.vite.config.ts**

```ts
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    plugins: [react(), tailwindcss()]
  }
})
```

**Step 3: Create main/index.ts**

```ts
// 1. Spawn daemon process (child_process.fork apps/daemon)
// 2. Wait for daemon WebSocket to be ready (retry ping)
// 3. Create BrowserWindow (1000x700, frameless optional)
// 4. Load renderer
// 5. On app quit: kill daemon, cleanup
```

**Step 4: Create preload/index.ts**

Expose minimal API via contextBridge:
- `getDaemonPort()` — returns configured port
- `getPlatform()` — returns process.platform
- `onDaemonReady(callback)` — notify renderer when daemon is available

**Step 5: Create renderer entry (index.html + main.tsx + App.tsx)**

Minimal React 19 setup with Tailwind. App.tsx renders a placeholder "Yuri" screen.

**Step 6: Test Electron app launches**

```bash
pnpm --filter @yuri/desktop-ui dev
```
Expected: Electron window opens with placeholder content

**Step 7: Commit**

```bash
git add apps/desktop-ui
git commit -m "feat: add desktop-ui Electron shell with electron-vite"
```

---

### Task 10: Desktop UI — WebSocket Client & Stores

**Files:**
- Create: `apps/desktop-ui/src/renderer/lib/socket-client.ts`
- Create: `apps/desktop-ui/src/renderer/stores/connection.ts`
- Create: `apps/desktop-ui/src/renderer/stores/conversation.ts`
- Create: `apps/desktop-ui/src/renderer/stores/audio.ts`

**Step 1: Implement socket-client.ts**

Typed WebSocket client wrapper:
- `connect(url)` — open WebSocket
- `disconnect()` — close cleanly
- `send(message: BaseMessage)` — serialize and send JSON
- `sendBinary(data: ArrayBuffer)` — send binary frame
- Auto-reconnect with exponential backoff (1s, 2s, 4s, max 30s)
- Event handlers: `onMessage`, `onBinary`, `onConnect`, `onDisconnect`, `onError`

**Step 2: Implement connection store**

```ts
interface ConnectionState {
  status: 'disconnected' | 'connecting' | 'connected' | 'error'
  daemonState: 'idle' | 'listening' | 'thinking' | 'speaking'
  error: string | null
  connect: () => void
  disconnect: () => void
}
```

**Step 3: Implement conversation store**

```ts
interface ConversationState {
  messages: ConversationMessage[]
  partialText: string | null
  addMessage: (msg: ConversationMessage) => void
  updatePartial: (text: string) => void
  clearPartial: () => void
}
```

**Step 4: Implement audio store**

```ts
interface AudioState {
  isMicActive: boolean
  isPlaying: boolean
  volume: number
  setMicActive: (active: boolean) => void
  setPlaying: (playing: boolean) => void
}
```

**Step 5: Commit**

```bash
git add apps/desktop-ui/src/renderer/lib apps/desktop-ui/src/renderer/stores
git commit -m "feat: add WebSocket client and Zustand stores"
```

---

### Task 11: Desktop UI — Audio Capture & Playback Hooks

**Files:**
- Create: `apps/desktop-ui/src/renderer/lib/audio-utils.ts`
- Create: `apps/desktop-ui/src/renderer/hooks/useAudioCapture.ts`
- Create: `apps/desktop-ui/src/renderer/hooks/useAudioPlayback.ts`
- Create: `apps/desktop-ui/src/renderer/hooks/usePushToTalk.ts`
- Create: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts`

**Step 1: Implement audio-utils.ts**

Client-side audio utilities:
- `float32ToInt16(float32: Float32Array): Int16Array`
- `int16ToFloat32(int16: Int16Array): Float32Array`
- `createAudioWorkletProcessor()` — returns processor code as Blob URL

**Step 2: Implement useAudioCapture**

```ts
function useAudioCapture() {
  // 1. getUserMedia({ audio: { sampleRate: 16000, channelCount: 1 } })
  // 2. Create AudioContext
  // 3. Connect MediaStreamSource -> ScriptProcessorNode (or AudioWorklet)
  // 4. On audio process: convert Float32 -> Int16 PCM
  // 5. Return: { startCapture, stopCapture, isCapturing }
  // 6. Calls onAudioChunk(Int16Array) callback for each chunk
}
```

**Step 3: Implement useAudioPlayback**

```ts
function useAudioPlayback() {
  // 1. Create AudioContext for playback
  // 2. Maintain a queue of PCM chunks
  // 3. Schedule audio buffers for gapless playback
  // 4. Return: { enqueueAudio, stopPlayback, isPlaying }
  // 5. stopPlayback() flushes queue immediately (for interruption)
}
```

**Step 4: Implement usePushToTalk**

```ts
function usePushToTalk(key: string = ' ') {
  // 1. Listen for keydown/keyup of configured key
  // 2. On keydown: set active, call onStart()
  // 3. On keyup: set inactive, call onStop()
  // 4. Prevent default for the key
  // 5. Return: { isActive, setKey }
}
```

**Step 5: Implement useDaemonSocket**

Master hook that ties everything together:
```ts
function useDaemonSocket(port: number = 9600) {
  // 1. Initialize SocketClient
  // 2. Connect on mount, disconnect on unmount
  // 3. Route incoming JSON messages to appropriate stores
  // 4. Route incoming binary messages to audio playback
  // 5. Expose: sendAudioChunk, sendTextMessage, sendCancel
  // 6. Update connection store status
}
```

**Step 6: Commit**

```bash
git add apps/desktop-ui/src/renderer/hooks apps/desktop-ui/src/renderer/lib/audio-utils.ts
git commit -m "feat: add audio capture/playback hooks and daemon socket integration"
```

---

### Task 12: Desktop UI — React Components

**Files:**
- Create: `apps/desktop-ui/src/renderer/components/AssistantView.tsx`
- Create: `apps/desktop-ui/src/renderer/components/ConversationPanel.tsx`
- Create: `apps/desktop-ui/src/renderer/components/VoiceOrb.tsx`
- Create: `apps/desktop-ui/src/renderer/components/InputBar.tsx`
- Create: `apps/desktop-ui/src/renderer/components/StatusBar.tsx`
- Create: `apps/desktop-ui/src/renderer/app.css`

**Step 1: Implement app.css (Tailwind import)**

```css
@import "tailwindcss";
```

**Step 2: Implement VoiceOrb**

Central visual element. CSS animations driven by daemon state:
- `idle` — subtle breathing pulse, muted color
- `listening` — bright glow, waveform visualization (canvas)
- `thinking` — rotating/morphing animation
- `speaking` — pulsing with audio amplitude

Uses `<canvas>` for waveform visualization during listening state.

**Step 3: Implement ConversationPanel**

Scrollable list of conversation turns. Each turn shows:
- Role indicator (user/assistant)
- Content text
- Timestamp
- Auto-scrolls to bottom on new messages
- Shows partial text with typing indicator during streaming

**Step 4: Implement InputBar**

- Text input field
- Send button
- Push-to-talk indicator (shows "Hold Space to talk")
- Disabled during listening/thinking/speaking states

**Step 5: Implement StatusBar**

- Connection status dot (green/yellow/red)
- Active provider name
- Settings gear icon (placeholder)

**Step 6: Implement AssistantView**

Main layout:
```
┌─────────────────────────┐
│ StatusBar               │
├─────────────────────────┤
│                         │
│   ConversationPanel     │
│                         │
├─────────────────────────┤
│      VoiceOrb           │
├─────────────────────────┤
│      InputBar           │
└─────────────────────────┘
```

**Step 7: Wire App.tsx**

Connect all hooks and components. App.tsx:
```tsx
function App() {
  const { sendAudioChunk, sendTextMessage, sendCancel } = useDaemonSocket()
  const { startCapture, stopCapture } = useAudioCapture(sendAudioChunk)
  const { enqueueAudio, stopPlayback } = useAudioPlayback()
  const pushToTalk = usePushToTalk()

  // Wire push-to-talk to audio capture
  // Wire daemon audio responses to playback
  // Wire cancel to stopPlayback + sendCancel

  return <AssistantView />
}
```

**Step 8: Test full UI renders**

```bash
pnpm --filter @yuri/desktop-ui dev
```
Expected: Full UI with VoiceOrb, conversation panel, input bar, status bar visible

**Step 9: Commit**

```bash
git add apps/desktop-ui/src/renderer
git commit -m "feat: add React UI components with voice orb and conversation panel"
```

---

### Task 13: Integration — End-to-End Voice Loop

**Files:**
- Modify: `apps/desktop-ui/src/main/index.ts` (daemon spawning)
- Modify: `apps/desktop-ui/src/renderer/App.tsx` (full wiring)
- Modify: `apps/daemon/src/index.ts` (startup logging)

**Step 1: Wire daemon spawning in Electron main**

```ts
// main/index.ts
import { fork } from 'child_process'

const daemon = fork(path.join(__dirname, '../../daemon/dist/index.js'), [], {
  env: { ...process.env },
  stdio: 'pipe'
})

// Wait for daemon to emit 'ready' or poll ws://localhost:9600
// Then create BrowserWindow
```

**Step 2: Wire full audio loop in App.tsx**

1. `useDaemonSocket` connects to daemon
2. `usePushToTalk` triggers `startCapture` / `stopCapture`
3. `useAudioCapture` sends PCM chunks via socket
4. Daemon receives audio, forwards to voice provider
5. Provider responds with audio + text
6. Daemon broadcasts `response:audio` + `response:text`
7. `useDaemonSocket` routes audio to `useAudioPlayback`
8. `useDaemonSocket` routes text to conversation store
9. UI updates via Zustand reactivity

**Step 3: Test end-to-end with Gemini**

Set `YURI_GEMINI_API_KEY` in `.env`, start app:
```bash
pnpm dev
```
Expected: Hold spacebar, speak, hear Gemini respond, see transcript in conversation panel

**Step 4: Test with OpenAI**

Set `YURI_PROVIDER=openai` and `YURI_OPENAI_API_KEY`, restart:
Expected: Same flow works with OpenAI Realtime

**Step 5: Commit**

```bash
git add -A
git commit -m "feat: wire end-to-end voice conversation loop"
```

---

### Task 14: Polish & Error Handling

**Files:**
- Modify: `apps/daemon/src/server.ts` (error handling)
- Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts` (reconnection)
- Modify: `apps/desktop-ui/src/renderer/components/StatusBar.tsx` (error display)
- Modify: various (logging)

**Step 1: Add structured logging to daemon**

Use console with prefixed log levels: `[YURI:daemon]`, `[YURI:voice]`, `[YURI:orchestrator]`.

**Step 2: Add error handling to voice providers**

- WebSocket connection errors → reconnect with backoff
- API errors (rate limit, auth) → emit error event with actionable message
- Timeout handling — if no response in 30s, emit error

**Step 3: Add reconnection logic to UI socket client**

- On disconnect: show "Reconnecting..." in StatusBar
- Exponential backoff: 1s, 2s, 4s, 8s, max 30s
- On reconnect: restore state, re-sync

**Step 4: Add error display to UI**

- Toast/notification for transient errors
- StatusBar shows persistent connection issues
- VoiceOrb shows error state (red pulse)

**Step 5: Commit**

```bash
git add -A
git commit -m "feat: add error handling, reconnection, and structured logging"
```

---

### Task 15: Verify & Tag

**Step 1: Full build**

```bash
pnpm build
```
Expected: All packages and apps build without errors

**Step 2: Type check everything**

```bash
pnpm typecheck
```
Expected: No type errors

**Step 3: Test Electron app packages**

```bash
pnpm --filter @yuri/desktop-ui build
```
Expected: Production build in `apps/desktop-ui/out/`

**Step 4: Manual smoke test**

1. Start app: `pnpm dev`
2. Verify daemon starts and UI connects
3. Set Gemini API key, hold space, speak, verify response
4. Switch to OpenAI, verify response
5. Type a message, verify text response
6. Interrupt mid-response, verify it stops
7. Kill daemon, verify UI shows reconnecting state

**Step 5: Tag release**

```bash
git tag v0.1.0-mvp
git log --oneline
```

---

## Future Work (Not in MVP)

### Phase 2: Screen Awareness
- ScreenStreamer with macOS screen capture
- OCR engine integration
- Vision model processing
- VisualContext generation
- VisionAgent implementation

### Phase 3: Tool Calling
- Implement concrete tools (open_app, capture_screen, click_element, etc.)
- Permission confirmation UI
- Tool result rendering in conversation

### Phase 4: Autonomous Workflows
- PlanningAgent implementation
- Multi-step task decomposition
- Task progress tracking UI

### Phase 5: Personal Memory
- SQLite persistence for conversation history
- Vector embeddings (Chroma/LanceDB)
- Semantic search over memory
- User preference learning
- Long-term context recall

### UI Enhancements
- Floating orb mode
- System tray integration
- Overlay mode
- VAD / always-listening mode
- Wake word support
- Keyboard shortcuts customization

---

## Environment Setup

### Prerequisites
- Node.js 22+
- pnpm 11+
- macOS (primary target)

### API Keys Required
- **Gemini:** Get from https://aistudio.google.com/apikey
- **OpenAI:** Get from https://platform.openai.com/api-keys (Realtime API access required)

### Quick Start (after implementation)
```bash
git clone <repo>
cd yuri
pnpm install
cp .env.example .env
# Edit .env with API keys
pnpm dev
```
