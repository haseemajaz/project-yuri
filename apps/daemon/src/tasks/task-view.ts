// apps/daemon/src/tasks/task-view.ts
//
// How a running background task reads on the Routines page ("Running tasks"): what it checks and
// how often, in words. Pure — the scheduler hands over its live tasks and this only describes them.

import type { BackgroundTask, TaskAction, TaskKind } from '@yuri/memory-engine';

export interface TaskView {
  id: string; label: string; kind: TaskKind; check: string; cadence: string; startedAt: number; fireAtMs?: number;
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function basename(p: string): string {
  const parts = p.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

export function describeTaskCheck(a: TaskAction): string {
  switch (a.type) {
    case 'shell': return `runs \`${clip(a.command ?? '', 80)}\``;
    case 'http': return `checks ${a.url ?? ''} for ${a.expectStatus ?? 200}`;
    case 'ci': return `CI on ${basename(a.repoPath ?? '')} (${a.branch ?? 'current branch'})`;
    case 'tool': return `calls ${a.toolName ?? ''}`;
    case 'announce': return `says "${clip(a.text ?? '', 60)}"`;
    default: return String((a as { type?: unknown }).type ?? 'unknown');
  }
}

function every(seconds: number | undefined): string {
  const s = seconds ?? 0;
  if (s < 60) return `every ${s}s`;
  const min = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `every ${min} min ${rest}s` : `every ${min} min`;
}

function localHhMm(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function describeTaskCadence(t: BackgroundTask): string {
  if (t.kind === 'timer') return t.fireAtMs === undefined ? 'once' : `once at ${localHhMm(t.fireAtMs)}`;
  if (t.kind === 'until') return `${every(t.everySeconds)} until done`;
  return every(t.everySeconds);
}

export function taskView(t: BackgroundTask): TaskView {
  const v: TaskView = {
    id: t.id, label: t.label, kind: t.kind, check: describeTaskCheck(t.action), cadence: describeTaskCadence(t),
    startedAt: t.createdAt,
  };
  if (t.fireAtMs !== undefined) v.fireAtMs = t.fireAtMs;
  return v;
}
