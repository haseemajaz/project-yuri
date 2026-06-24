import type { ConversationTurn } from './types';

export interface MemoryStore {
  addTurn(turn: ConversationTurn): void;
  getTurns(limit?: number): ConversationTurn[];
  getByRole(role: 'user' | 'assistant'): ConversationTurn[];
  clear(): void;
  size(): number;
}