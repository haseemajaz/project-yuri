import type { EventBus } from './types';
import type { AgentEvent } from '@yuri/shared-types';
import { EventBusImpl } from './event-bus';

export abstract class BaseAgent {
  protected bus: EventBus;
  abstract readonly name: string;

  constructor(bus?: EventBus) {
    this.bus = bus ?? new EventBusImpl();
  }

  abstract initialize(): Promise<void>;
  abstract shutdown(): Promise<void>;
  abstract subscribeEvents(): void;

  protected emit(event: AgentEvent): void {
    this.bus.emit(event);
  }

  protected on(type: string, handler: (event: AgentEvent) => void): void {
    this.bus.on(type, handler);
  }

  protected off(type: string, handler: (event: AgentEvent) => void): void {
    this.bus.off(type, handler);
  }
}