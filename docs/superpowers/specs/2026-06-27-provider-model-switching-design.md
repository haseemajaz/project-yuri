# Provider / Model Switching + Self-Aware Yuri — Design

Date: 2026-06-27
Status: approved (build in progress)

## Goal

Let the operator switch which **provider** (and model) Yuri uses for her non-voice work,
from the desktop panel, with every selection persisted. Yuri herself is aware of the active
configuration and can change it by voice. Builds on the usage/quota subsystem (see
[[yuri-omniroute-and-quota]]).

## Scope decisions (confirmed)

- **Granularity: global provider switch** with capability-aware model resolution (a single
  text model cannot serve the audio roles, so "global" = one Provider choice that resolves the
  correct model per capability).
- **Voice stays on Gemini Live** (OpenAI realtime path not implemented; out of scope).
- **Yuri is aware AND can switch** (system-prompt injection + voice-callable tool).

## Capability-aware resolution

| Provider | Text (memory, profiles) | Reasoning (thinker) | Audio (wake, classifier) | Voice |
|---|---|---|---|---|
| `gemini` | chosen Gemini model | opencode → Gemini | Gemini audio model | Gemini Live |
| `omniroute` | chosen OmniRoute text model | opencode → OmniRoute | OmniRoute Gemini-audio (multi-account) | Gemini Live (unchanged) |

The panel exposes **Provider** + **Primary model** (text/reasoning). Audio/voice models resolve
automatically and display read-only.

## Architecture

1. **Text-provider adapter** (`apps/daemon/src/providers/`): interface
   `TextProvider.generateStructured({model, systemPrompt, userText, schema, temperature}) →
   { data, raw, usage:{tokensIn,tokensOut} }`. Impls: `GeminiTextProvider` (wraps `@google/genai`,
   `responseSchema`), `OmniRouteProvider` (OpenAI-compatible `fetch` to `/v1/chat/completions`,
   `response_format: json_object`, defensive parse). Pure helpers (`buildChatBody`,
   `parseChatResponse`) are unit-tested; network wrappers are thin. Each call reports tokens to
   the existing `UsageMeter`.
2. **Memory routing**: `extract-memory.ts` takes a `TextProvider` instead of a `GoogleGenAI`
   instance; wake-word/classifier remain on the direct Gemini audio path (audio-only).
3. **Config** (`config.models`, persisted to `~/.yuri/config.json`):
   `{ provider: 'gemini'|'omniroute', primaryModel: string }`. Rehydrated on connect.
   OmniRoute base URL/token reuse `config.usage.omniRouteUrl/Token`.
4. **WS contract** (handle both sides): outbound `models_config` (snapshot on connect),
   `available_models` (provider→models; OmniRoute fetched live from `/v1/models`); inbound
   `update_models`, `get_available_models`.
5. **UI**: `ModelsModal` (Cpu icon in header) — provider + primary-model dropdowns (live list),
   resolved-per-role display; backed by persisted `useModelsStore`.
6. **Self-awareness + control**: current config injected into `system-instruction.ts`; new
   voice-callable `switch_model({ provider?, model? })` tool in `tool-agent.ts` →
   updates+persists+rebroadcasts.

## Build order (TDD, phased, verify each)

1. Text-provider adapter + route memory/profiles through it (the quota-relief engine).
2. Config + WS contract + persistence.
3. UI panel (`ModelsModal`, store, header trigger).
4. System-prompt awareness + `switch_model` tool.

## Honesty / risks

- Groq/NVIDIA structured-JSON support varies → OmniRoute adapter requests `json_object` and
  parses defensively, same empty-fallback as today; a parse failure changes nothing.
- OmniRoute is a local single point of failure; memory extraction already fails soft.
- Embeddings + voice stay on Gemini regardless of provider (established constraints).
- Per CLAUDE.md: spec is written but NOT committed unless the maintainer asks.
```
