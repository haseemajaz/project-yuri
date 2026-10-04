import { GoogleGenAI } from '@google/genai';

/** A request to generate a structured (JSON) result from a text prompt. */
export interface StructuredRequest {
  model: string;
  systemPrompt?: string;
  userText: string;
  /** Gemini-style responseSchema. */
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
