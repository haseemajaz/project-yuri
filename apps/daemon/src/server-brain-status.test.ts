import { describe, expect, it, vi } from 'vitest';
import { DaemonServer } from './server';
import { brain } from './brain/brain-router';

// The router's status listener is wired at startup, when the CLI brains register — not only on a
// model or brain switch — so a CLI brain's status reached during warm-up reaches every window.
// Exercised on a stand-in `this`: building a whole DaemonServer opens the DB.
describe('DaemonServer.registerCliBrains', () => {
  it('registers all CLI brains and wires the status listener', () => {
    const listeners: Array<() => void> = [];
    const fake = (id: string) => ({
      id, capabilities: {}, status: { state: 'idle', binary: null, agent: id },
      setOnStatusChange: vi.fn((fn: () => void) => listeners.push(fn)),
      onSpend: null, onPermission: null, onPermissionResolved: null, onForm: null, onFormResolved: null,
    });
    const cli = { claude: fake('claude'), agy: fake('agy'), codex: fake('codex') };
    const self = { announceThinkerStatus: vi.fn() };
    (DaemonServer.prototype as unknown as { registerCliBrains(this: object, c: unknown): void }).registerCliBrains.call(self, cli);
    expect(brain.brainFor('claude')).toBe(cli.claude);
    expect(brain.brainFor('agy')).toBe(cli.agy);
    expect(brain.brainFor('codex')).toBe(cli.codex);
    expect(cli.claude.setOnStatusChange).toHaveBeenCalled();
    expect(cli.agy.setOnStatusChange).toHaveBeenCalled();
    expect(cli.codex.setOnStatusChange).toHaveBeenCalled();
    listeners.at(-1)!();
    expect(self.announceThinkerStatus).toHaveBeenCalledTimes(1);
  });
});
