import { persistentMemory, type StoredMessage } from '@yuri/memory-engine';
import type { TextProvider } from '../providers/text-provider';
import { embedText } from './recall';

export interface ExtractionResult {
  summary: string;
  factsAdded: number;
  preferencesAdded: number;
  /** The updated "where we left off" note (markdown), or '' if none came back. */
  state: string;
}

/**
 * Retries a provider call on transient errors (503 overload / 429 rate-limit) with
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

const MEMORY_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    facts: { type: 'array', items: { type: 'string' } },
    preferences: { type: 'array', items: { type: 'string' } },
    state: { type: 'string' },
  },
  required: ['summary', 'facts', 'preferences', 'state'],
};

/** What the working-state note is merged FROM: the last note, and what the
 *  background agents did since. Both optional — a first run has neither. */
export interface ExtractionContext {
  previousState?: string;
  recentWork?: string;
}

/**
 * After a conversation ends, distill durable memory from the transcript via the active
 * text provider: a one-line summary plus any new facts/preferences about the user.
 * Facts/preferences are embedded and upserted (dedup-aware). Returns the summary.
 *
 * Best-effort: any failure (or unparseable output) returns an empty summary and changes nothing.
 * Provider-agnostic — Gemini uses responseSchema, OpenAI-compatible providers use the JSON-shape
 * hint baked into the prompt below.
 */
export async function extractAndStoreMemories(
  provider: TextProvider,
  model: string,
  transcript: StoredMessage[],
  ctx: ExtractionContext = {},
): Promise<ExtractionResult> {
  const empty: ExtractionResult = { summary: '', factsAdded: 0, preferencesAdded: 0, state: '' };
  const dialogue = transcript
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => `${m.role === 'user' ? 'User' : 'Yuri'}: ${m.content}`)
    .join('\n');
  if (dialogue.trim().length < 20) return empty;

  try {
    const result = await withRetry(() => provider.generateStructured({
      model,
      userText:
        'You are Yuri\'s memory. Read this conversation transcript and extract durable, long-term memory about the USER (not transient chit-chat).\n' +
        '- summary: two to four sentences on what this conversation was about — name the projects, files, features and decisions involved, so it is useful months later.\n' +
        '- facts: durable facts about the user, their projects, people, tools, or decisions worth remembering long-term. Empty if none.\n' +
        '- preferences: standing preferences ("always open links in Chrome", "prefers concise answers"). Empty if none.\n' +
        'Do NOT include one-off requests, greetings, or things that are only true today.\n' +
        '- state: the UPDATED "where we left off" note Yuri reads at the start of her next session, so the user never has to re-explain. ' +
        'Merge the PREVIOUS NOTE with this conversation and the recent agent work: keep what is still true, update what changed, drop what is finished or stale. ' +
        'Markdown with exactly these sections, each a few short bullets: "## Current focus", "## Open threads", "## Decisions", "## Next steps". ' +
        'Concrete (project names, file paths, feature names, who/what is blocked). Under 250 words. If there is nothing worth carrying over, return the previous note unchanged.\n' +
        'Respond ONLY with a JSON object of shape {"summary": string, "facts": string[], "preferences": string[], "state": string}.\n\n' +
        `PREVIOUS NOTE:\n${ctx.previousState?.trim() || '(none yet)'}\n\n` +
        `RECENT AGENT WORK:\n${ctx.recentWork?.trim() || '(none)'}\n\n` +
        `TRANSCRIPT:\n${dialogue}`,
      schema: MEMORY_SCHEMA,
      temperature: 0.2,
    }));

    const parsed = result.data as { summary?: string; facts?: string[]; preferences?: string[]; state?: string } | null;
    if (!parsed) return empty;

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

    return { summary: (parsed.summary ?? '').trim(), factsAdded, preferencesAdded, state: (parsed.state ?? '').trim() };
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

const PROFILE_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    profileMd: { type: 'string' },
  },
  required: ['summary', 'profileMd'],
};

/**
 * Distills/updates a single person's profile from the turns they spoke in a
 * conversation, merging with whatever Yuri already knew about them. Best-effort:
 * returns null on insufficient input, unparseable output, or any failure.
 */
export async function extractPersonProfile(
  provider: TextProvider,
  model: string,
  opts: { displayName: string | null; personId: string; existingMd?: string; transcript: StoredMessage[] },
): Promise<PersonProfileResult | null> {
  const dialogue = opts.transcript
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => `${m.role === 'user' ? (opts.displayName || 'Speaker') : 'Yuri'}: ${m.content}`)
    .join('\n');
  if (dialogue.trim().length < 20) return null;

  try {
    const result = await withRetry(() => provider.generateStructured({
      model,
      userText:
        'You maintain a profile of a specific person Yuri talks to. Merge what is ' +
        'already known with anything new from this conversation. Keep it factual and ' +
        'durable (name, role, relationships, preferences, recurring topics) — drop ' +
        'transient chit-chat. Do not invent details.\n' +
        '- summary: one sentence describing who this person is to Yuri.\n' +
        '- profileMd: a concise markdown profile (headings/bullets) for this person.\n' +
        'Respond ONLY with a JSON object of shape {"summary": string, "profileMd": string}.\n\n' +
        `KNOWN NAME: ${opts.displayName || '(unknown)'}\n\n` +
        `EXISTING PROFILE (people/${opts.personId}.md):\n${opts.existingMd?.trim() || '(none yet)'}\n\n` +
        `NEW CONVERSATION:\n${dialogue}`,
      schema: PROFILE_SCHEMA,
      temperature: 0.2,
    }));

    const parsed = result.data as { summary?: string; profileMd?: string } | null;
    if (!parsed) return null;
    const profileMd = (parsed.profileMd ?? '').trim();
    if (!profileMd) return null;
    return { summary: (parsed.summary ?? '').trim(), profileMd };
  } catch (err) {
    console.error('[memory:extract] person profile failed:', err);
    return null;
  }
}
