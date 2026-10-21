import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { agentForToken, hasAgentToken, mintAgentToken, restoreAgentToken, revokeAgentToken, snapshotAgentToken } from './agent-tokens';

let dir = '';
let file = '';
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-tok-')); file = path.join(dir, 'agent-tokens.json'); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('agent tokens', () => {
  it('mints 32 random bytes as hex and maps it back to its agent', () => {
    const t = mintAgentToken('claude', file);
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(agentForToken(t, file)).toBe('claude');
    expect(agentForToken(mintAgentToken('opencode', file), file)).toBe('opencode');
    expect(agentForToken(t, file)).toBe('claude');
  });

  it('creates a missing parent folder as private (0700)', () => {
    const nested = path.join(dir, 'fresh', 'agent-tokens.json');
    mintAgentToken('claude', nested);
    expect(fs.statSync(path.dirname(nested)).mode & 0o777).toBe(0o700);
  });

  it('stores hashes only, in a 0600 file', () => {
    const t = mintAgentToken('claude', file);
    expect(fs.readFileSync(file, 'utf8')).not.toContain(t);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('re-minting replaces that agent\'s token; the old one stops working', () => {
    const a = mintAgentToken('claude', file);
    const b = mintAgentToken('claude', file);
    expect(a).not.toBe(b);
    expect(agentForToken(a, file)).toBeNull();
    expect(agentForToken(b, file)).toBe('claude');
  });

  it('revoke removes only that agent', () => {
    const c = mintAgentToken('claude', file);
    const o = mintAgentToken('opencode', file);
    revokeAgentToken('claude', file);
    expect(agentForToken(c, file)).toBeNull();
    expect(agentForToken(o, file)).toBe('opencode');
  });

  it('rejects unknown, empty and malformed input; survives a missing or corrupt file', () => {
    expect(agentForToken('nope', file)).toBeNull();
    expect(agentForToken('', file)).toBeNull();
    fs.writeFileSync(file, '{not json');
    expect(agentForToken('x', file)).toBeNull();
    expect(() => revokeAgentToken('claude', file)).not.toThrow();
    expect(agentForToken(mintAgentToken('claude', file), file)).toBe('claude');
  });
});

describe('snapshot / restore', () => {
  it('restores the previous token after a re-mint, and removes it when there was none', () => {
    const old = mintAgentToken('claude', file);
    const snap = snapshotAgentToken('claude', file);
    const fresh = mintAgentToken('claude', file);
    expect(agentForToken(old, file)).toBeNull();
    restoreAgentToken('claude', snap, file);
    expect(agentForToken(old, file)).toBe('claude');
    expect(agentForToken(fresh, file)).toBeNull();
    restoreAgentToken('claude', undefined, file);
    expect(hasAgentToken('claude', file)).toBe(false);
  });
});

describe('hasAgentToken', () => {
  it('is true after mint and false after revoke or for another agent', () => {
    expect(hasAgentToken('claude', file)).toBe(false);
    mintAgentToken('claude', file);
    expect(hasAgentToken('claude', file)).toBe(true);
    expect(hasAgentToken('opencode', file)).toBe(false);
    revokeAgentToken('claude', file);
    expect(hasAgentToken('claude', file)).toBe(false);
  });
});
