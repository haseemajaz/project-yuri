import * as fs from 'node:fs';
import * as path from 'node:path';
import { BUILTIN_CONNECTORS, validateManifest, type ConnectorManifest, type Transport } from '@yuri/connectors';
import type { ConnectionRecord, MCPServerEntry } from '@yuri/shared-types';
import type { SecretStore } from './secret-store.js';

/** One-time move of the hand-added Settings MCP servers into Integrations as custom connectors. */

/** Marks a manifest as written by this migration (lets a crashed run's output be reused, not duplicated). */
export const MIGRATED_DESCRIPTION = 'Migrated from Settings → MCP servers.';
const CREDENTIAL_HEADER = /key|token|secret|cookie|auth/i;
const MAX_ID = 40;
const BUILTIN_IDS = new Set(BUILTIN_CONNECTORS.flatMap((m) => [m.id, m.account]));

export interface McpConversion {
  manifest: ConnectorManifest;
  secrets?: { staticToken: string };
  connect: boolean;
  warnings: string[];
}

const slug = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAX_ID).replace(/-+$/, '');

function pickId(name: string, taken: Set<string>): string {
  let base = slug(name);
  if (!base || BUILTIN_IDS.has(base)) base = `mcp-${base || 'server'}`.slice(0, MAX_ID).replace(/-+$/, '');
  let id = base;
  for (let n = 2; taken.has(id) || BUILTIN_IDS.has(id); n++) {
    const suffix = `-${n}`;
    id = `${base.slice(0, MAX_ID - suffix.length).replace(/-+$/, '')}${suffix}`;
  }
  return id;
}

/** Pure: entry → manifest (+ the secret to store, kept out of the manifest). */
export function migrateMcpServer(entry: MCPServerEntry, taken: Set<string>, reuseId?: string): McpConversion {
  const id = reuseId ?? pickId(entry.name, taken);
  const warnings: string[] = [];
  const headers = { ...(entry.headers ?? {}) };
  let auth: ConnectorManifest['auth'] = { kind: 'none' };
  let secrets: McpConversion['secrets'];
  let transport: Transport;

  if (entry.transport === 'stdio') {
    transport = { type: 'local-mcp', command: entry.command ?? '', args: entry.args ?? [], ...(entry.env ? { env: entry.env } : {}) };
    const keys = Object.keys(entry.env ?? {});
    if (keys.length > 0) warnings.push(`Environment variables stay in the connector file: ${keys.join(', ')}`);
    if (Object.keys(headers).length > 0) warnings.push('Headers are not used by a local (stdio) server and were dropped.');
  } else {
    const names = Object.keys(headers);
    const authName = names.find((k) => k.toLowerCase() === 'authorization');
    // No Authorization header: a lone credential-looking one (X-API-Key, …) is still a secret.
    const credentials = names.filter((k) => CREDENTIAL_HEADER.test(k));
    const secretName = authName ?? (credentials.length === 1 ? credentials[0] : undefined);
    if (secretName !== undefined) {
      const value = headers[secretName]!;
      const bearer = secretName === authName && /^bearer /i.test(value);
      const token = bearer ? value.slice('Bearer '.length).trim() : value.trim();
      auth = { kind: 'token', header: secretName, ...(bearer ? { prefix: 'Bearer ' } : {}) };
      if (token) secrets = { staticToken: token };
      else warnings.push('The Authorization header had an empty token; add one in Integrations to connect.');
      delete headers[secretName];
    }
    transport = {
      type: 'remote-mcp',
      url: entry.url ?? '',
      ...(entry.transport === 'sse' ? { protocol: 'sse' as const } : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    };
  }

  const secretlessToken = auth.kind === 'token' && !secrets;
  const manifest: ConnectorManifest = {
    id,
    name: entry.name,
    description: MIGRATED_DESCRIPTION,
    category: 'other',
    account: id,
    custom: true,
    transport,
    auth,
    ...(entry.permissionTier === 'safe' ? { toolPolicy: { free: ['*'] } } : {}),
  };
  return { manifest, ...(secrets ? { secrets } : {}), connect: entry.autoStart !== false && !(secretlessToken), warnings };
}

export interface McpMigrationDeps {
  config: {
    mcpServers?: MCPServerEntry[];
    mcpServersMigratedAt?: number;
    mcpServersSkipped?: string[];
    connections?: Record<string, ConnectionRecord>;
  };
  /** Must THROW when the write fails: the migration only counts as done once this succeeds. */
  saveConfig: () => void;
  secrets: SecretStore;
  now: () => number;
  /** Custom-manifest writer; throws on failure. */
  saveCustom: (m: ConnectorManifest) => void;
  deleteCustom: (id: string) => void;
  /** Every custom-connector id/file name already on disk, parsable or not. */
  takenIds: () => string[];
  /** Manifests an earlier (crashed or rolled-back) run of this migration left behind. */
  existingMigrated: () => { id: string; name: string }[];
  /** Persists the original entries (contains secrets: caller writes 0600 and never logs). */
  writeBackup: (json: string) => void;
  record: (e: { kind: 'system'; status: 'ok'; title: string; detail?: string }) => void;
  reportError: (title: string, detail: string) => void;
}

export interface McpMigrationResult { migrated: string[]; failed: string[]; skipped: string[] }

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/**
 * Moves each hand-added server into a custom connector.
 *  - Invalid entries (validation) are final: they stay under the legacy manager, are listed in
 *    `mcpServersSkipped` and never retried.
 *  - I/O failures (Keychain, disk) leave the entry in `mcpServers` and the flag unset: retried next start.
 *  - Nothing in `config` changes until the backup and the config write have succeeded; if either
 *    throws, this run's manifests and secrets are removed again and `config` is restored.
 */
export async function runMcpMigration(deps: McpMigrationDeps): Promise<McpMigrationResult> {
  const { config } = deps;
  const entries = config.mcpServers ?? [];
  if (entries.length === 0 || config.mcpServersMigratedAt) return { migrated: [], failed: [], skipped: [] };

  const taken = new Set(deps.takenIds());
  const reusable = deps.existingMigrated();
  const previouslySkipped = new Set(config.mcpServersSkipped ?? []);
  const reserved = BUILTIN_CONNECTORS.map((m) => m.id);

  const moved: MCPServerEntry[] = [];
  const failed: MCPServerEntry[] = [];
  const newSkipped: MCPServerEntry[] = [];
  const written: { id: string; secret: boolean }[] = [];
  const records: Record<string, ConnectionRecord> = {};
  const notes: string[] = [];
  const usedReuse = new Set<string>();

  const rollback = async () => {
    for (const w of written) {
      try { deps.deleteCustom(w.id); } catch { /* best effort */ }
      if (w.secret) await deps.secrets.delete(w.id).catch(() => {});
    }
  };

  for (const entry of entries) {
    if (previouslySkipped.has(entry.name)) continue;
    const reuse = reusable.find((r) => r.name === entry.name && !usedReuse.has(r.id))?.id;
    const c = migrateMcpServer(entry, taken, reuse);
    const v = validateManifest(c.manifest, { reservedIds: reserved });
    if (!v.ok) {
      newSkipped.push(entry);
      deps.reportError(`integrations · "${entry.name}" stays in Settings`, `It can't be converted (${v.errors.join('; ').slice(0, 200)}) and keeps running as before.`);
      continue;
    }
    const id = c.manifest.id;
    let wroteSecret = false;
    try {
      if (c.secrets) { await deps.secrets.set(id, c.secrets); wroteSecret = true; }
      deps.saveCustom(c.manifest);
    } catch (e) {
      if (wroteSecret) await deps.secrets.delete(id).catch(() => {});
      failed.push(entry);
      deps.reportError(`integrations · could not move "${entry.name}"`, `It stays in Settings and is retried next start: ${errText(e)}`);
      continue;
    }
    written.push({ id, secret: wroteSecret });
    if (reuse) usedReuse.add(id); else taken.add(id);
    if (c.connect) records[id] = { connectorId: id, account: id, connectedAt: deps.now() };
    for (const w of c.warnings) notes.push(`${entry.name}: ${w}`);
    moved.push(entry);
  }

  if (moved.length === 0 && newSkipped.length === 0) {
    return { migrated: [], failed: failed.map((e) => e.name), skipped: [] };
  }

  const snapshot = {
    mcpServers: config.mcpServers,
    connections: config.connections,
    mcpServersMigratedAt: config.mcpServersMigratedAt,
    mcpServersSkipped: config.mcpServersSkipped,
  };
  try {
    if (moved.length > 0) deps.writeBackup(JSON.stringify(moved, null, 2));
    const movedSet = new Set(moved);
    config.mcpServers = entries.filter((e) => !movedSet.has(e));
    if (Object.keys(records).length > 0) config.connections = { ...(config.connections ?? {}), ...records };
    if (newSkipped.length > 0) config.mcpServersSkipped = [...(config.mcpServersSkipped ?? []), ...newSkipped.map((e) => e.name)];
    if (failed.length === 0) config.mcpServersMigratedAt = deps.now();
    deps.saveConfig();
  } catch (e) {
    Object.assign(config, snapshot);
    for (const k of Object.keys(snapshot) as (keyof typeof snapshot)[]) if (snapshot[k] === undefined) delete config[k];
    await rollback();
    deps.reportError('integrations · could not move your MCP servers', `Nothing was changed; retried next start: ${errText(e)}`);
    return { migrated: [], failed: [...moved, ...failed].map((x) => x.name), skipped: [] };
  }

  if (moved.length > 0) {
    deps.record({
      kind: 'system',
      status: 'ok',
      title: `Moved ${moved.length} MCP server${moved.length === 1 ? '' : 's'} from Settings into Integrations`,
      detail: [moved.map((m) => m.name).join(', '), ...notes].join(' · '),
    });
  }
  return { migrated: moved.map((m) => m.name), failed: failed.map((m) => m.name), skipped: newSkipped.map((m) => m.name) };
}

/** Custom-connector ids on disk: file basenames UNION parsed ids (a corrupt or misnamed file still blocks its name). */
export function listCustomManifests(dir: string): { taken: string[]; migrated: { id: string; name: string }[] } {
  let files: string[];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return { taken: [], migrated: [] }; }
  const taken = new Set<string>();
  const migrated: { id: string; name: string }[] = [];
  for (const f of files) {
    const base = f.slice(0, -'.json'.length);
    taken.add(base);
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8')) as { id?: unknown; name?: unknown; description?: unknown };
      if (typeof m.id === 'string') taken.add(m.id);
      if (m.description === MIGRATED_DESCRIPTION && m.id === base && typeof m.name === 'string') migrated.push({ id: base, name: m.name });
    } catch { /* unreadable: its file name still counts */ }
  }
  return { taken: [...taken], migrated };
}

/** Adds entries to the 0600 backup; an existing file that doesn't parse is moved aside, never overwritten. */
export function appendBackup(file: string, json: string, ts: number): void {
  let all = JSON.parse(json) as unknown[];
  let existing: string | null = null;
  try { existing = fs.readFileSync(file, 'utf-8'); } catch { /* first run */ }
  if (existing !== null) {
    try {
      const prev = JSON.parse(existing) as unknown;
      if (!Array.isArray(prev)) throw new Error('not an array');
      all = [...prev, ...all];
    } catch {
      fs.renameSync(file, `${file}.bak-${ts}`);
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(all, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.chmodSync(file, 0o600);
}
