import { describe, it, expect } from 'vitest';
import type { MemoryEntry } from '@yuri/memory-engine';
import { buildActiveMemoryBlock } from './system-instruction';

function mem(partial: Partial<MemoryEntry>): MemoryEntry {
  return {
    id: 'id-1',
    key: 'k',
    content: 'c',
    timestamp: '2026-06-23T00:00:00.000Z',
    type: 'fact',
    ...partial,
  };
}

describe('buildActiveMemoryBlock', () => {
  it('returns empty string when there are no memories', () => {
    expect(buildActiveMemoryBlock([])).toBe('');
  });

  it('returns empty string when only facts and closed tasks exist', () => {
    const out = buildActiveMemoryBlock([
      mem({ type: 'fact', key: 'birthday', content: 'March' }),
      mem({ type: 'task', status: 'completed', content: 'done thing' }),
      mem({ type: 'job', status: 'failed', content: 'failed job' }),
    ]);
    expect(out).toBe('');
  });

  it('includes preferences under a Standing preferences heading', () => {
    const out = buildActiveMemoryBlock([
      mem({ type: 'preference', key: 'browser', content: 'open links in Chrome' }),
    ]);
    expect(out).toContain('--- ACTIVE MEMORY ---');
    expect(out).toContain('Standing preferences');
    expect(out).toContain('open links in Chrome');
  });

  it('includes open tasks and jobs with their ids, excludes closed ones', () => {
    const out = buildActiveMemoryBlock([
      mem({ id: 'job_1', type: 'job', status: 'active', content: 'scrape site' }),
      mem({ id: 'task_1', type: 'task', status: 'pending', content: 'remind to sleep' }),
      mem({ id: 'task_2', type: 'task', status: 'completed', content: 'old task' }),
    ]);
    expect(out).toContain('Open tasks & jobs');
    expect(out).toContain('job_1');
    expect(out).toContain('scrape site');
    expect(out).toContain('task_1');
    expect(out).toContain('remind to sleep');
    expect(out).not.toContain('old task');
  });

  it('excludes facts even when other content qualifies', () => {
    const out = buildActiveMemoryBlock([
      mem({ type: 'preference', content: 'use Gujarati' }),
      mem({ type: 'fact', content: 'secret fact' }),
    ]);
    expect(out).not.toContain('secret fact');
  });
});

import { buildSystemInstruction } from './system-instruction';

describe('buildSystemInstruction', () => {
  it('orders sections base -> identity -> policy -> playbook -> user -> memory -> mcp', () => {
    const out = buildSystemInstruction({
      basePrompt: 'BASE',
      identity: 'IDENTITY',
      policy: 'POLICY',
      playbook: 'PLAYBOOK',
      userProfile: 'USERPROFILE',
      activeMemory: '--- ACTIVE MEMORY ---\nMEM',
      mcpContext: '--- CONNECTED MCP SERVERS ---\nMCP',
    });
    const order = ['BASE', 'IDENTITY', 'POLICY', 'PLAYBOOK', 'USERPROFILE', 'MEM', 'MCP'];
    const positions = order.map((s) => out.indexOf(s));
    expect(positions.every((p) => p >= 0)).toBe(true);
    const sorted = [...positions].sort((a, b) => a - b);
    expect(positions).toEqual(sorted);
  });

  it('wraps the user profile in a header', () => {
    const out = buildSystemInstruction({ basePrompt: 'BASE', userProfile: 'Name: Ankur' });
    expect(out).toContain('--- USER PROFILE (user.md) ---');
    expect(out).toContain('Name: Ankur');
  });

  it('omits missing/empty sections without leaving stray headers', () => {
    const out = buildSystemInstruction({ basePrompt: 'BASE' });
    expect(out).toContain('BASE');
    expect(out).not.toContain('USER PROFILE');
    expect(out).not.toContain('ACTIVE MEMORY');
    expect(out).not.toContain('undefined');
  });

  it('appends activeMemory and mcpContext verbatim (no double headers)', () => {
    const out = buildSystemInstruction({
      basePrompt: 'BASE',
      activeMemory: '--- ACTIVE MEMORY ---\nX',
    });
    expect(out.match(/ACTIVE MEMORY/g)?.length).toBe(1);
  });
});

import type { Plan } from '@yuri/memory-engine';
import { buildActivePlanBlock } from './system-instruction';

function plan(partial: Partial<Plan>): Plan {
  return {
    id: 'plan_1',
    goal: 'Ship it',
    steps: [
      { id: 'step_1', description: 'write code', status: 'done' },
      { id: 'step_2', description: 'test it', status: 'active', note: 'in progress' },
    ],
    status: 'active',
    createdAt: '2026-06-23T00:00:00.000Z',
    updatedAt: '2026-06-23T00:00:00.000Z',
    ...partial,
  };
}

describe('buildActivePlanBlock', () => {
  it('returns empty string for undefined plan', () => {
    expect(buildActivePlanBlock(undefined)).toBe('');
  });

  it('returns empty string for a non-active plan', () => {
    expect(buildActivePlanBlock(plan({ status: 'completed' }))).toBe('');
  });

  it('renders goal, step ids, statuses and notes for an active plan', () => {
    const out = buildActivePlanBlock(plan({}));
    expect(out).toContain('--- ACTIVE PLAN ---');
    expect(out).toContain('Ship it');
    expect(out).toContain('step_1');
    expect(out).toContain('write code');
    expect(out).toContain('done');
    expect(out).toContain('step_2');
    expect(out).toContain('in progress');
  });
});

describe('buildSystemInstruction with activePlan', () => {
  it('places ACTIVE PLAN after ACTIVE MEMORY and before MCP', () => {
    const out = buildSystemInstruction({
      basePrompt: 'BASE',
      activeMemory: '--- ACTIVE MEMORY ---\nMEM',
      activePlan: '--- ACTIVE PLAN ---\nPLAN',
      mcpContext: '--- CONNECTED MCP SERVERS ---\nMCP',
    });
    const mem = out.indexOf('MEM');
    const pl = out.indexOf('PLAN');
    const mcp = out.indexOf('MCP');
    expect(mem).toBeLessThan(pl);
    expect(pl).toBeLessThan(mcp);
  });
});
