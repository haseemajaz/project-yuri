export interface ConversationTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  audioRef?: string;
}

export interface MemoryConfig {
  maxTurns: number;
}

export const DEFAULT_MEMORY_CONFIG: MemoryConfig = {
  maxTurns: 100,
};