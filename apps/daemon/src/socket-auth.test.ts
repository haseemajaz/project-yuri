import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isAllowedOrigin, removeTokenFile, takeSocketAuth, tokenFromUrl, tokenMatches, verifyUpgrade, writeTokenFile } from './socket-auth';

const TOKEN = 'a'.repeat(64);

describe('isAllowedOrigin', () => {
  it('allows the packaged renderer and loopback dev servers by default', () => {
    expect(isAllowedOrigin('file://', null)).toBe(true);
    expect(isAllowedOrigin('http://localhost:5173', null)).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:5174', null)).toBe(true);
    expect(isAllowedOrigin('http://[::1]:5173', null)).toBe(true);
  });

  it('refuses web pages, opaque origins and a missing origin', () => {
    for (const o of [undefined, '', 'null', 'https://evil.example', 'http://localhost.evil.example', 'http://127.0.0.1.nip.io:5173', 'chrome-extension://abc', 'http://localhost:5173/path', 'ws://localhost:5173']) {
      expect(isAllowedOrigin(o, null)).toBe(false);
    }
  });

  it('with an explicit list, allows exactly that list', () => {
    expect(isAllowedOrigin('file://', ['file://'])).toBe(true);
    expect(isAllowedOrigin('http://localhost:5173', ['file://'])).toBe(false);
  });
});

describe('token', () => {
  it('is read from the query string', () => {
    expect(tokenFromUrl(`/?token=${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromUrl(`/?mode=wake&enabled=true&token=${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromUrl('/')).toBeNull();
    expect(tokenFromUrl(undefined)).toBeNull();
  });

  it('matches only the exact token', () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(TOKEN.slice(1), TOKEN)).toBe(false);
    expect(tokenMatches('b'.repeat(64), TOKEN)).toBe(false);
    expect(tokenMatches(null, TOKEN)).toBe(false);
    expect(tokenMatches('', '')).toBe(false);
  });
});

describe('verifyUpgrade', () => {
  const auth = { token: TOKEN, origins: null };

  it('accepts the renderer with its token', () => {
    expect(verifyUpgrade({ origin: 'file://', url: `/?token=${TOKEN}` }, auth)).toEqual({ ok: true });
  });

  it('refuses a foreign origin even with the token, and the renderer without it', () => {
    expect(verifyUpgrade({ origin: 'https://evil.example', url: `/?token=${TOKEN}` }, auth)).toMatchObject({ ok: false, code: 403 });
    expect(verifyUpgrade({ origin: 'file://', url: '/' }, auth)).toMatchObject({ ok: false, code: 401 });
    expect(verifyUpgrade({ origin: 'file://', url: '/?token=wrong' }, auth)).toMatchObject({ ok: false, code: 401 });
  });
});

describe('takeSocketAuth', () => {
  it('takes the token out of the environment so children do not inherit it', () => {
    const env: NodeJS.ProcessEnv = { YURI_DAEMON_TOKEN: TOKEN, YURI_ALLOWED_ORIGINS: 'file://' };
    expect(takeSocketAuth(env)).toEqual({ token: TOKEN, origins: ['file://'] });
    expect(env.YURI_DAEMON_TOKEN).toBeUndefined();
  });

  it('makes its own token when none (or a weak one) is given, and keeps the default origins', () => {
    const a = takeSocketAuth({});
    expect(a.token).toMatch(/^[0-9a-f]{64}$/);
    expect(a.origins).toBeNull();
    expect(takeSocketAuth({ YURI_DAEMON_TOKEN: 'short' }).token).not.toBe('short');
    expect(takeSocketAuth({}).token).not.toBe(a.token);
  });
});

describe('token file', () => {
  it('is written 0600 and removed only while it is still ours', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-token-'));
    const file = path.join(dir, '.yuri', 'daemon-token');
    writeTokenFile(TOKEN, file);
    expect(fs.readFileSync(file, 'utf8')).toBe(TOKEN);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);

    writeTokenFile('b'.repeat(64), file); // a newer daemon took over
    removeTokenFile(TOKEN, file);
    expect(fs.existsSync(file)).toBe(true);
    removeTokenFile('b'.repeat(64), file);
    expect(fs.existsSync(file)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
