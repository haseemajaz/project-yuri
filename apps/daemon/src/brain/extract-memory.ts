import { persistentMemory, LESSON_TEXT_CAP, type StoredMessage } from '@yuri/memory-engine';
import type { TextProvider } from '../providers/text-provider';
import { embedText } from './recall';
import { isDailyQuota, isOverloaded } from './transient';
import { duplicatesRoutine } from '../routines/memory-guard';

export interface ExtractionResult {
  /** False when the pass did not run to a usable result (error, quota, busy, or an
   *  unparseable reply). True for a parsed reply and for a dialogue too short to bother with. */
  ok: boolean;
  summary: string;
  factsAdded: number;
  preferencesAdded: number;
  /** The updated "where we left off" note (markdown), or '' if none came back. */
  state: string;
  /** Nothing was extracted because every text model was overloaded (503) — worth
   *  trying again in a few minutes, unlike a quota or parse failure. */
  busy?: boolean;
  /** The daily / per-project free-tier quota was hit — will not clear for hours. */
  quota?: boolean;
  /** The model replied, but the reply was not the JSON shape we asked for. */
  parseFailed?: boolean;
  /** New durable notes about the projects that were touched. */
  projectNotes: ProjectNoteUpdate[];
  /** Corrected approaches for Yuri herself ("Deploy with pnpm, not npm."), from the same call;
   *  the caller records them as `spoken` lessons. */
  lessons: string[];
}

export interface ProjectNoteUpdate { project: string; note: string; bullets: string[] }

/**
 * Retries a provider call on a transient 503 overload (never a daily-quota 429) with
 * exponential backoff. Honors the server-suggested retryDelay when present.
 * Rethrows on the final attempt so callers can fall back gracefully.
 */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err: any) {
      const message = err?.message || String(err);
      // A per-day/per-project free-tier quota won't recover in seconds — don't
      // burn retries on it. Only retry short-lived overloads (503).
      const transient = /UNAVAILABLE|503|high demand|overloaded/i.test(message);
      if (isDailyQuota(err) || !transient || i === attempts) throw err;
      const suggested = Number(/retryDelay"?:\s*"?(\d+)/i.exec(message)?.[1]);
      const delayMs = Number.isFinite(suggested) && suggested > 0 ? Math.min(suggested * 1000, 5000) : 500 * i;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw new Error('unreachable');
}

/** At most this many lessons from one extraction run: a correction is rare, a flood is noise. */
const MAX_LESSONS_PER_RUN = 5;

const MEMORY_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    facts: { type: 'array', items: { type: 'string' } },
    preferences: { type: 'array', items: { type: 'string' } },
    state: { type: 'string' },
    projectNotes: {
      type: 'array',
      items: {
        type: 'object',
        properties: { project: { type: 'string' }, note: { type: 'string' }, bullets: { type: 'array', items: { type: 'string' } } },
        required: ['project', 'note', 'bullets'],
      },
    },
    // Not required: a reply without it (an older model, a provider that drops it) still parses.
    lessons: { type: 'array', items: { type: 'string' } },
  },
  required: ['summary', 'facts', 'preferences', 'state', 'projectNotes'],
};

/** What the working-state note is merged FROM: the last note, and what the
 *  background agents did since. Both optional — a first run has neither. */
export interface ExtractionContext {
  previousState?: string;
  recentWork?: string;
  projects?: Array<{ slug: string; name: string; known: string }>;
  /** Enabled routines. A preference restating one ("check my mail every morning") is a promise
   *  the routine already keeps — stored as memory it would drift from the routine's real schedule. */
  activeRoutines?: Array<{ name: string; instruction: string }>;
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
  const empty: ExtractionResult = { ok: true, summary: '', factsAdded: 0, preferencesAdded: 0, state: '', projectNotes: [], lessons: [] };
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
        '- facts: durable facts about the user, their projects, people, tools, or decisions worth remembering long-term. ' +
        'Prioritize these signal types: ' +
        '(a) Decisions & rationale — WHY something was chosen, naming the rejected alternative. ' +
        '(b) Blockers & open questions — anything unresolved that will matter next session. ' +
        '(c) Mental model corrections — when the user corrected Yuri or revealed how something actually works. ' +
        '(d) Technical facts — concrete, durable knowledge (file paths, versions, credential locations, architecture). ' +
        'Empty if none.\n' +
        '- preferences: standing preferences ("always open links in Chrome", "prefers concise answers"). Empty if none. Never a future or repeating request ("every morning at 9, check my mail") — that is a routine, not a preference.\n' +
        'Do NOT extract: greetings, small talk, one-off arithmetic, questions Yuri answered in full and the user accepted, compliments, or anything the user would not want recalled next week.\n' +
        '- state: the UPDATED "where we left off" note Yuri reads at the start of her next session, so the user never has to re-explain. ' +
        'Merge the PREVIOUS NOTE with this conversation and the recent agent work: keep what is still true, update what changed, drop what is finished or stale. ' +
        'Markdown with exactly these sections, each a few short bullets: ' +
        '"## Current focus" — name the exact file, feature, or branch being worked on. ' +
        '"## Open threads" — each must state WHO or WHAT is blocking and the CONCRETE next action. ' +
        '"## Decisions" — each must name the alternative rejected and WHY. ' +
        '"## Next steps" — each must be a single sentence someone could execute cold, with commands or file paths. ' +
        'Quality gate: if a bullet could apply to any project or any user, it is too vague — rewrite it with specific names, file paths, branch names, and concrete actions. ' +
        'Under 250 words. If there is nothing worth carrying over, return the previous note unchanged.\n' +
        '- projectNotes: NEW durable knowledge about the code projects listed under PROJECTS TOUCHED — how the code is built (note "architecture"), rules and style (note "conventions"), choices made and why (note "decisions"), traps and their fixes (note "gotchas"), or a short topic name for anything else. Each bullet one self-contained line naming files or commands. Skip anything already listed under KNOWN for that project, anything transient, and any project not listed. Empty array if none.\n' +
        '- lessons: ONLY when the user corrected HOW Yuri should do something ("no, deploy with pnpm not npm", "don\'t read me the whole diff"), one imperative line per correction, written as advice to Yuri herself ("Deploy with pnpm, not npm."). Not facts about the user (those are facts), not one-off requests. Empty array if none — most conversations have none.\n' +
        'Respond ONLY with a JSON object of shape {"summary": string, "facts": string[], "preferences": string[], "state": string, "projectNotes": {"project": string, "note": string, "bullets": string[]}[], "lessons": string[]}.\n\n' +
        `PREVIOUS NOTE:\n${ctx.previousState?.trim() || '(none yet)'}\n\n` +
        `RECENT AGENT WORK:\n${ctx.recentWork?.trim() || '(none)'}\n\n` +
        (ctx.activeRoutines?.length
          ? `ACTIVE ROUTINES (do not store preferences that restate these):\n${ctx.activeRoutines.map((r) => `- ${JSON.stringify(r.name.replace(/\s+/g, ' ').slice(0, 60))}: ${JSON.stringify(r.instruction.replace(/\s+/g, ' ').slice(0, 200))}`).join('\n')}\n\n`
          : '') +
        `PROJECTS TOUCHED:\n${ctx.projects?.length ? ctx.projects.map((p) => `- ${p.slug} (${p.name})\n  KNOWN:\n${p.known.split('\n').map((l) => `    ${l}`).join('\n')}`).join('\n') : '(none — return an empty projectNotes)'}\n\n` +
        `TRANSCRIPT:\n${dialogue}`,
      schema: MEMORY_SCHEMA,
      temperature: 0.2,
    }));

    const parsed = result.data as { summary?: string; facts?: string[]; preferences?: string[]; state?: string; projectNotes?: ProjectNoteUpdate[]; lessons?: unknown } | null;
    if (!parsed) return { ...empty, ok: false, parseFailed: true, busy: false, quota: false };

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
      // The prompt asks for this too; this makes it true when the model ignores it.
      if (duplicatesRoutine(pref, ctx.activeRoutines ?? [])) continue;
      const emb = await embedText(pref);
      const { created } = persistentMemory.upsertMemory('auto_preference', pref.trim(), 'preference', emb);
      if (created) preferencesAdded++;
    }

    const allowed = new Set((ctx.projects ?? []).map((p) => p.slug));
    const projectNotes = (parsed.projectNotes ?? [])
      .filter((u) => allowed.has(u?.project) && typeof u.note === 'string' && Array.isArray(u.bullets))
      .map((u) => ({ project: u.project, note: u.note.trim(), bullets: u.bullets.filter((b) => typeof b === 'string' && b.trim()) }))
      // log.md is written by the daemon when jobs finish; bullets merged into it would corrupt its entries.
      .filter((u) => u.note && u.note.toLowerCase() !== 'log' && u.bullets.length);

    // A bad row drops silently: lessons are a bonus on this call, never a reason to fail it.
    const lessons = (Array.isArray(parsed.lessons) ? parsed.lessons : [])
      .filter((l): l is string => typeof l === 'string' && !!l.trim())
      .map((l) => l.trim().slice(0, LESSON_TEXT_CAP))
      .slice(0, MAX_LESSONS_PER_RUN);

    return { ok: true, summary: (parsed.summary ?? '').trim(), factsAdded, preferencesAdded, state: (parsed.state ?? '').trim(), projectNotes, lessons };
  } catch (err) {
    const busy = isOverloaded(err);
    const quota = isDailyQuota(err);
    console.error(`[memory:extract] failed${busy ? ' (models overloaded — will retry later)' : ''}${quota ? ' (daily quota hit)' : ''}:`, err);
    return { ...empty, ok: false, busy, quota };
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
