import { GoogleGenAI } from '@google/genai';

/** A request to generate a structured (JSON) result from a text prompt. */
export interface StructuredRequest {
  model: string;
  systemPrompt?: string;
  userText: string;
  /** Gemini-style responseSchema. Ignored by OpenAI-compatible providers (which use json_object). */
  schema: Record<string, any>;
  temperature?: number;
}

export interface StructuredResult {
  /** Parsed JSON, or null if the model returned unparseable output. */
  data: any | null;
  raw: string;
  usage: { tokensIn: number; tokensOut: number };
}

/** A provider that can produce structured JSON from a text prompt, reporting token usage. */
export interface TextProvider {
  readonly id: string;
  generateStructured(req: StructuredRequest): Promise<StructuredResult>;
}

function safeJsonParse(raw: string): any | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Build an OpenAI-compatible /v1/chat/completions body that forces a single JSON response. */
export function buildChatBody(req: StructuredRequest): Record<string, any> {
  const messages: Array<{ role: string; content: string }> = [];
  if (req.systemPrompt) messages.push({ role: 'system', content: req.systemPrompt });
  messages.push({ role: 'user', content: req.userText });
  return {
    model: req.model,
    messages,
    response_format: { type: 'json_object' },
    temperature: req.temperature ?? 0.2,
    stream: false,
  };
}

/** Parse an OpenAI-compatible chat completion into a StructuredResult (data null on bad JSON). */
export function parseChatResponse(json: any): StructuredResult {
  const raw = json?.choices?.[0]?.message?.content ?? '';
  return {
    data: safeJsonParse(raw),
    raw,
    usage: {
      tokensIn: Number(json?.usage?.prompt_tokens ?? 0),
      tokensOut: Number(json?.usage?.completion_tokens ?? 0),
    },
  };
}

/** Token counts from a @google/genai generateContent response (0 if absent). */
export function parseGeminiUsage(response: any): { tokensIn: number; tokensOut: number } {
  const m = response?.usageMetadata;
  return {
    tokensIn: Number(m?.promptTokenCount ?? 0),
    tokensOut: Number(m?.candidatesTokenCount ?? 0),
  };
}

/** Direct-Gemini provider: structured JSON via responseSchema. */
export class GeminiTextProvider implements TextProvider {
  readonly id = 'gemini';

  constructor(private ai: GoogleGenAI) {}

  async generateStructured(req: StructuredRequest): Promise<StructuredResult> {
    const text = (req.systemPrompt ? `${req.systemPrompt}\n\n` : '') + req.userText;
    const response = await this.ai.models.generateContent({
      model: req.model,
      contents: [{ role: 'user', parts: [{ text }] }],
      config: {
        responseMimeType: 'application/json',
        responseSchema: req.schema,
        temperature: req.temperature ?? 0.2,
      },
    });
    const raw = response.text ?? '';
    return { data: safeJsonParse(raw), raw, usage: parseGeminiUsage(response) };
  }
}

/** OpenAI-compatible provider (OmniRoute / Groq / NVIDIA): structured JSON via json_object mode. */
export class OmniRouteProvider implements TextProvider {
  readonly id = 'omniroute';

  constructor(private baseUrl: string, private token?: string) {}

  private async post(body: Record<string, any>): Promise<StructuredResult> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`OmniRoute HTTP ${res.status}: ${await res.text()}`);
    }
    return parseChatResponse(await res.json());
  }

  generateStructured(req: StructuredRequest): Promise<StructuredResult> {
    return this.post(buildChatBody(req));
  }
}
