import type { AgentEvent, AnyAgentEvent } from '@yuri/shared-types';

export type { AgentEvent, AnyAgentEvent } from '@yuri/shared-types';

export interface EventBus {
  emit(event: AgentEvent): void;
  on(type: string, handler: (event: AgentEvent) => void): void;
  off(type: string, handler: (event: AgentEvent) => void): void;
  once(type: string, handler: (event: AgentEvent) => void): void;
}