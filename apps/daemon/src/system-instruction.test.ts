import { describe, it, expect } from 'vitest';
import type { MemoryEntry } from '@yuri/memory-engine';
import { ago, buildActiveMemoryBlock, buildPersonBlock, buildModelsBlock, buildRecentWorkBlock, buildWorkingStateBlock, buildSystemInstruction } from './system-instruction';

describe('specialist system prompt', () => {
  it('places the live specialist roster directly after agentsContext', () => {
    const prompt = buildSystemInstruction({ basePrompt: 'base', agentsContext: 'agents', specialistsContext: 'specialists', connectorsContext: 'connectors' });
    expect(prompt.indexOf('specialists')).toBe(prompt.indexOf('agents') + 'agents\n\n'.length);
  });
});

describe('around-you system prompt', () => {
  it('places the around-you block directly after the conversation so far', () => {
    const prompt = buildSystemInstruction({ basePrompt: 'base', conversationSoFar: 'SOFAR', aroundYou: 'AROUND', activeProject: 'PROJECT' });
    expect(prompt.indexOf('AROUND')).toBe(prompt.indexOf('SOFAR') + 'SOFAR\n\n'.length);
    expect(prompt.indexOf('PROJECT')).toBeGreaterThan(prompt.indexOf('AROUND'));
  });

  it('places the lessons block right after around-you, never above identity or policy', () => {
    const prompt = buildSystemInstruction({ basePrompt: 'base', identity: 'IDENTITY', policy: 'POLICY', conversationSoFar: 'SOFAR', aroundYou: 'AROUND', lessons: 'LESSONS' });
    expect(prompt.indexOf('LESSONS')).toBe(prompt.indexOf('AROUND') + 'AROUND\n\n'.length);
    expect(prompt.indexOf('LESSONS')).toBeGreaterThan(prompt.indexOf('POLICY'));
  });
});

describe('buildModelsBlock', () => {
  it('states the active Gemini model and that voice/embeddings have their own models', () => {
    const out = buildModelsBlock('gemini-3.1-flash-lite');
    expect(out).toContain('gemini-3.1-flash-lite');
    expect(out.toLowerCase()).toContain('voice');
    expect(out).toContain('switch_model');
  });
});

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
  it('orders sections base -> identity -> policy -> capabilities -> orchestration -> playbook -> user -> memory', () => {
    const out = buildSystemInstruction({
      basePrompt: 'BASE',
      identity: 'IDENTITY',
      policy: 'POLICY',
      capabilityMap: '--- WHAT YOU CAN DO ---\nCAPMAP',
      orchestrationPlaybook: '--- HOW TO WORK ---\nORCHESTRATION',
      playbook: 'PLAYBOOK',
      userProfile: 'USERPROFILE',
      activeMemory: '--- ACTIVE MEMORY ---\nMEM',
    });
    const order = ['BASE', 'IDENTITY', 'POLICY', 'CAPMAP', 'ORCHESTRATION', 'PLAYBOOK', 'USERPROFILE', 'MEM'];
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

  it('appends activeMemory verbatim (no double headers)', () => {
    const out = buildSystemInstruction({
      basePrompt: 'BASE',
      activeMemory: '--- ACTIVE MEMORY ---\nX',
    });
    expect(out.match(/ACTIVE MEMORY/g)?.length).toBe(1);
  });
});

import { buildCapabilityBlock, ORCHESTRATION_PLAYBOOK } from './system-instruction';

describe('buildCapabilityBlock', () => {
  const tool = (name: string, opts: { category?: string; tier?: string; description?: string } = {}) => ({
    name,
    description: opts.description ?? `${name} does things. And more detail here.`,
    category: opts.category,
    permissionTier: opts.tier ?? 'safe',
  });

  it('returns empty string for no tools', () => {
    expect(buildCapabilityBlock([])).toBe('');
  });

  it('groups tools under category labels in display order', () => {
    const out = buildCapabilityBlock([
      tool('open_app', { category: 'macos' }),
      tool('think', { category: 'orchestration' }),
    ]);
    expect(out).toContain('WHAT YOU CAN DO');
    const orch = out.indexOf('Delegating work');
    const mac = out.indexOf('Controlling this Mac');
    expect(orch).toBeGreaterThan(-1);
    expect(mac).toBeGreaterThan(orch); // orchestration renders before macos
    expect(out).toContain('- think — think does things.');
  });

  it('marks sensitive and approval tools with (asks first)', () => {
    const out = buildCapabilityBlock([
      tool('run_shell_command', { category: 'macos', tier: 'sensitive' }),
      tool('type_text', { category: 'macos', tier: 'approval' }),
      tool('open_app', { category: 'macos', tier: 'safe' }),
    ]);
    expect(out).toContain('- run_shell_command (asks first)');
    expect(out).toContain('- type_text (asks first)');
    expect(out).toContain('- open_app — ');
    expect(out).not.toContain('- open_app (asks first)');
  });

  it('renders MCP categories as Connected service sections', () => {
    const out = buildCapabilityBlock([
      tool('mcp_notion_search', { category: 'mcp:notion' }),
    ]);
    expect(out).toContain('Connected service "notion"');
    expect(out).toContain('- mcp_notion_search');
  });

  it('puts uncategorized tools under Other and truncates long descriptions to the first sentence', () => {
    const out = buildCapabilityBlock([
      tool('mystery_tool', { description: 'First sentence only. Second sentence should not appear.' }),
    ]);
    expect(out).toContain('Other:');
    expect(out).toContain('First sentence only.');
    expect(out).not.toContain('Second sentence');
  });

  it('renders compact category headings and tool names without descriptions when compact is true (H1b)', () => {
    const out = buildCapabilityBlock([
      tool('think', { category: 'orchestration', description: 'Long explanation of thinking' }),
      tool('run_shell_command', { category: 'macos', tier: 'sensitive', description: 'Runs a shell command' }),
    ], { compact: true });
    expect(out).toContain('Delegating work (background brains):');
    expect(out).toContain('- think');
    expect(out).not.toContain('Long explanation of thinking');
    expect(out).toContain('- run_shell_command (asks first)');
    expect(out).not.toContain('Runs a shell command');
  });
});

describe('ORCHESTRATION_PLAYBOOK', () => {
  it('covers the decision ladder and announce-first rule', () => {
    expect(ORCHESTRATION_PLAYBOOK).toContain('think');
    expect(ORCHESTRATION_PLAYBOOK).toContain('dispatch_subagent');
    expect(ORCHESTRATION_PLAYBOOK).toContain('schedule_task');
    expect(ORCHESTRATION_PLAYBOOK).toContain('BEFORE starting any background');
    expect(ORCHESTRATION_PLAYBOOK).toContain('Activity Log');
  });

  it('playbook routes future and recurring work to create_routine', () => {
    expect(ORCHESTRATION_PLAYBOOK).toContain('create_routine');
    expect(ORCHESTRATION_PLAYBOOK).toContain('never a memory note');
    expect(ORCHESTRATION_PLAYBOOK).toContain('ONLY after the tool succeeded');
    expect(ORCHESTRATION_PLAYBOOK).toContain('list_routines');
    expect(ORCHESTRATION_PLAYBOOK).toContain('run_routine_now');
    const scheduleLine = ORCHESTRATION_PLAYBOOK.split('\n').find((l) => /^\d+[a-z]?\. schedule_task/.test(l));
    expect(scheduleLine).toBeDefined();
    expect(scheduleLine).toContain('short-lived');
  });

  it('carries the spoken-pacing rules regardless of the saved base prompt', () => {
    expect(ORCHESTRATION_PLAYBOOK).toContain('One to three spoken sentences');
    expect(ORCHESTRATION_PLAYBOOK).toContain('Never speak formatting');
    expect(ORCHESTRATION_PLAYBOOK).toContain('Never read code aloud');
  });

  it('includes executive spoken synthesis rules', () => {
    expect(ORCHESTRATION_PLAYBOOK).toContain('VERDICT');
    expect(ORCHESTRATION_PLAYBOOK).toContain('KEY EVIDENCE');
    expect(ORCHESTRATION_PLAYBOOK).toContain('NEXT STEP');
    expect(ORCHESTRATION_PLAYBOOK).toContain('present_content');
  });

  it('includes multi-step tool chaining rules', () => {
    expect(ORCHESTRATION_PLAYBOOK).toContain('Multi-step sequences');
    expect(ORCHESTRATION_PLAYBOOK).toContain('announce the overall intent once');
    expect(ORCHESTRATION_PLAYBOOK).toContain('Never chain destructive tools');
  });

  it('includes the 80/20 disambiguation rule', () => {
    expect(ORCHESTRATION_PLAYBOOK).toContain('80/20 rule');
    expect(ORCHESTRATION_PLAYBOOK).toContain('specific choices');
  });
});

describe('buildPersonBlock', () => {
  it('returns empty string when there is no current person', () => {
    expect(buildPersonBlock(undefined, undefined)).toBe('');
  });

  it('asks who they are for a new/unnamed voice', () => {
    const out = buildPersonBlock({ id: 'p1', displayName: null, isNew: true }, undefined);
    expect(out).toContain('CURRENT SPEAKER');
    expect(out).toContain('ask their name');
    expect(out).not.toContain('Greet them');
  });

  it('greets a recognized person by name and includes their profile', () => {
    const out = buildPersonBlock(
      { id: 'p1', displayName: 'Ankur', isNew: false },
      'Prefers terse answers. Works on the Orchard app.',
    );
    expect(out).toContain('speaking with Ankur');
    expect(out).toContain('people/p1.md');
    expect(out).toContain('Prefers terse answers.');
  });

  it('uses stated pronouns, including gendered verb forms', () => {
    const out = buildPersonBlock({ id: 'p1', displayName: 'Ritu', isNew: false, pronouns: 'she/her' }, undefined);
    expect(out).toContain('Refer to Ritu as she/her');
    expect(out).toContain('Gujarati');
  });

  it('never guesses pronouns it was not told', () => {
    const out = buildPersonBlock({ id: 'p1', displayName: 'Ritu', isNew: false }, undefined);
    expect(out).toContain('use their name, never guess');
    expect(out).not.toContain('Refer to Ritu as');
  });
});

describe('buildSystemInstruction with conversationSoFar', () => {
  it('places CONVERSATION SO FAR after the user profile and before the active project', () => {
    const out = buildSystemInstruction({
      basePrompt: 'B',
      userProfile: 'U',
      conversationSoFar: '--- CONVERSATION SO FAR ---\nx',
      activeProject: 'ACTIVE-PROJECT-MARK',
      activeMemory: 'M',
    });
    expect(out.indexOf('USER PROFILE')).toBeLessThan(out.indexOf('CONVERSATION SO FAR'));
    expect(out.indexOf('CONVERSATION SO FAR')).toBeLessThan(out.indexOf('ACTIVE-PROJECT-MARK'));
  });
});

describe('working memory blocks', () => {
  const now = Date.UTC(2026, 9, 3, 12);
  it('renders where we left off with its age, and nothing when empty', () => {
    const out = buildWorkingStateBlock('## Current focus\n- orb redesign', now - 3 * 3600_000, now);
    expect(out).toContain('WHERE WE LEFT OFF (updated 3h ago)');
    expect(out).toContain('orb redesign');
    expect(out).toContain('do NOT ask them to re-explain');
    expect(buildWorkingStateBlock('   ', now, now)).toBe('');
    expect(buildWorkingStateBlock(undefined, undefined, now)).toBe('');
  });

  it('lists recent agent work with outcome, files and session', () => {
    const out = buildRecentWorkBlock([{
      id: 'job_1', agent: 'opencode', task: 'Analyze the repo', status: 'completed',
      outcome: 'Found three issues\n in the build', files: ['a.ts', 'b.ts'], sessionId: 'ses_9', startedAt: now - 2 * 86400_000,
    }], now);
    expect(out).toContain('[completed] opencode job job_1, 2 days ago: Analyze the repo');
    expect(out).toContain('Outcome: Found three issues in the build');
    expect(out).toContain('Files: a.ts, b.ts');
    expect(out).toContain('opencode session: ses_9');
    expect(out).toContain('continueJob');
    expect(buildRecentWorkBlock([], now)).toBe('');
  });

  it('formats ages', () => {
    expect(ago(now - 30_000, now)).toBe('just now');
    expect(ago(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(ago(now - 40 * 3600_000, now)).toBe('2 days ago');
  });
});

import { connectorsPromptBlock } from './system-instruction';

describe('connectorsPromptBlock', () => {
  const full = {
    connected: [
      { name: 'Gmail', usage: 'Unread mail.' },
      { name: 'Google Calendar', usage: "Today's events." },
    ],
    attention: [{ name: 'GitHub', problem: 'needs signing in again' }],
    available: ['Discord', 'Slack'],
  };
  it('renders every section and the rules', () => {
    const b = connectorsPromptBlock(full);
    expect(b).toContain('--- CONNECTED PLATFORMS ---');
    expect(b).toContain('Connected right now (reach them with find_connected_tools, then use_connected_tool):');
    expect(b).toContain('- Gmail — Unread mail.');
    expect(b).toContain("- Google Calendar — Today's events.");
    expect(b).toContain('Needs attention: GitHub needs signing in again. If the user asks for it, tell them to fix it in Integrations.');
    expect(b).toContain("Not connected: Discord, Slack. If the user asks for one of these, say it isn't connected and they can connect it in Integrations — don't pretend you can reach it.");
    expect(b).toContain('How to use them:');
    expect(b).toContain('Always call find_connected_tools first and use the exact tool name it returns; never guess a tool name or call one directly.');
    expect(b).toContain('Quick reads (unread mail');
    expect(b).toContain('Hand multi-step platform work');
    expect(b).toContain("Anything that sends, posts, creates, edits or deletes needs the user's click on screen.");
    expect(b).toContain('A spoken yes does not approve it.');
  });
  it('omits empty sections', () => {
    const b = connectorsPromptBlock({ connected: [{ name: 'Gmail', usage: 'Mail.' }], attention: [], available: [] });
    expect(b).not.toContain('Needs attention');
    expect(b).not.toContain('Not connected');
  });
  it('says none when nothing is connected', () => {
    const b = connectorsPromptBlock({ connected: [], attention: [], available: ['Slack'] });
    expect(b).toContain('Connected right now: none.');
    expect(b).toContain('Not connected: Slack.');
  });
});
