import { describe, expect, it } from 'vitest';
import { CLAUDE_SHELL_JUDGEABLE, specialistSandboxSettings } from './sandbox';

describe('specialistSandboxSettings', () => {
  const s = specialistSandboxSettings({ writeAllow: ['/repo/a'], runDir: '/runs/r1', home: '/Users/u' }).sandbox as any;
  it('never auto-allows sandboxed Bash, so Yuri still judges every command', () => {
    expect(s.autoAllowBashIfSandboxed).toBe(false);
    expect(s.allowUnsandboxedCommands).toBe(false);
    expect(s.failIfUnavailable).toBe(true);
  });
  it('writes only to the specialist folders and the run dir', () => {
    expect(s.filesystem.allowWrite).toEqual(['/repo/a', '/runs/r1']);
  });
  it('denies reading Yuri\'s own files and the usual secrets', () => {
    expect(s.filesystem.denyRead).toEqual(['/Users/u/.yuri', '/Users/u/.ssh', '/Users/u/.aws']);
  });
  it('blocks all network, loopback included', () => {
    expect(s.network).toMatchObject({ allowedDomains: [], strictAllowlist: true, allowLocalBinding: false });
  });
  it('is judgeable only because the live spike passed', () => {
    expect(CLAUDE_SHELL_JUDGEABLE).toBe(true);
  });
});
