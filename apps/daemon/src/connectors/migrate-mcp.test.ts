import { describe, it, expect, vi } from 'vitest';
import { BUILTIN_CONNECTORS, validateManifest } from '@yuri/connectors';
import type { ConnectorManifest } from '@yuri/connectors';
import type { MCPServerEntry } from '@yuri/shared-types';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { migrateMcpServer, runMcpMigration, listCustomManifests, appendBackup, MIGRATED_DESCRIPTION, type McpMigrationDeps } from './migrate-mcp.js';
import type { AccountSecrets, SecretStore } from './secret-store.js';

const reserved = BUILTIN_CONNECTORS.map((m) => m.id);
const valid = (m: unknown) => validateManifest(m, { reservedIds: reserved });

describe('migrateMcpServer', () => {
  it('converts stdio: local-mcp, env kept, warning lists env keys only', () => {
    const r = migrateMcpServer({ name: 'My Files!', transport: 'stdio', command: 'npx', args: ['-y', 'fs'], env: { TOKEN: 'sekrit' } }, new Set());
    expect(r.manifest).toMatchObject({
      id: 'my-files', name: 'My Files!', description: 'Migrated from Settings → MCP servers.', category: 'other', account: 'my-files', custom: true,
      transport: { type: 'local-mcp', command: 'npx', args: ['-y', 'fs'], env: { TOKEN: 'sekrit' } }, auth: { kind: 'none' },
    });
    expect(r.connect).toBe(true);
    expect(r.secrets).toBeUndefined();
    expect(r.warnings.join(' ')).toContain('TOKEN');
    expect(r.warnings.join(' ')).not.toContain('sekrit');
    expect(valid(r.manifest).ok).toBe(true);
  });

  it('defaults stdio args to []', () => {
    const r = migrateMcpServer({ name: 'x', transport: 'stdio', command: 'c' }, new Set());
    expect((r.manifest.transport as { args: string[] }).args).toEqual([]);
  });

  it('http with a Bearer Authorization header: token auth with prefix, secret split out, other headers kept', () => {
    const r = migrateMcpServer({
      name: 'Acme', transport: 'http', url: 'https://mcp.acme.dev/mcp',
      headers: { authorization: 'bearer abc123', 'X-Team': 'blue' }, permissionTier: 'safe', autoStart: false,
    }, new Set());
    expect(r.manifest.transport).toEqual({ type: 'remote-mcp', url: 'https://mcp.acme.dev/mcp', headers: { 'X-Team': 'blue' } });
    expect(r.manifest.auth).toEqual({ kind: 'token', header: 'authorization', prefix: 'Bearer ' });
    expect(r.secrets).toEqual({ staticToken: 'abc123' });
    expect(r.manifest.toolPolicy).toEqual({ free: ['*'] });
    expect(r.connect).toBe(false);
    expect(JSON.stringify(r.manifest)).not.toContain('abc123');
    expect(valid(r.manifest).ok).toBe(true);
  });

  it('a raw Authorization value has no prefix; no headers key when none are left', () => {
    const r = migrateMcpServer({ name: 'a', transport: 'http', url: 'https://a.dev/mcp', headers: { Authorization: 'raw-key' } }, new Set());
    expect(r.manifest.auth).toEqual({ kind: 'token', header: 'Authorization' });
    expect(r.secrets).toEqual({ staticToken: 'raw-key' });
    expect((r.manifest.transport as { headers?: unknown }).headers).toBeUndefined();
    expect(r.manifest.toolPolicy).toBeUndefined();
  });

  it('a single credential-looking non-Authorization header becomes token auth (secret out of the manifest)', () => {
    for (const h of ['X-API-Key', 'api-key', 'x-goog-api-key', 'X-Auth-Token']) {
      const r = migrateMcpServer({ name: 'k', transport: 'http', url: 'https://k.dev/mcp', headers: { [h]: 'sekrit-1' } }, new Set());
      expect(r.manifest.auth, h).toEqual({ kind: 'token', header: h });
      expect(r.secrets).toEqual({ staticToken: 'sekrit-1' });
      expect(JSON.stringify(r.manifest)).not.toContain('sekrit-1');
    }
    // Harmless header stays; two candidates are ambiguous so both stay.
    const plain = migrateMcpServer({ name: 'k', transport: 'http', url: 'https://k.dev/mcp', headers: { 'X-Team': 'blue' } }, new Set());
    expect(plain.manifest.auth).toEqual({ kind: 'none' });
    const two = migrateMcpServer({ name: 'k', transport: 'http', url: 'https://k.dev/mcp', headers: { 'X-Key': 'a', 'X-Token': 'b' } }, new Set());
    expect(two.manifest.auth).toEqual({ kind: 'none' });
  });

  it('warns on an empty Bearer token and does not connect', () => {
    const r = migrateMcpServer({ name: 'e', transport: 'http', url: 'https://e.dev/mcp', headers: { Authorization: 'Bearer ' } }, new Set());
    expect(r.secrets).toBeUndefined();
    expect(r.connect).toBe(false);
    expect(r.warnings.some((w) => /empty/i.test(w))).toBe(true);
  });

  it('sse sets protocol', () => {
    const r = migrateMcpServer({ name: 's', transport: 'sse', url: 'https://s.dev/sse', permissionTier: 'approval' }, new Set());
    expect(r.manifest.transport).toEqual({ type: 'remote-mcp', url: 'https://s.dev/sse', protocol: 'sse' });
    expect(r.manifest.toolPolicy).toBeUndefined();
    expect(valid(r.manifest).ok).toBe(true);
  });

  it('stdio ignores headers with a warning', () => {
    const r = migrateMcpServer({ name: 'x', transport: 'stdio', command: 'c', headers: { A: 'b' } }, new Set());
    expect(r.manifest.auth).toEqual({ kind: 'none' });
    expect(r.warnings.some((w) => /header/i.test(w))).toBe(true);
  });

  it('prefixes mcp- on a built-in id or empty slug, and de-dupes against taken', () => {
    expect(migrateMcpServer({ name: 'GitHub', transport: 'http', url: 'https://g.dev' }, new Set()).manifest.id).toBe('mcp-github');
    expect(migrateMcpServer({ name: '!!!', transport: 'http', url: 'https://g.dev' }, new Set()).manifest.id).toMatch(/^mcp-[a-z]/);
    const taken = new Set(['acme', 'acme-2']);
    const r = migrateMcpServer({ name: 'Acme', transport: 'http', url: 'https://g.dev' }, taken);
    expect(r.manifest.id).toBe('acme-3');
    expect(r.manifest.account).toBe('acme-3');
    expect(migrateMcpServer({ name: 'a'.repeat(60), transport: 'http', url: 'https://g.dev' }, new Set()).manifest.id.length).toBeLessThanOrEqual(40);
  });
});

function setup(entries: MCPServerEntry[], o: {
  failSave?: (id: string) => boolean;
  failBackup?: boolean;
  failConfigSave?: boolean;
  saved?: Record<string, ConnectorManifest>;
  store?: Map<string, AccountSecrets>;
  extraTaken?: string[];
  skippedNames?: string[];
} = {}) {
  const config: McpMigrationDeps['config'] = { mcpServers: entries };
  if (o.skippedNames) config.mcpServersSkipped = o.skippedNames;
  const saved: Record<string, ConnectorManifest> = o.saved ?? {};
  const store = o.store ?? new Map<string, AccountSecrets>();
  const secrets: SecretStore = {
    get: async (a) => store.get(a) ?? null,
    set: async (a, s) => { store.set(a, s); },
    delete: async (a) => { store.delete(a); },
  };
  const backups: string[] = [];
  const record = vi.fn();
  const reportError = vi.fn();
  const saveConfig = vi.fn(() => { if (o.failConfigSave) throw new Error('EACCES'); });
  const deps: McpMigrationDeps = {
    config, saveConfig, secrets, now: () => 1234, record, reportError,
    saveCustom: (m) => { if (o.failSave?.(m.id)) throw new Error('disk full'); saved[m.id] = m; },
    deleteCustom: (id) => { delete saved[id]; },
    takenIds: () => [...Object.keys(saved), ...(o.extraTaken ?? [])],
    existingMigrated: () => Object.values(saved)
      .filter((m) => m.description === MIGRATED_DESCRIPTION)
      .map((m) => ({ id: m.id, name: m.name })),
    writeBackup: (json) => { if (o.failBackup) throw new Error('backup failed'); backups.push(json); },
  };
  return { config, saved, store, backups, record, reportError, saveConfig, deps };
}

describe('runMcpMigration', () => {
  const entries: MCPServerEntry[] = [
    { name: 'Files', transport: 'stdio', command: 'npx', args: ['fs'], env: { TOKEN: 'sekrit' } },
    { name: 'Acme', transport: 'http', url: 'https://mcp.acme.dev/mcp', headers: { Authorization: 'Bearer tok' } },
    { name: 'Legacy', transport: 'sse', url: 'https://l.dev/sse', autoStart: false },
    { name: 'GitHub', transport: 'http', url: 'https://g.dev/mcp' },
  ];

  it('migrates everything: manifests, secrets, connections, backup, cleared config, flag, one activity entry', async () => {
    const s = setup(entries);
    const r = await runMcpMigration(s.deps);
    expect(r).toMatchObject({ migrated: ['Files', 'Acme', 'Legacy', 'GitHub'], failed: [], skipped: [] });
    expect(Object.keys(s.saved).sort()).toEqual(['acme', 'files', 'legacy', 'mcp-github']);
    expect(s.store.get('acme')).toEqual({ staticToken: 'tok' });
    expect(s.config.connections).toEqual({
      files: { connectorId: 'files', account: 'files', connectedAt: 1234 },
      acme: { connectorId: 'acme', account: 'acme', connectedAt: 1234 },
      'mcp-github': { connectorId: 'mcp-github', account: 'mcp-github', connectedAt: 1234 },
    });
    expect(JSON.parse(s.backups[0]!)).toEqual(entries);
    expect(s.config.mcpServers).toEqual([]);
    expect(s.config.mcpServersMigratedAt).toBe(1234);
    expect(s.record).toHaveBeenCalledTimes(1);
    const rec = s.record.mock.calls[0]![0] as { kind: string; status: string; title: string; detail?: string };
    expect(rec).toMatchObject({ kind: 'system', status: 'ok', title: 'Moved 4 MCP servers from Settings into Integrations' });
    expect(rec.detail).toContain('Files');
    expect(rec.detail).toContain('TOKEN');          // warnings (keys only) folded into the entry
    expect(JSON.stringify(rec)).not.toContain('sekrit');
    expect(JSON.stringify(rec)).not.toContain('tok"');
    expect(s.reportError).not.toHaveBeenCalled();
  });

  it('does nothing when already migrated or empty', async () => {
    const a = setup(entries); a.config.mcpServersMigratedAt = 5;
    await runMcpMigration(a.deps);
    expect(a.saved).toEqual({});
    const b = setup([]);
    await runMcpMigration(b.deps);
    expect(b.config.mcpServersMigratedAt).toBeUndefined();
    expect(b.backups).toEqual([]);
  });

  it('an I/O failure keeps that entry (retried), reports it, leaves the flag unset; others still move', async () => {
    const s = setup(entries, { failSave: (id) => id === 'acme' });
    const r = await runMcpMigration(s.deps);
    expect(r.failed).toEqual(['Acme']);
    expect(s.config.mcpServers).toEqual([entries[1]]);
    expect(s.config.mcpServersMigratedAt).toBeUndefined();
    expect(s.reportError).toHaveBeenCalledTimes(1);
    expect(s.store.has('acme')).toBe(false);
    expect(s.config.connections?.acme).toBeUndefined();
    expect(Object.keys(s.saved)).toHaveLength(3);
    expect(JSON.parse(s.backups[0]!)).toEqual([entries[0], entries[2], entries[3]]);
  });

  it.each([
    ['writeBackup throws', { failBackup: true }],
    ['saveConfig throws', { failConfigSave: true }],
  ])('%s: rolls back — config untouched, manifests and secrets removed, nothing recorded', async (_n, o) => {
    const s = setup(entries, o);
    s.config.connections = { existing: { connectorId: 'existing', account: 'x', connectedAt: 1 } };
    const before = structuredClone(s.config);
    const r = await runMcpMigration(s.deps);
    expect(r.migrated).toEqual([]);
    expect(r.failed.length).toBe(4);
    expect(s.config).toEqual(before);
    expect(s.config.connections).toEqual(before.connections);
    expect(s.saved).toEqual({});
    expect(s.store.size).toBe(0);
    expect(s.record).not.toHaveBeenCalled();
    expect(s.reportError).toHaveBeenCalled();
  });

  it('validation failures are final: kept for the legacy manager, listed once, flag still set', async () => {
    const bad: MCPServerEntry = { name: 'Insecure', transport: 'http', url: 'http://example.com/mcp' };
    const s = setup([bad, entries[0]!]);
    const r = await runMcpMigration(s.deps);
    expect(r).toMatchObject({ migrated: ['Files'], failed: [], skipped: ['Insecure'] });
    expect(s.config.mcpServers).toEqual([bad]);
    expect(s.config.mcpServersSkipped).toEqual(['Insecure']);
    expect(s.config.mcpServersMigratedAt).toBe(1234);
    expect(s.reportError).toHaveBeenCalledTimes(1);
  });

  it('only invalid entries: still flags done, nothing written', async () => {
    const bad: MCPServerEntry = { name: 'Empty', transport: 'stdio', command: '' };
    const s = setup([bad]);
    await runMcpMigration(s.deps);
    expect(s.config.mcpServersMigratedAt).toBe(1234);
    expect(s.config.mcpServers).toEqual([bad]);
    expect(s.backups).toEqual([]);
    expect(s.record).not.toHaveBeenCalled();
  });

  it('an already-skipped entry is not retried or re-reported while a failed one retries', async () => {
    const bad: MCPServerEntry = { name: 'Insecure', transport: 'http', url: 'http://example.com/mcp' };
    const s = setup([bad, entries[0]!], { skippedNames: ['Insecure'] });
    await runMcpMigration(s.deps);
    expect(s.reportError).not.toHaveBeenCalled();
    expect(s.config.mcpServers).toEqual([bad]);
  });

  it('avoids ids already taken (including unparsable files)', async () => {
    const s = setup([entries[0]!], { extraTaken: ['files'] });
    await runMcpMigration(s.deps);
    expect(Object.keys(s.saved)).toEqual(['files-2']);
  });

  it('after a crash mid-migration, the retry reuses the same ids and leaves no orphans', async () => {
    // State a killed run left behind: two manifests and a secret written, config never updated.
    const first = setup(entries);
    for (const e of [entries[0]!, entries[1]!]) {
      const c = migrateMcpServer(e, new Set(Object.keys(first.saved)));
      first.saved[c.manifest.id] = c.manifest;
      if (c.secrets) first.store.set(c.manifest.id, c.secrets);
    }
    const retry = setup(entries, { saved: first.saved, store: first.store });
    await runMcpMigration(retry.deps);
    expect(Object.keys(retry.saved).sort()).toEqual(['acme', 'files', 'legacy', 'mcp-github']);
    expect([...retry.store.keys()]).toEqual(['acme']);
  });
});

describe('listCustomManifests', () => {
  it('unions file basenames with parsed ids and finds migrated manifests', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-mig-'));
    try {
      fs.writeFileSync(path.join(dir, 'corrupt.json'), '{not json');
      fs.writeFileSync(path.join(dir, 'misnamed.json'), JSON.stringify({ id: 'other-id', name: 'M' }));
      fs.writeFileSync(path.join(dir, 'mine.json'), JSON.stringify({ id: 'mine', name: 'Mine', description: MIGRATED_DESCRIPTION }));
      fs.writeFileSync(path.join(dir, 'liar.json'), JSON.stringify({ id: 'elsewhere', name: 'Liar', description: MIGRATED_DESCRIPTION }));
      const r = listCustomManifests(dir);
      expect(r.taken.sort()).toEqual(['corrupt', 'elsewhere', 'liar', 'mine', 'misnamed', 'other-id']);
      expect(r.migrated).toEqual([{ id: 'mine', name: 'Mine' }]);
      expect(listCustomManifests(path.join(dir, 'nope'))).toEqual({ taken: [], migrated: [] });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('appendBackup', () => {
  it('writes 0600, appends on retry, and moves an unparsable file aside', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-bak-'));
    const p = path.join(dir, 'b.json');
    try {
      appendBackup(p, JSON.stringify([{ name: 'a' }]), 77);
      appendBackup(p, JSON.stringify([{ name: 'b' }]), 77);
      expect(JSON.parse(fs.readFileSync(p, 'utf-8'))).toEqual([{ name: 'a' }, { name: 'b' }]);
      expect(fs.statSync(p).mode & 0o777).toBe(0o600);
      fs.writeFileSync(p, 'garbage');
      appendBackup(p, JSON.stringify([{ name: 'c' }]), 77);
      expect(fs.readFileSync(`${p}.bak-77`, 'utf-8')).toBe('garbage');
      expect(JSON.parse(fs.readFileSync(p, 'utf-8'))).toEqual([{ name: 'c' }]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
