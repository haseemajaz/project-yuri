import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { TokenSet } from '@yuri/connectors';

export interface AccountSecrets {
  /** The user's OWN OAuth client. Never holds Yuri's built-in client (see clientSource). */
  clientId?: string;
  clientSecret?: string;
  /**
   * Which client the sign-in was made with. 'builtin' = Yuri's built-in client, resolved
   * from the daemon's config at refresh/launch time and never copied in here. Absent on
   * older records, which are the user's own.
   */
  clientSource?: 'own' | 'builtin';
  token?: TokenSet;
  staticToken?: string;
  /** Dynamic Client Registration result for mcp-oauth. */
  registeredClient?: { clientId: string; clientSecret?: string };
}

export interface SecretStore {
  get(account: string): Promise<AccountSecrets | null>;
  set(account: string, s: AccountSecrets): Promise<void>;
  delete(account: string): Promise<void>;
}

type Runner = (stdin: string, args: string[]) => Promise<{ code: number; stdout: string }>;

const KEYCHAIN_ACCOUNT = 'yuri';
const NOT_FOUND = 44;

const service = (account: string) => `yuri.connector.${account}`;

/**
 * Builds the `security` invocation. A set goes through `security -i` with the command
 * on stdin so the secret never appears in argv (visible to `ps`). `value` must be
 * base64-safe (no whitespace or quotes), so it needs no escaping. No `quit` line: this
 * macOS has no such command in -i mode (it errors, exit 1); EOF on stdin ends the session.
 * `security -i` splits lines over ~4096 chars, so callers keep `value` well under that.
 */
export function keychainCommands(
  op: 'set',
  account: string,
  value: string,
  kcAccount?: string,
): { args: string[]; stdin: string };
export function keychainCommands(
  op: 'get' | 'delete',
  account: string,
  value?: undefined,
  kcAccount?: string,
): { args: string[]; stdin: string };
export function keychainCommands(
  op: 'set' | 'get' | 'delete',
  account: string,
  value?: string,
  kcAccount: string = KEYCHAIN_ACCOUNT,
): { args: string[]; stdin: string } {
  const svc = service(account);
  switch (op) {
    case 'set':
      return {
        args: ['-i'],
        stdin: `add-generic-password -U -s ${svc} -a ${kcAccount} -w ${value ?? ''}\n`,
      };
    case 'get':
      return { args: ['find-generic-password', '-s', svc, '-a', kcAccount, '-w'], stdin: '' };
    case 'delete':
      return { args: ['delete-generic-password', '-s', svc, '-a', kcAccount], stdin: '' };
  }
}

const defaultRunner: Runner = (stdin, args) =>
  new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/security', args, { stdio: ['pipe', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout }));
    child.stdin.end(stdin);
  });

const CHUNK_CHARS = 3000;
const HEAD_PREFIX = 'v2:';

const chunkAccount = (gen: string, i: number) => `yuri.${gen}.${i}`;

/**
 * macOS Keychain-backed store. Never logs secret values or command text.
 *
 * A secret is base64 JSON split into <=3000-char chunk items (keychain account
 * `yuri.<gen>.<i>`) plus a head item (`yuri`) `v2:<gen>:<count>` written last, so a
 * failed write never replaces a valid existing secret. A head without the `v2:` prefix
 * is the legacy single-item form and is still readable.
 */
export class KeychainSecretStore implements SecretStore {
  constructor(private readonly run: Runner = defaultRunner) {}

  private async readItem(account: string, kcAccount: string): Promise<string | null> {
    const { args, stdin } = keychainCommands('get', account, undefined, kcAccount);
    const { code, stdout } = await this.run(stdin, args);
    if (code === NOT_FOUND) return null;
    if (code !== 0) throw new Error(`Keychain read failed (exit ${code})`);
    return stdout.trim();
  }

  private async writeItem(account: string, kcAccount: string, value: string): Promise<void> {
    const { args, stdin } = keychainCommands('set', account, value, kcAccount);
    const { code } = await this.run(stdin, args);
    if (code !== 0) throw new Error(`Keychain write failed (exit ${code})`);
  }

  private async deleteItem(account: string, kcAccount: string): Promise<void> {
    const { args, stdin } = keychainCommands('delete', account, undefined, kcAccount);
    const { code } = await this.run(stdin, args);
    if (code !== 0 && code !== NOT_FOUND) throw new Error(`Keychain delete failed (exit ${code})`);
  }

  private parseHead(head: string): { gen: string; count: number } | null {
    if (!head.startsWith(HEAD_PREFIX)) return null;
    const [gen, count] = head.slice(HEAD_PREFIX.length).split(':');
    const n = Number(count);
    if (!gen || !Number.isInteger(n) || n < 0) return null;
    return { gen, count: n };
  }

  async get(account: string): Promise<AccountSecrets | null> {
    const head = await this.readItem(account, KEYCHAIN_ACCOUNT);
    if (head === null) return null;
    let b64 = head;
    if (head.startsWith(HEAD_PREFIX)) {
      const parsed = this.parseHead(head);
      if (!parsed) throw new Error(`Keychain item for '${account}' is corrupt`);
      const parts: string[] = [];
      for (let i = 0; i < parsed.count; i++) {
        const piece = await this.readItem(account, chunkAccount(parsed.gen, i));
        if (piece === null) throw new Error(`Keychain item for '${account}' is corrupt (missing chunk)`);
        parts.push(piece);
      }
      b64 = parts.join('');
    }
    try {
      return JSON.parse(Buffer.from(b64, 'base64').toString('utf8')) as AccountSecrets;
    } catch {
      throw new Error(`Keychain item for '${account}' could not be parsed`);
    }
  }

  async set(account: string, s: AccountSecrets): Promise<void> {
    const b64 = Buffer.from(JSON.stringify(s), 'utf8').toString('base64');
    const pieces: string[] = [];
    for (let i = 0; i < b64.length; i += CHUNK_CHARS) pieces.push(b64.slice(i, i + CHUNK_CHARS));

    let previous: { gen: string; count: number } | null = null;
    try {
      const oldHead = await this.readItem(account, KEYCHAIN_ACCOUNT);
      previous = oldHead ? this.parseHead(oldHead) : null;
    } catch { /* best effort: only used for cleanup */ }

    const gen = randomBytes(4).toString('hex');
    const written: number[] = [];
    try {
      for (let i = 0; i < pieces.length; i++) {
        await this.writeItem(account, chunkAccount(gen, i), pieces[i]);
        written.push(i);
      }
      await this.writeItem(account, KEYCHAIN_ACCOUNT, `${HEAD_PREFIX}${gen}:${pieces.length}`);
    } catch (err) {
      for (const i of written) await this.deleteItem(account, chunkAccount(gen, i)).catch(() => {});
      throw err;
    }

    if (previous) {
      for (let i = 0; i < previous.count; i++) {
        await this.deleteItem(account, chunkAccount(previous.gen, i)).catch(() => {});
      }
    }
  }

  async delete(account: string): Promise<void> {
    const head = await this.readItem(account, KEYCHAIN_ACCOUNT);
    if (head === null) return;
    const parsed = this.parseHead(head);
    if (parsed) {
      for (let i = 0; i < parsed.count; i++) await this.deleteItem(account, chunkAccount(parsed.gen, i));
    }
    await this.deleteItem(account, KEYCHAIN_ACCOUNT);
  }
}

export class MemorySecretStore implements SecretStore {
  private readonly items = new Map<string, AccountSecrets>();
  async get(account: string) { return this.items.get(account) ?? null; }
  async set(account: string, s: AccountSecrets) { this.items.set(account, structuredClone(s)); }
  async delete(account: string) { this.items.delete(account); }
}
