// The one path that saves a memory note — shared by the Live `save_memory` tool and the user's own
// agents' `yuri_remember`, so both get the same schedule guard and embedding. No model generation call.
import { persistentMemory } from '@yuri/memory-engine';
import { embedText } from '../brain/recall';
import { isScheduledRequest } from '../routines/memory-guard';

export const SCHEDULE_REFUSAL = 'This is a future or repeating request — use create_routine, not a memory note.';

export interface SaveMemoryDeps {
  embed(text: string): Promise<number[] | undefined | null> | number[] | undefined | null;
  add(key: string, content: string, type: string, status: undefined, embedding: any): unknown;
}

const defaults: SaveMemoryDeps = {
  embed: (t) => embedText(t) as any,
  add: (key, content, type, status, emb) => persistentMemory.addMemory(key, content, type as any, status, emb),
};

export async function saveMemoryFor(
  content: string,
  key: string,
  type: string,
  deps: SaveMemoryDeps = defaults,
): Promise<{ ok: true; memory: unknown } | { ok: false; error: string }> {
  // A future or repeating request saved as a note is a promise nothing keeps.
  if ((type === 'preference' || type === 'task') && isScheduledRequest(content)) return { ok: false, error: SCHEDULE_REFUSAL };
  const emb = await deps.embed(content);
  return { ok: true, memory: deps.add(key, content, type, undefined, emb) };
}
