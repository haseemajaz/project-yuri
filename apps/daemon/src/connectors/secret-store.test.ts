import { describe, it, expect } from 'vitest';
import { KeychainSecretStore, MemorySecretStore, keychainCommands } from './secret-store';

describe('keychainCommands', () => {
  it('puts the secret only in stdin, never in args', () => {
    const { args, stdin } = keychainCommands('set', 'google', 'TOPSECRET');
    expect(args).toEqual(['-i']);
    expect(args.join(' ')).not.toContain('TOPSECRET');
    expect(stdin).toContain('add-generic-password -U -s yuri.connector.google -a yuri -w TOPSECRET');
    expect(stdin).not.toContain('quit');
  });

  it('get and delete carry no secret and use argv directly', () => {
    expect(keychainCommands('get', 'google').args).toEqual([
      'find-generic-password', '-s', 'yuri.connector.google', '-a', 'yuri', '-w',
    ]);
    expect(keychainCommands('delete', 'google').args).toEqual([
      'delete-generic-password', '-s', 'yuri.connector.google', '-a', 'yuri',
    ]);
  });
});

function fakeKeychain(opts: { failWriteNth?: number } = {}) {
  const items = new Map<string, string>();
  const stdins: string[] = [];
  let writes = 0;
  const run = async (stdin: string, args: string[]) => {
    if (args[0] === '-i') {
      stdins.push(stdin);
      for (const line of stdin.split('\n').filter(Boolean)) {
        const m = /-s (\S+) -a (\S+) -w (\S+)/.exec(line)!;
        writes++;
        if (opts.failWriteNth === writes) return { code: 1, stdout: '' };
        items.set(`${m[1]}|${m[2]}`, m[3]);
      }
      return { code: 0, stdout: '' };
    }
    const key = `${args[args.indexOf('-s') + 1]}|${args[args.indexOf('-a') + 1]}`;
    if (!items.has(key)) return { code: 44, stdout: '' };
    if (args[0] === 'delete-generic-password') { items.delete(key); return { code: 0, stdout: '' }; }
    return { code: 0, stdout: items.get(key)! + '\n' };
  };
  return { items, stdins, run };
}

describe('KeychainSecretStore', () => {
  it('get returns null when the runner reports exit 44 (item not found)', async () => {
    const store = new KeychainSecretStore(async () => ({ code: 44, stdout: '' }));
    expect(await store.get('nope')).toBeNull();
  });

  it('round-trips through a fake runner', async () => {
    const kc = fakeKeychain();
    const store = new KeychainSecretStore(kc.run);
    const secrets = { clientId: 'c', token: { accessToken: 'a', refreshToken: 'r', expiresAt: 5 } };
    await store.set('google', secrets);
    expect(await store.get('google')).toEqual(secrets);
    await store.delete('google');
    expect(await store.get('google')).toBeNull();
    expect(kc.items.size).toBe(0);
    await expect(store.delete('google')).resolves.toBeUndefined();
  });

  it('set throws on nonzero runner exit', async () => {
    const store = new KeychainSecretStore(async () => ({ code: 1, stdout: '' }));
    await expect(store.set('x', { staticToken: 't' })).rejects.toThrow();
  });

  it('throws on an unexpected get failure code', async () => {
    const store = new KeychainSecretStore(async () => ({ code: 1, stdout: '' }));
    await expect(store.get('x')).rejects.toThrow();
  });

  it('a 20 KB secret round-trips and no single stdin line exceeds 4000 chars', async () => {
    const kc = fakeKeychain();
    const store = new KeychainSecretStore(kc.run);
    const secrets = { staticToken: 'x'.repeat(20_000) };
    await store.set('big', secrets);
    expect(await store.get('big')).toEqual(secrets);
    expect(kc.stdins.length).toBeGreaterThan(1);
    for (const s of kc.stdins) for (const line of s.split('\n')) expect(line.length).toBeLessThan(4000);
  });

  it('a failed chunk write leaves the previous secret readable', async () => {
    const kc = fakeKeychain();
    const store = new KeychainSecretStore(kc.run);
    await store.set('acct', { staticToken: 'old' });
    const before = new Set(kc.items.keys());
    const failing = fakeKeychain({ failWriteNth: 2 });
    // reuse the same item map so the failing runner sees the old secret
    for (const [k, v] of kc.items) failing.items.set(k, v);
    const s2 = new KeychainSecretStore(failing.run);
    await expect(s2.set('acct', { staticToken: 'n'.repeat(7000) })).rejects.toThrow();
    expect(await s2.get('acct')).toEqual({ staticToken: 'old' });
    expect(new Set(failing.items.keys())).toEqual(before);
  });

  it('old generation chunks are deleted after a successful write', async () => {
    const kc = fakeKeychain();
    const store = new KeychainSecretStore(kc.run);
    await store.set('acct', { staticToken: 'a'.repeat(7000) });
    const first = new Set(kc.items.keys());
    await store.set('acct', { staticToken: 'b'.repeat(7000) });
    const second = new Set(kc.items.keys());
    const oldChunks = [...first].filter((k) => !k.endsWith('|yuri'));
    expect(oldChunks.length).toBeGreaterThan(0);
    for (const k of oldChunks) expect(second.has(k)).toBe(false);
    expect(await store.get('acct')).toEqual({ staticToken: 'b'.repeat(7000) });
  });

  it('get reads a legacy single-item value', async () => {
    const kc = fakeKeychain();
    const legacy = { clientId: 'legacy' };
    kc.items.set('yuri.connector.old|yuri', Buffer.from(JSON.stringify(legacy)).toString('base64'));
    expect(await new KeychainSecretStore(kc.run).get('old')).toEqual(legacy);
  });

  it('names the account, not the value, when the stored value is unparseable', async () => {
    const kc = fakeKeychain();
    kc.items.set('yuri.connector.bad|yuri', 'bm90LWpzb24=');
    await expect(new KeychainSecretStore(kc.run).get('bad')).rejects.toThrow(/bad/);
  });
});

describe('MemorySecretStore', () => {
  it('round-trips', async () => {
    const s = new MemorySecretStore();
    expect(await s.get('a')).toBeNull();
    await s.set('a', { staticToken: 't' });
    expect(await s.get('a')).toEqual({ staticToken: 't' });
    await s.delete('a');
    expect(await s.get('a')).toBeNull();
  });
});
