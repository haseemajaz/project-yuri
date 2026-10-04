import { describe, it, expect } from 'vitest';
import { parseGeminiUsage } from './text-provider';

describe('parseGeminiUsage', () => {
  it('extracts prompt/candidate token counts, defaulting to 0', () => {
    expect(parseGeminiUsage({ usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 3 } }))
      .toEqual({ tokensIn: 12, tokensOut: 3 });
    expect(parseGeminiUsage({})).toEqual({ tokensIn: 0, tokensOut: 0 });
  });
});
