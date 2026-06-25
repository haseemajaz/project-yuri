// apps/daemon/src/activity-log.ts
export type ActivityKind = 'tool' | 'think' | 'job' | 'task' | 'mcp' | 'error' | 'system';
export type ActivityStatus = 'running' | 'ok' | 'failed' | 'info';

export interface ActivityEvent {
  id: string;
  ts: number;
  kind: ActivityKind;
  title: string;
  detail?: string;
  status: ActivityStatus;
  refId?: string;
}

const MAX = 200;

export class ActivityLog {
  private events: ActivityEvent[] = [];
  public onChange?: (e: ActivityEvent) => void;

  record(input: Omit<ActivityEvent, 'id' | 'ts'> & { id?: string; ts?: number }): ActivityEvent {
    const event: ActivityEvent = {
      id: input.id ?? crypto.randomUUID(),
      ts: input.ts ?? Date.now(),
      kind: input.kind,
      title: input.title,
      detail: input.detail,
      status: input.status,
      refId: input.refId,
    };
    this.events.push(event);
    if (this.events.length > MAX) this.events = this.events.slice(-MAX);
    this.onChange?.(event);
    return event;
  }

  update(refId: string, patch: Partial<ActivityEvent>): void {
    for (let i = this.events.length - 1; i >= 0; i--) {
      if (this.events[i].refId === refId) {
        this.events[i] = { ...this.events[i], ...patch, id: this.events[i].id, refId };
        this.onChange?.(this.events[i]);
        return;
      }
    }
  }

  list(): ActivityEvent[] {
    return [...this.events];
  }

  clear(): void {
    this.events = [];
  }
}

export const activityLog = new ActivityLog();
