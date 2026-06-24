import type { MemoryStore } from './memory-store';
import type { ConversationTurn } from './types';
import { DEFAULT_MEMORY_CONFIG } from './types';

export class SessionStore implements MemoryStore {
  private turns: ConversationTurn[] = [];
  private maxTurns: number;

  constructor(maxTurns?: number) {
    this.maxTurns = maxTurns ?? DEFAULT_MEMORY_CONFIG.maxTurns;
  }

  addTurn(turn: ConversationTurn): void {
    this.turns.push(turn);
    if (this.turns.length > this.maxTurns) {
      this.turns = this.turns.slice(-this.maxTurns);
    }
  }

  getTurns(limit?: number): ConversationTurn[] {
    if (limit === undefined) {
      return [...this.turns];
    }
    return this.turns.slice(-limit);
  }

  getByRole(role: 'user' | 'assistant'): ConversationTurn[] {
    return this.turns.filter((turn) => turn.role === role);
  }

  clear(): void {
    this.turns = [];
  }

  size(): number {
    return this.turns.length;
  }
}