import type { EventBus, AgentEvent } from './types';

type Handler = (event: AgentEvent) => void;

export class EventBusImpl implements EventBus {
  private handlers = new Map<string, Set<Handler>>();

  emit(event: AgentEvent): void {
    const handlers = this.handlers.get(event.type);
    if (handlers) {
      for (const handler of handlers) {
        try {
          handler(event);
        } catch (error) {
          console.error(`[EventBus] Error in handler for ${event.type}:`, error);
        }
      }
    }
  }

  on(type: string, handler: Handler): void {
    if (!this.handlers.has(type)) {
      this.handlers.set(type, new Set());
    }
    this.handlers.get(type)!.add(handler);
  }

  off(type: string, handler: Handler): void {
    const handlers = this.handlers.get(type);
    if (handlers) {
      handlers.delete(handler);
      if (handlers.size === 0) {
        this.handlers.delete(type);
      }
    }
  }

  once(type: string, handler: Handler): void {
    const onceHandler: Handler = (event) => {
      this.off(type, onceHandler);
      handler(event);
    };
    this.on(type, onceHandler);
  }
}

export const eventBus = new EventBusImpl();