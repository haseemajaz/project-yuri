// apps/daemon/src/tasks/task-view.test.ts
import { describe, it, expect } from 'vitest';
import type { BackgroundTask, TaskAction } from '@yuri/memory-engine';
import { describeTaskCadence, describeTaskCheck, taskView } from './task-view';

const task = (over: Partial<BackgroundTask>): BackgroundTask => ({
  id: 'task_1', label: 'watch', kind: 'interval', everySeconds: 10,
  action: { type: 'announce', text: 'hi' }, speak: true, status: 'running', createdAt: 1000, ...over,
});

describe('describeTaskCheck', () => {
  it('shell runs the command, clipped at 80 chars', () => {
    expect(describeTaskCheck({ type: 'shell', command: 'pnpm test' })).toBe('runs `pnpm test`');
    const long = 'x'.repeat(100);
    const out = describeTaskCheck({ type: 'shell', command: long });
    expect(out).toBe(`runs \`${'x'.repeat(79)}…\``);
  });
  it('http checks the url for its expected status (default 200)', () => {
    expect(describeTaskCheck({ type: 'http', url: 'https://a.dev' })).toBe('checks https://a.dev for 200');
    expect(describeTaskCheck({ type: 'http', url: 'https://a.dev', expectStatus: 204 })).toBe('checks https://a.dev for 204');
  });
  it('ci names the repo folder and branch', () => {
    expect(describeTaskCheck({ type: 'ci', repoPath: '/Users/a/Projects/yuri', branch: 'main' })).toBe('CI on yuri (main)');
    expect(describeTaskCheck({ type: 'ci', repoPath: '/Users/a/Projects/yuri/' })).toBe('CI on yuri (current branch)');
  });
  it('tool names the tool', () => {
    expect(describeTaskCheck({ type: 'tool', toolName: 'check_agent_status', args: {} })).toBe('calls check_agent_status');
  });
  it('announce quotes the text, clipped at 60 chars', () => {
    expect(describeTaskCheck({ type: 'announce', text: 'stretch' })).toBe('says "stretch"');
    const out = describeTaskCheck({ type: 'announce', text: 'y'.repeat(70) } as TaskAction);
    expect(out).toBe(`says "${'y'.repeat(59)}…"`);
  });
});

describe('describeTaskCadence', () => {
  it('interval in seconds, and in minutes from 60s up', () => {
    expect(describeTaskCadence(task({ kind: 'interval', everySeconds: 10 }))).toBe('every 10s');
    expect(describeTaskCadence(task({ kind: 'interval', everySeconds: 120 }))).toBe('every 2 min');
  });
  it('until polls until done', () => {
    expect(describeTaskCadence(task({ kind: 'until', everySeconds: 10 }))).toBe('every 10s until done');
  });
  it('timer fires once at local HH:MM', () => {
    const at = new Date(2026, 9, 19, 16, 0).getTime();
    expect(describeTaskCadence(task({ kind: 'timer', everySeconds: undefined, fireAtMs: at }))).toBe('once at 16:00');
  });
});

describe('taskView', () => {
  it('carries id, label, kind, both descriptions, start and fire time', () => {
    const at = new Date(2026, 9, 19, 9, 5).getTime();
    expect(taskView(task({ kind: 'timer', fireAtMs: at, everySeconds: undefined, createdAt: 42 }))).toEqual({
      id: 'task_1', label: 'watch', kind: 'timer', check: 'says "hi"', cadence: 'once at 09:05', startedAt: 42, fireAtMs: at,
    });
    expect(taskView(task({})).fireAtMs).toBeUndefined();
  });
});
