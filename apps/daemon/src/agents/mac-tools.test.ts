import { describe, expect, it, vi } from 'vitest';

const script = vi.hoisted(() => ({ run: vi.fn(() => 'ok') }));
const shell = vi.hoisted(() => ({ run: vi.fn(() => '') }));
const screen = vi.hoisted(() => ({ capture: vi.fn(() => 'image') }));
vi.mock('../tools/applescript', () => ({ executeAppleScript: script.run }));
vi.mock('../tools/shell', async (importOriginal) => ({ ...(await importOriginal<typeof import('../tools/shell')>()), runShellCommand: shell.run }));
vi.mock('../tools/screen-capture', () => ({ captureScreen: screen.capture }));

const { ToolAgentImpl } = await import('./tool-agent');

describe('Mac control tools', () => {
  it('reports AppleScript errors from click_at and raises accessibility', async () => {
    script.run.mockReturnValue('Error: System Events is not allowed assistive access. (-1719)');
    const notices = { raise: vi.fn(), status: vi.fn(() => 'unknown') };
    const agent = new ToolAgentImpl(); agent.setMacPermissions(notices as any);
    const result = await agent.handleToolCall('click_at', { x: 2, y: 3 });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Accessibility');
    expect(notices.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: 'accessibility', feature: 'click_at' }));
  });

  it('reports success when AppleScript succeeds', async () => {
    script.run.mockReturnValue('ok');
    const agent = new ToolAgentImpl();
    expect((await agent.handleToolCall('click_at', { x: 2, y: 3 })).success).toBe(true);
  });

  it('names the Apple Events target for execute_applescript', async () => {
    script.run.mockReturnValue('Error: Not authorized to send Apple events to Safari. (-1743)');
    const notices = { raise: vi.fn(), status: vi.fn(() => 'unknown') };
    const agent = new ToolAgentImpl(); agent.setMacPermissions(notices as any);
    const result = await agent.handleToolCall('execute_applescript', { script: 'tell application "Safari"' });
    expect(result.success).toBe(false);
    expect(notices.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: 'automation', reason: expect.stringContaining('Safari') }));
  });

  it('works without a notices service', async () => {
    script.run.mockReturnValue('Error: not allowed assistive access. (-1719)');
    const agent = new ToolAgentImpl();
    await expect(agent.handleToolCall('click_at', { x: 2, y: 3 })).resolves.toMatchObject({ success: false });
  });

  it('reports a returned shell error from move_mouse_to', async () => {
    shell.run.mockReturnValue('Error: boom');
    const agent = new ToolAgentImpl();
    expect(await agent.handleToolCall('move_mouse_to', { x: 2, y: 3 })).toMatchObject({ success: false, error: 'Error: boom' });
  });

  it('keeps the original screen error when status is unknown', async () => {
    screen.capture.mockReturnValue('Error: screencapture failed');
    const notices = { raise: vi.fn(), status: vi.fn(() => 'unknown') };
    const agent = new ToolAgentImpl(); agent.setMacPermissions(notices as any);
    expect(await agent.handleToolCall('capture_screen', {})).toMatchObject({ success: false, error: 'Error: screencapture failed' });
    expect(notices.raise).not.toHaveBeenCalled();
  });

  it('raises a screen notice when status is missing', async () => {
    screen.capture.mockReturnValue('Error: screencapture failed');
    const notices = { raise: vi.fn(), status: vi.fn(() => 'missing') };
    const agent = new ToolAgentImpl(); agent.setMacPermissions(notices as any);
    expect((await agent.handleToolCall('capture_screen', {})).error).toContain('Screen Recording permission is off');
    expect(notices.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: 'screen', feature: 'capture_screen' }));
  });
});
