export type { MemoryStore } from './memory-store';
export { SessionStore } from './session-store';
export type { ConversationTurn, MemoryConfig } from './types';
export { DEFAULT_MEMORY_CONFIG } from './types';

// SQLite-backed durable memory + conversation history.
export { openDb, getDb } from './db';
export type { DB } from './db';
export {
  createGeminiEmbedder,
  cosineSim,
  vecToBlob,
  blobToVec,
} from './embeddings';
export type { Embedder } from './embeddings';
export { ConversationStore } from './conversation-store';
export type {
  MessageRole,
  StoredMessage,
  ConversationSummary,
  ConversationMeta,
  SemanticHit,
} from './conversation-store';

export * from './persistent-store';

export { PersonStore } from './person-store';
export type { Person, IdentifyResult } from './person-store';

export { TaskStore } from './task-store';
export { WorkLogStore, OUTCOME_CAP } from './work-log-store';
export type { WorkLogEntry } from './work-log-store';
export type { TaskKind, TaskStatus, TaskAction, StopWhen, BackgroundTask } from './task-store';

export { UsageStore, usageDayKey } from './usage-store';
export type { ModelUsage, UsageDelta } from './usage-store';
