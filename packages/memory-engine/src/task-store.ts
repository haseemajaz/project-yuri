import type { DB } from './db';
import { getDb } from './db';

export type TaskKind = 'interval' | 'timer' | 'until';
export type TaskStatus = 'running' | 'done' | 'stopped' | 'failed';

export interface TaskAction {
  /** http: probe a URL's status. ci: the latest GitHub Actions run of a repo's branch. */
  type: 'shell' | 'tool' | 'announce' | 'http' | 'ci';
  command?: string;
  toolName?: string;
  args?: Record<string, unknown>;
  text?: string;
  /** http: the URL to probe. */
  url?: string;
  /** http: the status that counts as success (default 200). */
  expectStatus?: number;
  /** ci: the repository folder. */
  repoPath?: string;
  /** ci: the branch (default: the one checked out). */
  branch?: string;
}

export interface StopWhen {
  contains?: string;
  matches?: string;
  exitZero?: boolean;
  changed?: boolean;
}

export interface BackgroundTask {
  id: string;
  label: string;
  kind: TaskKind;
  everySeconds?: number;
  fireAtMs?: number;
  action: TaskAction;
  stopWhen?: StopWhen;
  speak: boolean;
  status: TaskStatus;
  createdAt: number;
}

export class TaskStore {
  private db: DB;
  constructor(db: DB = getDb()) { this.db = db; }

  save(t: BackgroundTask): void {
    this.db.prepare(
      `INSERT OR REPLACE INTO tasks (id,label,kind,every_seconds,fire_at_ms,action_json,stop_when_json,speak,status,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      t.id, t.label, t.kind, t.everySeconds ?? null, t.fireAtMs ?? null,
      JSON.stringify(t.action), t.stopWhen ? JSON.stringify(t.stopWhen) : null,
      t.speak ? 1 : 0, t.status, t.createdAt,
    );
  }

  updateStatus(id: string, status: TaskStatus): void {
    this.db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, id);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  }

  listByStatus(status: TaskStatus): BackgroundTask[] {
    return (this.db.prepare('SELECT * FROM tasks WHERE status = ?').all(status) as any[]).map(rowToTask);
  }

  listAll(): BackgroundTask[] {
    return (this.db.prepare('SELECT * FROM tasks').all() as any[]).map(rowToTask);
  }
}

function rowToTask(r: any): BackgroundTask {
  return {
    id: r.id, label: r.label, kind: r.kind,
    everySeconds: r.every_seconds ?? undefined, fireAtMs: r.fire_at_ms ?? undefined,
    action: JSON.parse(r.action_json), stopWhen: r.stop_when_json ? JSON.parse(r.stop_when_json) : undefined,
    speak: r.speak === 1, status: r.status, createdAt: r.created_at,
  };
}
