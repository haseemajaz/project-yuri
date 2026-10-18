import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { ConnectorManifest } from '@yuri/connectors';
import { createLogoCache, pickIconHref, sniffImageType } from './logo-cache';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0h1v1z"/></svg>';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const DAY = 24 * 60 * 60 * 1000;

const manifest = (o: Partial<ConnectorManifest> = {}): ConnectorManifest => ({
  id: 'thing', name: 'Thing', description: 'd', category: 'other', account: 'thing',
  transport: { type: 'remote-mcp', url: 'https://x.example/mcp' }, auth: { kind: 'none' }, ...o,
});

type Route = { body: string | Buffer; type?: string; status?: number; url?: string };
function fakeFetch(routes: Record<string, Route>) {
  const calls: string[] = [];
  const impl = vi.fn(async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    const r = routes[url];
    if (!r) return new Response('nope', { status: 404 });
    const res = new Response(r.body, { status: r.status ?? 200, headers: r.type ? { 'content-type': r.type } : {} });
    if (r.url) Object.defineProperty(res, 'url', { value: r.url });
    return res;
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

let dir: string;
let clock: number;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-logos-')); clock = 1_000_000; });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const mk = (f: typeof fetch) => createLogoCache({ dir, fetchImpl: f, now: () => clock });

describe('sniffImageType', () => {
  const b = (s: string) => new TextEncoder().encode(s);
  it('accepts listed image types and strips parameters', () => {
    expect(sniffImageType(b('x'), 'image/png')).toBe('image/png');
    expect(sniffImageType(b('x'), 'Image/SVG+XML; charset=utf-8')).toBe('image/svg+xml');
    expect(sniffImageType(b('x'), 'image/vnd.microsoft.icon')).toBe('image/vnd.microsoft.icon');
  });
  it('sniffs octet-stream by magic bytes', () => {
    expect(sniffImageType(b(SVG), 'application/octet-stream')).toBe('image/svg+xml');
    expect(sniffImageType(b('<?xml version="1.0"?><svg/>'), 'application/octet-stream')).toBe('image/svg+xml');
    expect(sniffImageType(PNG, 'application/octet-stream')).toBe('image/png');
    expect(sniffImageType(Uint8Array.from([0, 0, 1, 0, 9]), 'application/octet-stream')).toBe('image/x-icon');
  });
  it('rejects everything else', () => {
    expect(sniffImageType(b('<html>'), 'text/html')).toBeNull();
    expect(sniffImageType(b('<html>'), 'application/octet-stream')).toBeNull();
    expect(sniffImageType(PNG, 'text/html')).toBeNull();
  });
});

describe('pickIconHref', () => {
  const base = 'https://site.example/app/page';
  it('prefers apple-touch-icon and resolves relative to the page', () => {
    const html = '<link rel="icon" href="/a.png"><link rel="apple-touch-icon-precomposed" href="t.png">';
    expect(pickIconHref(html, base)).toBe('https://site.example/app/t.png');
  });
  it('falls back to icon / shortcut icon, preferring svg then the largest size', () => {
    expect(pickIconHref('<link rel="shortcut icon" href="/f.ico">', base)).toBe('https://site.example/f.ico');
    expect(pickIconHref('<link rel="icon" sizes="16x16" href="/s.png"><link rel="icon" sizes="64x64" href="/l.png">', base)).toBe('https://site.example/l.png');
    expect(pickIconHref('<link rel="icon" sizes="64x64" href="/l.png"><link rel="icon" href="/m.svg" type="image/svg+xml">', base)).toBe('https://site.example/m.svg');
  });
  it('returns null when there is no usable link, and skips non-https results', () => {
    expect(pickIconHref('<html><head></head></html>', base)).toBeNull();
    expect(pickIconHref('<link rel="stylesheet" href="/x.css">', base)).toBeNull();
    expect(pickIconHref('<link rel="icon" href="data:image/png;base64,AA==">', base)).toBeNull();
  });
});

describe('createLogoCache', () => {
  it('fetches logoUrl and returns a base64 svg data URI', async () => {
    const f = fakeFetch({ 'https://cdn.example/l.svg': { body: SVG, type: 'image/svg+xml' } });
    const c = mk(f.impl);
    const m = manifest({ logoUrl: 'https://cdn.example/l.svg' });
    expect(c.get(m)).toBeUndefined();
    const uri = await c.ensure(m);
    expect(uri).toBe(`data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`);
    expect(c.get(m)).toBe(uri);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'thing.json'), 'utf8'));
    expect(saved).toEqual({ source: 'https://cdn.example/l.svg', fetchedAt: clock, dataUri: uri });
  });

  it('sends no cookies and a Yuri user agent', async () => {
    const f = fakeFetch({ 'https://cdn.example/l.svg': { body: SVG, type: 'image/svg+xml' } });
    await mk(f.impl).ensure(manifest({ logoUrl: 'https://cdn.example/l.svg' }));
    const init = (f.impl as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit;
    expect(init.credentials).toBe('omit');
    expect((init.headers as Record<string, string>)['User-Agent']).toBe('Yuri');
  });

  it('reads a homepage and fetches its relative apple-touch-icon', async () => {
    const f = fakeFetch({
      'https://site.example/': { body: '<link rel="apple-touch-icon" href="/icons/a.png">', type: 'text/html' },
      'https://site.example/icons/a.png': { body: PNG, type: 'image/png' },
    });
    const uri = await mk(f.impl).ensure(manifest({ homepage: 'https://site.example/' }));
    expect(uri).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    expect(f.calls).toEqual(['https://site.example/', 'https://site.example/icons/a.png']);
  });

  it('tries /favicon.ico when the page has no icon link', async () => {
    const ico = Buffer.from([0, 0, 1, 0, 5, 5]);
    const f = fakeFetch({
      'https://site.example/': { body: '<html></html>', type: 'text/html' },
      'https://site.example/favicon.ico': { body: ico, type: 'image/x-icon' },
    });
    const uri = await mk(f.impl).ensure(manifest({ homepage: 'https://site.example/' }));
    expect(uri).toBe(`data:image/x-icon;base64,${ico.toString('base64')}`);
    expect(f.calls).toEqual(['https://site.example/', 'https://site.example/favicon.ico']);
  });

  it('falls back to the homepage when logoUrl fails', async () => {
    const f = fakeFetch({
      'https://site.example/': { body: '<link rel="icon" href="/i.png">', type: 'text/html' },
      'https://site.example/i.png': { body: PNG, type: 'image/png' },
    });
    const uri = await mk(f.impl).ensure(manifest({ logoUrl: 'https://cdn.example/gone.svg', homepage: 'https://site.example/' }));
    expect(uri).toMatch(/^data:image\/png;base64,/);
  });

  it('fails a body over 256 KB', async () => {
    const f = fakeFetch({ 'https://cdn.example/big.png': { body: Buffer.concat([PNG, Buffer.alloc(256 * 1024)]), type: 'image/png' } });
    expect(await mk(f.impl).ensure(manifest({ logoUrl: 'https://cdn.example/big.png' }))).toBeNull();
  });

  it('rejects a non-image type with non-image bytes', async () => {
    const f = fakeFetch({ 'https://cdn.example/x': { body: '<html>hi</html>', type: 'text/html' } });
    expect(await mk(f.impl).ensure(manifest({ logoUrl: 'https://cdn.example/x' }))).toBeNull();
  });

  it('refuses an http source without fetching, and an http final URL', async () => {
    const f = fakeFetch({});
    expect(await mk(f.impl).ensure(manifest({ logoUrl: 'http://cdn.example/l.svg' }))).toBeNull();
    expect(f.calls).toEqual([]);
    const g = fakeFetch({ 'https://cdn.example/r.svg': { body: SVG, type: 'image/svg+xml', url: 'http://evil.example/r.svg' } });
    expect(await mk(g.impl).ensure(manifest({ logoUrl: 'https://cdn.example/r.svg' }))).toBeNull();
  });

  it('returns null with nothing to fetch from', async () => {
    const f = fakeFetch({});
    expect(await mk(f.impl).ensure(manifest())).toBeNull();
    expect(f.calls).toEqual([]);
  });

  it('reuses the cache within 30 days, across instances, and refetches after', async () => {
    const f = fakeFetch({ 'https://cdn.example/l.svg': { body: SVG, type: 'image/svg+xml' } });
    const m = manifest({ logoUrl: 'https://cdn.example/l.svg' });
    await mk(f.impl).ensure(m);
    clock += 29 * DAY;
    const again = mk(f.impl);
    expect(again.get(m)).toMatch(/^data:image\/svg\+xml/);
    await again.ensure(m);
    expect(f.calls).toHaveLength(1);
    clock += 2 * DAY;
    expect(again.get(m)).toMatch(/^data:image\/svg\+xml/); // expired entries are still served

    await again.ensure(m);
    expect(f.calls).toHaveLength(2);
  });

  it('refetches when the source changes', async () => {
    const f = fakeFetch({
      'https://a.example/l.svg': { body: SVG, type: 'image/svg+xml' },
      'https://b.example/l.svg': { body: SVG.replace('M0', 'M1'), type: 'image/svg+xml' },
    });
    const c = mk(f.impl);
    const a = await c.ensure(manifest({ logoUrl: 'https://a.example/l.svg' }));
    const b = await c.ensure(manifest({ logoUrl: 'https://b.example/l.svg' }));
    expect(f.calls).toHaveLength(2);
    expect(b).not.toBe(a);
    expect(c.get(manifest({ logoUrl: 'https://a.example/l.svg' }))).toBeUndefined();
  });

  it('negative-caches for a day, then retries', async () => {
    const f = fakeFetch({});
    const c = mk(f.impl);
    const m = manifest({ logoUrl: 'https://cdn.example/missing.svg' });
    expect(await c.ensure(m)).toBeNull();
    expect(c.get(m)).toBeUndefined();
    clock += DAY - 1000;
    expect(await c.ensure(m)).toBeNull();
    expect(f.calls).toHaveLength(1);
    clock += 2000;
    await c.ensure(m);
    expect(f.calls).toHaveLength(2);
  });

  it('dedupes concurrent ensure calls', async () => {
    const f = fakeFetch({ 'https://cdn.example/l.svg': { body: SVG, type: 'image/svg+xml' } });
    const c = mk(f.impl);
    const m = manifest({ logoUrl: 'https://cdn.example/l.svg' });
    const [a, b] = await Promise.all([c.ensure(m), c.ensure(m)]);
    expect(a).toBe(b);
    expect(f.calls).toHaveLength(1);
  });

  it('keeps serving an expired logo, and keeps it when the refetch fails', async () => {
    const routes: Record<string, Route> = { 'https://cdn.example/l.svg': { body: SVG, type: 'image/svg+xml' } };
    const f = fakeFetch(routes);
    const m = manifest({ logoUrl: 'https://cdn.example/l.svg' });
    const first = await mk(f.impl).ensure(m);
    clock += 31 * DAY;
    delete routes['https://cdn.example/l.svg'];
    const c = mk(f.impl);
    expect(c.get(m)).toBe(first);
    expect(await c.ensure(m)).toBe(first);
    expect(f.calls).toHaveLength(2);
    expect(c.get(m)).toBe(first);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'thing.json'), 'utf8'));
    expect(saved.dataUri).toBe(first);
    expect(saved.source).toBe('https://cdn.example/l.svg');
    // next retry is in a day, not immediately
    await c.ensure(m);
    expect(f.calls).toHaveLength(2);
    clock += DAY + 1000;
    await c.ensure(m);
    expect(f.calls).toHaveLength(3);
  });

  it.each([
    'https://localhost/l.svg', 'https://foo.localhost/l.svg', 'https://printer.local/l.svg', 'https://db.internal/l.svg',
    'https://127.0.0.1/l.svg', 'https://127.9.9.9/l.svg', 'https://10.1.2.3/l.svg', 'https://172.16.0.1/l.svg',
    'https://172.31.255.255/l.svg', 'https://192.168.1.1/l.svg', 'https://169.254.169.254/l.svg', 'https://0.0.0.0/l.svg',
    'https://[::1]/l.svg', 'https://[fc00::1]/l.svg', 'https://[fd12:3456::1]/l.svg', 'https://[fe80::1]/l.svg',
    'https://[::ffff:127.0.0.1]/l.svg', 'https://[::ffff:10.0.0.1]/l.svg',
  ])('refuses a private/loopback host: %s', async (url) => {
    const f = fakeFetch({ [url]: { body: SVG, type: 'image/svg+xml' } });
    expect(await mk(f.impl).ensure(manifest({ logoUrl: url }))).toBeNull();
    expect(f.calls).toEqual([]);
  });

  it('allows public addresses next to the private ranges', async () => {
    for (const url of ['https://172.32.0.1/l.svg', 'https://8.8.8.8/l.svg', 'https://cdn.example/l.svg']) {
      const f = fakeFetch({ [url]: { body: SVG, type: 'image/svg+xml' } });
      expect(await mk(f.impl).ensure(manifest({ logoUrl: url }))).toMatch(/^data:image\/svg/);
    }
  });

  it('refuses a redirect that lands on a private host', async () => {
    const f = fakeFetch({ 'https://cdn.example/r.svg': { body: SVG, type: 'image/svg+xml', url: 'https://169.254.169.254/r.svg' } });
    expect(await mk(f.impl).ensure(manifest({ logoUrl: 'https://cdn.example/r.svg' }))).toBeNull();
  });

  it('ignores a cache file whose dataUri is not a base64 image data URI', async () => {
    const m = manifest({ logoUrl: 'https://cdn.example/l.svg' });
    for (const bad of ['javascript:alert(1)', 'data:text/html;base64,AA==', 'data:image/png;base64,AA" onerror="x', 'https://x.example/a.png']) {
      fs.writeFileSync(path.join(dir, 'thing.json'), JSON.stringify({ source: m.logoUrl, fetchedAt: clock, dataUri: bad }));
      expect(mk(fakeFetch({}).impl).get(m)).toBeUndefined();
    }
  });

  it('dedupes by id and source: a source change mid-fetch fetches the new source', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const calls: string[] = [];
    const impl = (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('https://a.')) await gate;
      return new Response(SVG, { headers: { 'content-type': 'image/svg+xml' } });
    }) as unknown as typeof fetch;
    const c = mk(impl);
    const first = c.ensure(manifest({ logoUrl: 'https://a.example/l.svg' }));
    const second = c.ensure(manifest({ logoUrl: 'https://b.example/l.svg' }));
    release();
    await Promise.all([first, second]);
    expect(calls.sort()).toEqual(['https://a.example/l.svg', 'https://b.example/l.svg']);
  });

  it('rejects a hostile id without touching the filesystem outside the cache dir', async () => {
    const f = fakeFetch({ 'https://cdn.example/l.svg': { body: SVG, type: 'image/svg+xml' } });
    const c = mk(f.impl);
    const m = manifest({ id: '../evil', logoUrl: 'https://cdn.example/l.svg' });
    await c.ensure(m);
    expect(fs.existsSync(path.join(dir, '..', 'evil.json'))).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
    c.remove?.('../evil');
  });

  it('gives no logo when a homepage redirects to an http final URL', async () => {
    const f = fakeFetch({ 'https://site.example/': { body: '<link rel="icon" href="/i.png">', type: 'text/html', url: 'http://site.example/' } });
    expect(await mk(f.impl).ensure(manifest({ homepage: 'https://site.example/' }))).toBeNull();
    expect(f.calls).toEqual(['https://site.example/', 'https://site.example/favicon.ico']);
  });

  it('remove() deletes the cached file', async () => {
    const f = fakeFetch({ 'https://cdn.example/l.svg': { body: SVG, type: 'image/svg+xml' } });
    const c = mk(f.impl);
    const m = manifest({ logoUrl: 'https://cdn.example/l.svg' });
    await c.ensure(m);
    expect(fs.existsSync(path.join(dir, 'thing.json'))).toBe(true);
    c.remove('thing');
    expect(fs.existsSync(path.join(dir, 'thing.json'))).toBe(false);
    expect(c.get(m)).toBeUndefined();
  });

  it('never throws when fetch rejects', async () => {
    const impl = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    expect(await mk(impl).ensure(manifest({ logoUrl: 'https://cdn.example/l.svg' }))).toBeNull();
  });
});
