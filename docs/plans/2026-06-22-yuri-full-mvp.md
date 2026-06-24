# Yuri Full MVP + macOS Computer Control Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Port the working Google AI Studio reference project experience into project-yuri, adding macOS computer control via the daemon.

**Architecture:** Electron renderer handles audio/screen capture/playback via browser APIs, communicates with daemon via WebSocket. Daemon proxies to Gemini Live API via `@google/genai` library and executes macOS automation tools (AppleScript, shell, cliclick) in response to Gemini tool calls.

**Tech Stack:** pnpm monorepo, Turborepo, Electron 35, React 19, Tailwind 4, Zustand 5, @google/genai, ws, Node 22+

---
### Phase 0: [START HERE] Fix Gemini Model + Add Dependencies

**Files:**
- Modify: `apps/daemon/package.json`
- Modify: `apps/daemon/src/config.ts`
- Modify: `apps/desktop-ui/package.json`

**Step 1: Add @google/genai to daemon dependencies**

```bash
pnpm --filter @yuri/daemon add @google/genai
```

**Step 2: Fix Gemini model name in daemon config**

Edit `apps/daemon/src/config.ts` line for model:
```ts
model: process.env.YURI_GEMINI_MODEL || config.provider.gemini?.model || 'gemini-2.0-flash-exp',
```

Change from `gemini-2.0-flash-live` to `gemini-2.0-flash-exp` — this is the most reliably available model for BidiGenerateContent.

**Step 3: Verify typecheck passes**

Run: `pnpm --filter @yuri/daemon typecheck`
Expected: PASS

---

### Phase 1: Rewrite GeminiLiveProvider with @google/genai

**Files:**
- Modify: `packages/voice-engine/src/providers/gemini-live.ts` (full rewrite)
- Modify: `packages/voice-engine/src/provider.ts` (update interface if needed)
- Modify: `packages/voice-engine/src/types.ts` (update types if needed)

The `@google/genai` library provides `genai.live.connect()` which returns a session with:
- `sendRealtimeInput()` — for audio/video chunks
- `send()` — for `clientContent`, `toolResponse`
- `close()` — disconnect
- Callbacks: `onmessage` receives `LiveServerMessage` with `serverContent`, `toolCall`, `setupComplete`, etc.

**Step 1: Rewrite connect() to use @google/genai**

```ts
import { GoogleGenAI } from '@google/genai';

async connect(config: ProviderConfig): Promise<void> {
  this.config = config;
  this.setState('connecting');

  const ai = new GoogleGenAI({ apiKey: config.apiKey });

  this.session = await ai.live.connect({
    model: config.model,
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: config.voice || 'Puck' },
        },
      },
      systemInstruction: config.systemPrompt ? { parts: [{ text: config.systemPrompt }] } : undefined,
      inputAudioTranscription: {},  // gets user_transcription from Gemini
      outputAudioTranscription: {}, // gets model_transcription from Gemini
      tools: [...],  // function declarations for macOS tools
    },
    callbacks: {
      onmessage: (msg: LiveServerMessage) => {
        // Handle audio, text, transcriptions, tool calls, interruptions
      },
    },
  });

  this.setState('ready');
}
```

**Step 2: Implement onmessage handler**

Process each `LiveServerMessage`:
- `msg.serverContent?.modelTurn?.parts[]?.inlineData?.data` → emit 'audio' event with decoded PCM16 at 24kHz
- `msg.serverContent?.modelTurn?.parts[]?.text` → emit 'text' event for transcriptions
- `msg.serverContent?.interrupted` → emit 'interrupted' event
- `msg.serverContent?.userTurn?.parts[]?.text` → emit 'user_transcription' event
- `msg.toolCall?.functionCalls[]` → emit 'tool_call' event with name/args/id
- `msg.serverContent?.turnComplete` → emit 'turn_complete' event

**Step 3: Update VoiceProvider interface**

Add events: `interrupted`, `user_transcription`, `tool_call`, `turn_complete`
Add methods needed for the full duplex: the daemon will forward Gemini tool calls to the orchestrator and route responses back as `toolResponse`.

**Step 4: Rewrite sendAudio / sendText**

```ts
sendAudio(chunk: ArrayBuffer): void {
  const base64 = arrayBufferToBase64(new Uint8Array(chunk));
  this.session?.sendRealtimeInput({
    audio: { data: base64, mimeType: 'audio/pcm;rate=16000' },
  });
}

sendText(content: string): void {
  this.session?.send({
    clientContent: {
      turns: [{ role: 'user', parts: [{ text: content }] }],
      turnComplete: true,
    },
  });
}
```

**Step 5: Typecheck**

Run: `pnpm --filter @yuri/voice-engine typecheck`
Expected: PASS

---

### Phase 2: Rewrite Voice Agent for Full Duplex

**Files:**
- Modify: `apps/daemon/src/agents/voice-agent.ts`
- Modify: `apps/daemon/src/orchestrator.ts`
- Modify: `apps/daemon/src/server.ts`

**Step 1: Update VoiceAgent to forward Gemini tool calls to orchestrator**

```ts
interface VoiceAgentInterface {
  // ... existing
  handleToolResponse(id: string, result: unknown): void;
  handleInterruption(): void;
}
```

The voice agent receives `tool_call` from the provider and emits it as a `tool:execute` event on the EventBus. The orchestrator routes it to the tool agent. When the tool agent completes, it emits `tool:result` back, which the orchestrator sends to the voice agent's `handleToolResponse()`.

**Step 2: Update orchestrator to route tool calls**

The orchestrator needs to:
1. Listen for `tool_call` events from the voice agent
2. Route to the tool agent for execution
3. Route the response back to voice agent for forwarding to Gemini
4. Send `response:text` with transcription to UI

**Step 3: Update server to relay new message types**

The server needs to pass through: transcriptions (`model_transcription`, `user_transcription`), interruption signals, status updates, and audio data.

---

### Phase 3: Port Audio Pipeline to Renderer

**Files:**
- Create: `apps/desktop-ui/src/renderer/lib/audio-streamer.ts`
- Create: `apps/desktop-ui/src/renderer/lib/playback-queue.ts`
- Remove/Replace: `apps/desktop-ui/src/renderer/hooks/useAudioCapture.ts`
- Remove/Replace: `apps/desktop-ui/src/renderer/hooks/useAudioPlayback.ts`
- Modify: `apps/desktop-ui/src/renderer/stores/audio.ts`

**Step 1: Create AudioStreamer (port from reference)**

```ts
export class AudioStreamer {
  // Same as reference project:
  // - getUserMedia with echo cancellation et al
  // - AudioContext at 16000Hz (fallback to default)
  // - ScriptProcessorNode 4096 buffer
  // - Resample to 16000Hz
  // - RMS speech detection (threshold 0.003)
  // - Silence gating (4 chunks max silence)
  // - floatToPCM16 conversion
  // - base64 output
  // - AnalyserNode for amplitude visualization
}
```

**Step 2: Create PlaybackQueue (port from reference)**

```ts
export class PlaybackQueue {
  // - AudioContext at 24000Hz
  // - AnalyserNode for waveform
  // - Gapless scheduling with nextStartTime tracking
  // - Decode base64 → Int16Array → Float32Array
  // - AudioBuffer.createBuffer(1, length, 24000) → source.start(nextStartTime)
  // - getAmplitude() for waveform visualization
  // - stopAll() for interruption
}
```

**Step 3: Update audio store**

Add to Zustand audio store:
- `micAmplitude: number` (0-255 from AnalyserNode)
- `playbackAmplitude: number` (0-255 from PlaybackQueue AnalyserNode)

**Step 4: Typecheck**

Run: `pnpm --filter @yuri/desktop-ui typecheck`
Expected: PASS

---

### Phase 4: Port Screen Sharing

**Files:**
- Create: `apps/desktop-ui/src/renderer/hooks/useScreenShare.ts`
- Create: `apps/desktop-ui/src/renderer/lib/screen-capture.ts`

**Step 1: Create screen capture utility**

Port from reference project:
- `getDisplayMedia({ width: { ideal: 1024, max: 1280 }, height: { ideal: 576, max: 720 }, frameRate: { ideal: 3, max: 5 } })`
- Hidden `<video>` and `<canvas>` for frame extraction
- 16×16 diff canvas for change detection (>4.5% pixels changed, threshold 12)
- JPEG encoding at quality 0.6, max 800px width
- Adaptive FPS based on state (listening: ~600ms, speaking: ~1800ms, default: 1000ms)
- Send as JSON `{ type: "video", data: "<base64JPEG>" }` over WebSocket

**Step 2: Create useScreenShare hook**

```ts
export function useScreenShare(ws: WebSocket | null, state: AssistantState) {
  const [isActive, setIsActive] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  
  const start = async () => { /* getDisplayMedia, setup video/canvas, start interval */ };
  const stop = () => { /* cleanup */ };
  const pause = () => setIsPaused(true);
  const resume = () => setIsPaused(false);
  
  return { isActive, isPaused, isProcessing, start, stop, pause, resume };
}
```

**Step 3: Typecheck**

Run: `pnpm --filter @yuri/desktop-ui typecheck`
Expected: PASS

---

### Phase 5: Implement macOS Tool Agent

**Files:**
- Create: `apps/daemon/src/agents/tool-agent.ts` (replace stub)
- Create: `apps/daemon/src/tools/types.ts`
- Create: `apps/daemon/src/tools/applescript.ts`
- Create: `apps/daemon/src/tools/shell.ts`
- Create: `apps/daemon/src/tools/keyboard.ts`
- Create: `apps/daemon/src/tools/mouse.ts`
- Create: `apps/daemon/src/tools/screen-capture.ts`
- Create: `apps/daemon/src/tools/clipboard.ts`
- Create: `apps/daemon/src/tools/filesystem.ts`
- Create: `apps/daemon/src/tools/app-manager.ts`
- Modify: `apps/daemon/src/orchestrator.ts` (wire tool call routing)

**Step 1: Define tool handler interface**

```ts
export interface MacOSTool {
  name: string;
  description: string;
  parameters: Record<string, ToolParameter>;
  execute(args: Record<string, unknown>): Promise<unknown>;
  permissionTier: PermissionTier;
}
```

**Step 2: Implement each tool**

1. **AppleScript executor** (`applescript.ts`):
   ```ts
   import { execSync } from 'child_process';
   executeAppleScript(script: string): string {
     return execSync(`osascript -e '${escape(script)}'`, { timeout: 10000 }).toString();
   }
   ```

2. **Shell executor** (`shell.ts`):
   ```ts
   runShellCommand(command: string, timeout?: number): string {
     // Whitelist checked, runs with timeout
     return execSync(command, { timeout: timeout || 10000 }).toString();
   }
   ```

3. **Keyboard control** (`keyboard.ts`):
   - Use AppleScript: `tell application "System Events" to keystroke "text"`
   - Use cliclick if available: `cliclick t:"text"`
   - Special keys (Enter, Tab, Cmd+C, etc.)

4. **Mouse control** (`mouse.ts`):
   - AppleScript for clicks: `tell application "System Events" to click at {x, y}`
   - cliclick for moves/clicks: `cliclick c:x,y`, `cliclick m:x,y`
   - Get screen size

5. **Screen capture** (`screen-capture.ts`):
   - Use `/usr/sbin/screencapture -x -C -t jpg /tmp/yuri-screen.jpg`
   - Read file, base64 encode, return
   - Or use AppleScript for focused window capture

6. **Clipboard** (`clipboard.ts`):
   - Read: `pbpaste`
   - Write: `echo "text" | pbcopy`

7. **File system** (`filesystem.ts`):
   - `readFile(path)`: read text/binary files
   - `writeFile(path, content)`: write files
   - `listDirectory(path)`: list files
   - `searchFiles(pattern)`: find files by name/glob
   - `getFileInfo(path)`: stat

8. **App manager** (`app-manager.ts`):
   - `openApp(name)`: `open -a "AppName"`
   - `closeApp(name)`: `pkill -f "AppName"`
   - `getActiveApps()`: AppleScript to list running apps
   - `switchToApp(name)`: `tell app "AppName" to activate`

**Step 3: Security & permission tiers**

- **Safe** (no prompt needed): `getTime`, `clipboard.read`, `getActiveApps`, `listDirectory`
- **Approval** (user must confirm): `openWebsite`, `executeAppleScript`, `runShellCommand`, `writeFile`, `controlKeyboard`
- **Sensitive** (always prompt): `controlMouse`, `captureScreen`, `closeApp`, `deleteFile`

**Step 4: Wire tool calls through orchestrator**

The orchestrator should:
1. Receive `tool_call` from voice agent through EventBus
2. Route to tool agent
3. Tool agent executes the tool (with permission check)
4. Return result to orchestrator
5. Orchestrator sends `tool_response` back through voice agent to Gemini

**Step 5: Register function declarations with Gemini**

In the GeminiLiveProvider connect config, add all tool function declarations so Gemini knows what tools are available.

**Step 6: Build & typecheck**

Run: `pnpm --filter @yuri/daemon typecheck && pnpm --filter @yuri/daemon build`
Expected: PASS

---

### Phase 6: Rebuild UI (Port from Reference)

**Files:**
- Create: `apps/desktop-ui/src/renderer/components/AssistantView.tsx` (full rewrite)
- Create: `apps/desktop-ui/src/renderer/components/Waveform.tsx`
- Create: `apps/desktop-ui/src/renderer/components/ScreenPanel.tsx`
- Create: `apps/desktop-ui/src/renderer/components/ToolsPanel.tsx`
- Create: `apps/desktop-ui/src/renderer/components/SettingsDrawer.tsx`
- Create: `apps/desktop-ui/src/renderer/components/Header.tsx`
- Create: `apps/desktop-ui/src/renderer/components/Captions.tsx`
- Modify: `apps/desktop-ui/src/renderer/stores/conversation.ts`
- Modify: `apps/desktop-ui/src/renderer/stores/audio.ts`
- Modify: `apps/desktop-ui/src/renderer/stores/connection.ts`
- Create: `apps/desktop-ui/src/renderer/stores/tools.ts`
- Add: `"lucide-react"` and `"motion"` to desktop-ui dependencies

**Step 1: Add UI dependencies**

```bash
pnpm --filter @yuri/desktop-ui add lucide-react motion
```

**Step 2: Rebuild stores**

Expand `connection` store:
```ts
interface ConnectionStore {
  status: 'disconnected' | 'connecting' | 'listening' | 'speaking' | 'watching';
  error: string | null;
  // ...
}
```

Add `tools` store:
```ts
interface ToolsStore {
  logs: ToolCallLog[];
  reminders: Reminder[];
  searchResults: WebSearchResult[];
  memories: MemoryItem[];
  addLog(log: ToolCallLog): void;
  addReminder(r: Reminder): void;
  // ...
}
```

**Step 3: Build Waveform component**

Canvas-based sine wave visualization driven by `AnalyserNode` amplitude data.
State-dependent colors: cyan=listening, purple=speaking, amber=connecting, gray=disconnected.

**Step 4: Build Header**

- Status indicator dot with state-based color/animation
- Yuri branding
- Voice profile, memories count, amplitude badge
- Disconnect button + settings gear

**Step 5: Build Captions component**

- Floating text overlays for `userTranscript` and `yuriTranscript`
- Auto-clear after 6.5 seconds
- Color-coded (cyan for user, purple for Yuri)

**Step 6: Build ScreenPanel**

- Screen sharing controls (start/stop, pause/resume)
- Status indicator (active/paused/offline)
- FPS display
- Vision processing glow animation

**Step 7: Build ToolsPanel**

- Tool call log with status indicators (pending/success/failed)
- Active reminders with countdown
- Memory manager (view, add, delete memories)
- Web search results display
- Settings drawer (voice selector, mic filters, wake word toggle)

**Step 8: Build main AssistantView**

Layout matching reference:
- Header (top)
- Main content area: Captions overlay + Waveform (center)
- Side panels (left: utilities like clock, screen, reminders; right: tools, settings)
- Bottom: status bar with connection controls

**Step 9: Wire App.tsx**

```tsx
export default function App() {
  const { connect, disconnect, sendMessage } = useDaemonSocket();
  const { audioStreamer, playbackQueue } = useAudioPipeline();
  const screenShare = useScreenShare();
  
  // Wire everything together
  
  return <AssistantView 
    onConnect={connect}
    onDisconnect={disconnect}
    // ...all props
  />;
}
```

**Step 10: Typecheck & build**

Run: `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui build`
Expected: PASS

---

### Phase 7: Integration Testing

**Step 1: Verify daemon starts and connects to Gemini**

```bash
pnpm --filter @yuri/daemon dev
```
Expected: `[YURI:voice] Connected to gemini`, `[GeminiLive] Setup complete`

**Step 2: Verify full pnpm dev works**

```bash
pnpm dev
```
Expected: Both daemon and Electron UI start, daemon shows `Connected to gemini`, UI shows connected status.

**Step 3: Text message test**

Type a message in the UI and press Enter.
Expected: Message shows in captions, daemon receives `text:send`, Gemini responds with transcription, UI shows Yuri's response.

**Step 4: Voice test**

Hold spacebar, speak, release.
Expected: Audio is captured, sent to Gemini, Yuri responds with audio playback.

**Step 5: Screen sharing test**

Click "Start Seeing" in Screen panel.
Expected: Screen share starts, frames are sent to Gemini, Yuri can describe what's on screen.

**Step 6: Tool execution test**

Say "what time is it" or "open google.com".
Expected: Gemini makes tool call, daemon executes tool, result is sent back, Yuri responds.

---

## Summary of All Files to Touch

| File | Action | Phase |
|------|--------|-------|
| `apps/daemon/package.json` | Add @google/genai | 0 |
| `apps/daemon/src/config.ts` | Fix model name | 0 |
| `packages/voice-engine/src/providers/gemini-live.ts` | Full rewrite using @google/genai | 1 |
| `packages/voice-engine/src/provider.ts` | Update interface | 1 |
| `packages/voice-engine/src/types.ts` | Add new event types | 1 |
| `apps/daemon/src/agents/voice-agent.ts` | Forward tool calls, handle responses | 2 |
| `apps/daemon/src/orchestrator.ts` | Route tool calls | 2,5 |
| `apps/daemon/src/server.ts` | Relay new message types | 2 |
| `apps/desktop-ui/src/renderer/lib/audio-streamer.ts` | Create - port from reference | 3 |
| `apps/desktop-ui/src/renderer/lib/playback-queue.ts` | Create - port from reference | 3 |
| `apps/desktop-ui/src/renderer/stores/audio.ts` | Add amplitude | 3 |
| `apps/desktop-ui/src/renderer/hooks/useScreenShare.ts` | Create screen sharing hook | 4 |
| `apps/desktop-ui/src/renderer/lib/screen-capture.ts` | Create screen capture utility | 4 |
| `apps/daemon/src/agents/tool-agent.ts` | Full rewrite | 5 |
| `apps/daemon/src/tools/*.ts` | Create 8 tool files | 5 |
| `apps/desktop-ui/package.json` | Add lucide-react, motion | 6 |
| `apps/desktop-ui/src/renderer/*.tsx` | Rebuild all components | 6 |
| `apps/desktop-ui/src/renderer/stores/*.ts` | Update stores | 6 |
