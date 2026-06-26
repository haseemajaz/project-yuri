import { GoogleGenAI } from '@google/genai';
import { persistentMemory, type StoredMessage } from '@yuri/memory-engine';
import { embedText } from './recall';

export interface ExtractionResult {
  summary: string;
  factsAdded: number;
  preferencesAdded: number;
}

/**
 * Retries a Gemini call on transient errors (503 overload / 429 rate-limit) with
 * exponential backoff. Honors the server-suggested retryDelay when present.
 * Rethrows on the final attempt so callers can fall back gracefully.
 */
async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err: any) {
      const message = err?.message || String(err);
      // A per-day/per-project free-tier quota won't recover in seconds — don't
      // burn retries on it. Only retry short-lived overloads (503).
      const dailyQuota = /RESOURCE_EXHAUSTED|429|PerDay|PerProject/i.test(message);
      const transient = /UNAVAILABLE|503|high demand|overloaded/i.test(message);
      if (dailyQuota || !transient || i === attempts) throw err;
      const suggested = Number(/retryDelay"?:\s*"?(\d+)/i.exec(message)?.[1]);
      const delayMs = Number.isFinite(suggested) && suggested > 0 ? Math.min(suggested * 1000, 5000) : 500 * i;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw new Error('unreachable');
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
    const response = await withRetry(() => ai.models.generateContent({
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
    }));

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

export interface PersonProfileResult {
  /** One-line summary stored on the person row. */
  summary: string;
  /** Full markdown profile to persist at ~/.yuri/people/<id>.md. */
  profileMd: string;
}

/**
 * Distills/updates a single person's profile from the turns they spoke in a
 * conversation, merging with whatever Yuri already knew about them. Used to keep
 * each ~/.yuri/people/<id>.md current so a returning person is recognized with
 * context. Best-effort: returns null on insufficient input or any failure.
 */
export async function extractPersonProfile(
  ai: GoogleGenAI,
  model: string,
  opts: { displayName: string | null; personId: string; existingMd?: string; transcript: StoredMessage[] },
): Promise<PersonProfileResult | null> {
  const dialogue = opts.transcript
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => `${m.role === 'user' ? (opts.displayName || 'Speaker') : 'Yuri'}: ${m.content}`)
    .join('\n');
  if (dialogue.trim().length < 20) return null;

  try {
    const response = await withRetry(() => ai.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text:
                'You maintain a profile of a specific person Yuri talks to. Merge what is ' +
                'already known with anything new from this conversation. Keep it factual and ' +
                'durable (name, role, relationships, preferences, recurring topics) — drop ' +
                'transient chit-chat. Do not invent details.\n' +
                '- summary: one sentence describing who this person is to Yuri.\n' +
                '- profileMd: a concise markdown profile (headings/bullets) for this person.\n\n' +
                `KNOWN NAME: ${opts.displayName || '(unknown)'}\n\n` +
                `EXISTING PROFILE (people/${opts.personId}.md):\n${opts.existingMd?.trim() || '(none yet)'}\n\n` +
                `NEW CONVERSATION:\n${dialogue}`,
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
            profileMd: { type: 'string' },
          },
          required: ['summary', 'profileMd'],
        },
        temperature: 0.2,
      },
    }));

    const text = response.text;
    if (!text) return null;
    const parsed = JSON.parse(text) as { summary?: string; profileMd?: string };
    const profileMd = (parsed.profileMd ?? '').trim();
    if (!profileMd) return null;
    return { summary: (parsed.summary ?? '').trim(), profileMd };
  } catch (err) {
    console.error('[memory:extract] person profile failed:', err);
    return null;
  }
}
