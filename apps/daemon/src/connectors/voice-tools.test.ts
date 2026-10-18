import { describe, it, expect, vi } from 'vitest';
import { findConnectedTools, isConnectorToolName, useConnectedTool, type VoiceHub } from './voice-tools';

describe('isConnectorToolName', () => {
  it('recognises connector tool names the voice model calls directly', () => {
    // Gemini Live called `google-drive__list_drive_items` as a function instead of via use_connected_tool.
    expect(isConnectorToolName('google-drive__list_drive_items')).toBe(true);
    expect(isConnectorToolName('gmail__search_gmail_messages')).toBe(true);
  });
  it('leaves ordinary voice tools and junk alone', () => {
    for (const n of ['think', 'remember_speaker', 'use_connected_tool', '__x', 'a__', 'Gmail__x', 'a b__c']) {
      expect(isConnectorToolName(n), n).toBe(false);
    }
  });
});
import { approvalNeeded } from '../approvals';

const hit = { name: 'github__list_prs', connectorId: 'github', tool: 'list_prs', description: 'List PRs', inputSchema: { type: 'object' as const }, mode: 'free' as const };
const mk = (over: Partial<VoiceHub> = {}): VoiceHub => ({
  searchTools: () => [hit],
  callTool: async () => ({ ok: true, text: 'done' }),
  views: () => [{ status: 'connected' }],
  ...over,
} as VoiceHub);

describe('findConnectedTools', () => {
  it('is unavailable without a hub', () => {
    expect(findConnectedTools(null, 'x')).toEqual({ success: false, error: 'Integrations are unavailable right now.' });
  });
  it('says nothing is connected', () => {
    const r = findConnectedTools(mk({ views: () => [{ status: 'disconnected' }] }), 'x');
    expect(r).toEqual({ success: true, result: 'No platforms are connected. The user can connect them in Integrations.' });
  });
  it('formats hits', () => {
    const r = findConnectedTools(mk(), 'prs');
    expect(r.success).toBe(true);
    expect((r as { result: string }).result).toContain('github__list_prs — List PRs [free]');
  });
});

describe('useConnectedTool', () => {
  it('is unavailable without a hub', async () => {
    expect((await useConnectedTool(null, 't', '{}')).success).toBe(false);
  });
  it.each(['nope', '[]', 'null', '3', '"s"'])('rejects non-object arguments %s', async (a) => {
    expect(await useConnectedTool(mk(), 't', a)).toEqual({ success: false, error: 'arguments must be a JSON object' });
  });
  it('calls the hub as Yuri and caps text', async () => {
    const callTool = vi.fn(async () => ({ ok: true, text: 'x'.repeat(5000) }));
    const r = await useConnectedTool(mk({ callTool }), 'github__list_prs', '{"a":1}');
    expect(callTool).toHaveBeenCalledWith('github__list_prs', { a: 1 }, 'Yuri');
    expect((r as { result: string }).result.length).toBe(4000);
  });
  it('surfaces hub refusals as errors', async () => {
    const r = await useConnectedTool(mk({ callTool: async () => ({ ok: false, text: 'not approved' }) }), 't', '{}');
    expect(r).toEqual({ success: false, error: 'not approved' });
  });
});

describe('approval gate', () => {
  it('does not gate the meta-tools (the hub asks itself)', () => {
    expect(approvalNeeded('find_connected_tools', { query: 'x' }, { projectDirs: [] })).toBeNull();
    expect(approvalNeeded('use_connected_tool', { tool: 'a', arguments: '{}' }, { projectDirs: [] })).toBeNull();
  });
});
