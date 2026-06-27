import { describe, it, expect } from 'vitest';
import { buildChatBody, parseChatResponse, parseGeminiUsage } from './text-provider';

describe('buildChatBody (OpenAI-compatible)', () => {
  it('includes a system message before the user message when a system prompt is given', () => {
    const body = buildChatBody({ model: 'groq/x', systemPrompt: 'be terse', userText: 'hi', schema: {} });
    expect(body.model).toBe('groq/x');
    expect(body.messages).toEqual([
      { role: 'system', content: 'be terse' },
      { role: 'user', content: 'hi' },
    ]);
  });

  it('omits the system message when no system prompt is given, and forces non-streaming JSON', () => {
    const body = buildChatBody({ model: 'groq/x', userText: 'hi', schema: {} });
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.stream).toBe(false);
  });

  it('defaults temperature to 0.2 and respects an override', () => {
    expect(buildChatBody({ model: 'm', userText: 'x', schema: {} }).temperature).toBe(0.2);
    expect(buildChatBody({ model: 'm', userText: 'x', schema: {}, temperature: 0 }).temperature).toBe(0);
  });
});

describe('parseChatResponse', () => {
  it('parses JSON content and reads usage from prompt/completion tokens', () => {
    const r = parseChatResponse({
      choices: [{ message: { content: '{"summary":"ok","facts":[]}' } }],
      usage: { prompt_tokens: 40, completion_tokens: 5 },
    });
    expect(r.data).toEqual({ summary: 'ok', facts: [] });
    expect(r.usage).toEqual({ tokensIn: 40, tokensOut: 5 });
  });

  it('returns data=null but preserves raw on invalid JSON', () => {
    const r = parseChatResponse({ choices: [{ message: { content: 'not json' } }] });
    expect(r.data).toBeNull();
    expect(r.raw).toBe('not json');
    expect(r.usage).toEqual({ tokensIn: 0, tokensOut: 0 });
  });
});

describe('parseGeminiUsage', () => {
  it('extracts prompt/candidate token counts, defaulting to 0', () => {
    expect(parseGeminiUsage({ usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 3 } }))
      .toEqual({ tokensIn: 12, tokensOut: 3 });
    expect(parseGeminiUsage({})).toEqual({ tokensIn: 0, tokensOut: 0 });
  });
});
