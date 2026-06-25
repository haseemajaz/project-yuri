import { GoogleGenAI } from '@google/genai';
import { persistentMemory, type StoredMessage } from '@yuri/memory-engine';
import { embedText } from './recall';

export interface ExtractionResult {
  summary: string;
  factsAdded: number;
  preferencesAdded: number;
}

/**
 * After a conversation ends, distill durable memory from the transcript using a
 * cheap flash model: a one-line summary plus any new facts/preferences about the
 * user. Facts/preferences are embedded and upserted (dedup-aware) so the same
 * thing isn't saved every session. Returns the summary (stored on the conversation).
 *
 * Best-effort: any failure returns an empty summary and changes nothing.
 */
export async function extractAndStoreMemories(
  ai: GoogleGenAI,
  model: string,
  transcript: StoredMessage[],
): Promise<ExtractionResult> {
  const empty: ExtractionResult = { summary: '', factsAdded: 0, preferencesAdded: 0 };
  const dialogue = transcript
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => `${m.role === 'user' ? 'User' : 'Yuri'}: ${m.content}`)
    .join('\n');
  if (dialogue.trim().length < 20) return empty;

  try {
    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text:
                'You are Yuri\'s memory. Read this conversation transcript and extract durable, long-term memory about the USER (not transient chit-chat).\n' +
                '- summary: one or two sentences capturing what this conversation was about.\n' +
                '- facts: durable facts about the user, their projects, people, tools, or decisions worth remembering long-term. Empty if none.\n' +
                '- preferences: standing preferences ("always open links in Chrome", "prefers concise answers"). Empty if none.\n' +
                'Do NOT include one-off requests, greetings, or things that are only true today.\n\n' +
                `TRANSCRIPT:\n${dialogue}`,
            },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'object',
          properties: {
            summary: { type: 'string' },
            facts: { type: 'array', items: { type: 'string' } },
            preferences: { type: 'array', items: { type: 'string' } },
          },
          required: ['summary', 'facts', 'preferences'],
        },
        temperature: 0.2,
      },
    });

    const text = response.text;
    if (!text) return empty;
    const parsed = JSON.parse(text) as { summary?: string; facts?: string[]; preferences?: string[] };

    let factsAdded = 0;
    for (const fact of parsed.facts ?? []) {
      if (!fact?.trim()) continue;
      const emb = await embedText(fact);
      const { created } = persistentMemory.upsertMemory('auto_fact', fact.trim(), 'fact', emb);
      if (created) factsAdded++;
    }

    let preferencesAdded = 0;
    for (const pref of parsed.preferences ?? []) {
      if (!pref?.trim()) continue;
      const emb = await embedText(pref);
      const { created } = persistentMemory.upsertMemory('auto_preference', pref.trim(), 'preference', emb);
      if (created) preferencesAdded++;
    }

    return { summary: (parsed.summary ?? '').trim(), factsAdded, preferencesAdded };
  } catch (err) {
    console.error('[memory:extract] failed:', err);
    return empty;
  }
}
