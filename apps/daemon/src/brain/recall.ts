import {
  ConversationStore,
  persistentMemory,
  createGeminiEmbedder,
  type Embedder,
  type StoredMessage,
} from '@yuri/memory-engine';

/**
 * Shared recall service: turns text into embeddings and gathers the context
 * (relevant memories + relevant past messages + recent transcript) that gets
 * fed to the opencode "thinker" brain. Configured once at daemon startup.
 */

let embedder: Embedder | null = null;
let conversationStore: ConversationStore | null = null;
let getConversationId: () => string | undefined = () => undefined;
let onUsage: (() => void) | undefined;
let embedOverride: ((text: string) => Promise<Float32Array | null>) | undefined;

export function configureRecall(opts: {
  apiKey?: string;
  conversationStore: ConversationStore;
  getConversationId: () => string | undefined;
  /** Called once per successful embedding request (for quota metering). */
  onUsage?: () => void;
  /** Pooled embedder (rotates Gemini keys). When set, used instead of the single-key embedder. */
  embed?: (text: string) => Promise<Float32Array | null>;
}): void {
  embedder = opts.apiKey ? createGeminiEmbedder(opts.apiKey) : null;
  conversationStore = opts.conversationStore;
  getConversationId = opts.getConversationId;
  onUsage = opts.onUsage;
  embedOverride = opts.embed;
}

/** Embed text for storage/search. Returns null if no embedder or on failure. */
export async function embedText(text: string): Promise<Float32Array | null> {
  if (embedOverride) return embedOverride(text); // pooled path self-meters
  if (!embedder) return null;
  const vec = await embedder.embed(text);
  if (vec) onUsage?.();
  return vec;
}

function dedupeById(messages: StoredMessage[]): StoredMessage[] {
  const seen = new Set<string>();
  const out: StoredMessage[] = [];
  for (const m of messages) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

/**
 * Assemble a context block for a reasoning request. Combines:
 * - standing preferences + semantically-relevant facts,
 * - semantically- and keyword-relevant past messages across all conversations,
 * - the recent transcript of the current conversation.
 */
export async function gatherContext(query: string): Promise<string> {
  const sections: string[] = [];

  // Memories: always include preferences (small, always relevant) + relevant facts.
  const prefs = persistentMemory.getPreferences();
  if (prefs.length > 0) {
    sections.push(
      'Known preferences:\n' + prefs.map((p) => `- ${p.content}`).join('\n'),
    );
  }

  const qVec = await embedText(query);
  if (qVec) {
    const factHits = persistentMemory
      .searchSemantic(qVec, 5)
      .filter((h) => h.score > 0.55 && h.entry.type !== 'preference');
    if (factHits.length > 0) {
      sections.push(
        'Relevant things I remember:\n' +
          factHits.map((h) => `- ${h.entry.content}`).join('\n'),
      );
    }
  }

  // Past messages: semantic + keyword recall across all history.
  if (conversationStore) {
    const semantic = qVec ? conversationStore.searchSemantic(qVec, 5).map((h) => h.message) : [];
    const keyword = conversationStore.searchKeyword(query, 5);
    const relevant = dedupeById([...semantic, ...keyword])
      .sort((a, b) => a.ts - b.ts)
      .slice(0, 8);
    if (relevant.length > 0) {
      sections.push(
        'Relevant snippets from past conversations:\n' +
          relevant.map((m) => `[${m.role}] ${m.content}`).join('\n'),
      );
    }

    // Recent transcript of the current conversation.
    const convId = getConversationId();
    if (convId) {
      const recent = conversationStore.getRecentMessages(convId, 8);
      if (recent.length > 0) {
        sections.push(
          'Current conversation so far:\n' +
            recent.map((m) => `[${m.role}] ${m.content}`).join('\n'),
        );
      }
    }
  }

  return sections.join('\n\n');
}
