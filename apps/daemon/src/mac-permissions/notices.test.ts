import { describe, expect, it, vi } from 'vitest';
import { MacPermissionNotices, chromeFailureText } from './notices';

describe('MacPermissionNotices', () => {
  it('throttles open cards and duplicate raises', () => {
    const send = vi.fn(); const notices = new MacPermissionNotices(send);
    const need = { kind: 'accessibility' as const, reason: 'reason', feature: 'click_at' };
    expect(notices.raise(need)).toBe(true);
    expect(notices.raise(need)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('sends a card nobody dismissed again once the throttle has passed', () => {
    // Raised while no window was open (or lost in a reload): it must not silence that kind until granted.
    let now = 0; const send = vi.fn(); const notices = new MacPermissionNotices(send, () => now);
    const need = { kind: 'full_disk' as const, reason: 'reason', feature: 'chrome-devtools' };
    expect(notices.raise(need)).toBe(true);
    now = 300_000; expect(notices.raise(need)).toBe(false);
    now = 600_000; expect(notices.raise(need)).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('keeps the 10-minute throttle after dismissal', () => {
    let now = 0; const send = vi.fn(); const notices = new MacPermissionNotices(send, () => now);
    const need = { kind: 'screen' as const, reason: 'reason', feature: 'capture_screen' };
    notices.raise(need); notices.dismiss('screen'); now = 599_999;
    expect(notices.raise(need)).toBe(false); now = 600_000;
    expect(notices.raise(need)).toBe(true);
  });
  it('resolves open cards when granted and defaults unknown', () => {
    const send = vi.fn(); const notices = new MacPermissionNotices(send);
    expect(notices.status('screen')).toBe('unknown');
    notices.raise({ kind: 'accessibility', reason: 'reason', feature: 'click_at' });
    notices.setStatuses({ accessibility: 'granted' });
    expect(send).toHaveBeenLastCalledWith({ type: 'mac_permission_resolved', kind: 'accessibility' });
  });
  it('only rewrites Chrome failures when Full Disk Access is missing', () => {
    const send = vi.fn(); const notices = new MacPermissionNotices(send);
    const text = 'Could not find DevToolsActivePort';
    expect(chromeFailureText(text, notices)).toBeUndefined();
    notices.setStatuses({ full_disk: 'granted' }); expect(chromeFailureText(text, notices)).toBeUndefined();
    notices.setStatuses({ full_disk: 'missing' });
    expect(chromeFailureText(text, notices)).toBe(text + " Full Disk Access is off for Yuri; I've put a button on screen to fix it.");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'mac_permission_needed', kind: 'full_disk' }));
  });
});
