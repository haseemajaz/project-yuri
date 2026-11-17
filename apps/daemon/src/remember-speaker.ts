import type { Person, PersonStore } from '@yuri/memory-engine';
import type { CurrentPerson } from './system-instruction';

/** How recent the last clip must be to bind a name to it. */
export const REMEMBER_VOICE_FRESH_MS = 30_000;

export interface LastVoice {
  embedding: Float32Array;
  at: number;
  /** The speaker model that made `embedding`. */
  model: string;
  /** Where that clip was enrolled, if it was. */
  enrolledTo?: { personId: string; voiceprintId: string };
}

export interface RememberOutcome {
  /** Said back to the model as the tool result. */
  result: string;
  /** Who she is speaking with now (unchanged when nothing was saved). */
  current: CurrentPerson | undefined;
  /** People rows changed — the memory graph should refresh. */
  changed: boolean;
}

type Store = Pick<PersonStore, 'findByName' | 'setName' | 'mergeInto' | 'get' | 'create' | 'addVoiceprint' | 'deleteVoiceprint' | 'setPronouns'>;

const toCurrent = (p: Person): CurrentPerson => ({ id: p.id, displayName: p.displayName, isNew: false, pronouns: p.pronouns });
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Bind a spoken name to the current voice WITHOUT ever renaming someone already named.
 *
 * On 2026-11-16 "Rusha" was saved, then Ritu's voice matched Rusha's row and "Ritu"
 * overwrote it: two people, one voiceprint. Now:
 *  - an unnamed voice takes the name, or is merged into the person who already has it;
 *  - a voice that matched someone ELSE by name was misidentified: its last clip is moved
 *    off that person and onto the named one (created if new);
 *  - the owner's voice is never handed to another name (they were likely introducing someone).
 */
export function rememberSpeaker(
  store: Store,
  name: string,
  current: CurrentPerson | undefined,
  lastVoice: LastVoice | undefined,
  now: number,
): RememberOutcome {
  const keep = { current, changed: false };
  const trimmed = name.trim();
  if (!current) {
    return { ...keep, result: "I can't tell whose voice this is yet (voice recognition may be off), so I can't bind that name to a voice." };
  }
  const person = store.get(current.id);
  if (!person) return { ...keep, result: "I lost track of whose voice that was. Ask them to say a sentence and tell me again." };
  const existing = store.findByName(trimmed);

  if (!person.displayName) {
    if (existing && existing.id !== person.id) {
      store.mergeInto(existing.id, [person.id]);
      const merged = store.get(existing.id)!;
      return { result: `Got it — that was ${merged.displayName}. I've added this voice to what I know of them.`, current: toCurrent(merged), changed: true };
    }
    store.setName(person.id, trimmed);
    return { result: `Saved — I'll remember your voice, ${trimmed}.`, current: { ...current, displayName: trimmed, isNew: false }, changed: true };
  }

  if (same(person.displayName, trimmed)) {
    return { ...keep, result: `I already know this voice as ${person.displayName}.` };
  }

  // The voice matched a DIFFERENT named person.
  if (person.isOwner) {
    return {
      ...keep,
      result: `That voice sounds like ${person.displayName}, so I haven't renamed them. If ${trimmed} is someone else, ask them to say their name themselves.`,
    };
  }
  if (!lastVoice || now - lastVoice.at > REMEMBER_VOICE_FRESH_MS) {
    return { ...keep, result: `I'd matched this voice to ${person.displayName}. Ask ${trimmed} to say a full sentence, then tell me their name again.` };
  }

  // Misidentified: take the clip back from the wrong person, give it to the right one.
  if (lastVoice.enrolledTo?.personId === person.id) store.deleteVoiceprint(lastVoice.enrolledTo.voiceprintId);
  const target = existing ?? store.create({ displayName: trimmed, embedding: null });
  store.addVoiceprint(target.id, lastVoice.embedding, lastVoice.model);
  const fresh = store.get(target.id)!;
  return {
    result: `Saved — I'd mixed your voice up with ${person.displayName}. I'll tell you apart now, ${fresh.displayName}.`,
    current: toCurrent(fresh),
    changed: true,
  };
}

/** "she/her", "he/him", "they/them" or what the person said — short, one line, printable. */
export function cleanPronouns(raw: string): string | null {
  const p = raw.replace(/\s+/g, ' ').trim();
  if (!p || p.length > 30 || /[^\p{L}\p{M}\s/,'-]/u.test(p)) return null;
  return p;
}

/**
 * Save how a person is referred to — only ever what was SAID (by them or the user),
 * never a guess from their voice or name. `who` names someone already known; without
 * it, the person speaking now.
 */
export function rememberPronouns(
  store: Store,
  pronouns: string,
  who: string | undefined,
  current: CurrentPerson | undefined,
): RememberOutcome {
  const keep = { current, changed: false };
  const clean = cleanPronouns(pronouns);
  if (!clean) return { ...keep, result: 'Pronouns should be short, like "she/her", "he/him" or "they/them".' };
  const target = who?.trim() ? store.findByName(who) : current ? store.get(current.id) : null;
  if (!target) {
    return { ...keep, result: who?.trim() ? `I don't know anyone called ${who.trim()} yet.` : "I can't tell whose voice this is yet, so I can't save that." };
  }
  store.setPronouns(target.id, clean);
  const label = target.displayName ?? 'this voice';
  return {
    result: `Saved — I'll refer to ${label} as ${clean}.`,
    current: current && current.id === target.id ? { ...current, pronouns: clean } : current,
    changed: true,
  };
}
