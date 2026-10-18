import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ConnectorManifest } from '@yuri/connectors';

/*
 * Connector logos: fetched once by the daemon, cached on disk, and sent to the
 * renderer inline as data URIs (the renderer never loads an outside URL).
 * Source order: manifest.logoUrl, then the icon on manifest.homepage. Every
 * request is https-only (initial and final URL), time- and size-capped, and
 * credential-free; response bodies are never logged.
 */

const IMAGE_CAP = 256 * 1024;
const HTML_CAP = 512 * 1024;
const TIMEOUT_MS = 10_000;
const POSITIVE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 24 * 60 * 60 * 1000;
const SAFE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const IMAGE_TYPES = new Set([
  'image/svg+xml', 'image/png', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/jpeg', 'image/webp', 'image/gif',
]);

interface CacheEntry { source: string; fetchedAt: number; dataUri: string | null }

export interface LogoCache {
  /** The cached data URI if a valid entry exists (synchronous; never fetches). */
  get(manifest: ConnectorManifest): string | undefined;
  /** Resolves the logo (cache first, then network). Never rejects. */
  ensure(manifest: ConnectorManifest): Promise<string | null>;
  /** Forget a connector's cached logo (memory and disk). */
  remove(id: string): void;
}

export interface LogoCacheDeps {
  dir: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** The image MIME type for a response, or null if it is not an accepted image. */
export function sniffImageType(bytes: Uint8Array, contentType: string | null | undefined): string | null {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (IMAGE_TYPES.has(type)) return type;
  if (type !== 'application/octet-stream') return null;
  const head = Buffer.from(bytes.subarray(0, 512)).toString('latin1').trimStart().toLowerCase();
  if (head.startsWith('<svg') || head.startsWith('<?xml')) return 'image/svg+xml';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return 'image/x-icon';
  return null;
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  for (let m = re.exec(tag); m; m = re.exec(tag)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return out;
}

function sizeScore(sizes: string | undefined): number {
  if (!sizes) return 0;
  if (sizes.toLowerCase().includes('any')) return Number.MAX_SAFE_INTEGER;
  let best = 0;
  for (const m of sizes.matchAll(/(\d+)\s*x\s*(\d+)/gi)) best = Math.max(best, Number(m[1]) * Number(m[2]));
  return best;
}

/** The page's best icon as an absolute https URL, or null. */
export function pickIconHref(html: string, baseUrl: string): string | null {
  const touch: string[] = [];
  const icons: Array<{ href: string; svg: boolean; size: number }> = [];
  const resolveHref = (href: string | undefined): URL | null => {
    if (!href || !href.trim()) return null;
    try {
      const u = new URL(href.trim().replace(/&amp;/g, '&'), baseUrl);
      return u.protocol === 'https:' ? u : null;
    } catch { return null; }
  };
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const a = attrs(tag);
    const rels = (a.rel ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const u = resolveHref(a.href);
    if (!u) continue;
    if (rels.some((r) => r.startsWith('apple-touch-icon'))) touch.push(u.toString());
    else if (rels.includes('icon')) {
      icons.push({
        href: u.toString(),
        svg: (a.type ?? '').toLowerCase() === 'image/svg+xml' || /\.svg$/i.test(u.pathname),
        size: sizeScore(a.sizes),
      });
    }
  }
  if (touch.length) return touch[0];
  if (!icons.length) return null;
  const svg = icons.find((i) => i.svg);
  if (svg) return svg.href;
  return icons.reduce((best, i) => (i.size > best.size ? i : best)).href;
}

const DATA_URI = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/;

function privateV4(a: number, b: number): boolean {
  return a === 0 || a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** Expands an IPv6 literal (no brackets) to 8 groups, or null if malformed. */
function v6Groups(h: string): number[] | null {
  let host = h;
  const tail = host.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number);
    host = host.slice(0, host.length - tail[0].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = host.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array<string>(fill).fill('0'), ...rest].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/** Literal-address and well-known-suffix check; no DNS. */
function isPrivateHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) return privateV4(Number(v4[1]), Number(v4[2]));
  if (host.startsWith('[') && host.endsWith(']')) {
    const g = v6Groups(host.slice(1, -1));
    if (!g) return true; // unparseable: refuse
    if (g.every((x) => x === 0) || (g.slice(0, 7).every((x) => x === 0) && g[7] === 1)) return true; // :: and ::1
    if ((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80) return true;
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return privateV4(g[6] >> 8, g[6] & 0xff);
  }
  return false;
}

/** https to a host that is not loopback/private/link-local. */
const isHttps = (u: string): boolean => {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && !isPrivateHost(url.hostname);
  } catch { return false; }
};

export function createLogoCache(deps: LogoCacheDeps): LogoCache {
  const doFetch = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const memory = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<string | null>>();

  const sourceOf = (m: ConnectorManifest): string | undefined => m.logoUrl ?? m.homepage;
  const fileFor = (id: string): string | null => (SAFE_ID.test(id) ? path.join(deps.dir, `${id}.json`) : null);

  const valid = (e: CacheEntry, source: string): boolean =>
    e.source === source && now() - e.fetchedAt < (e.dataUri === null ? NEGATIVE_TTL_MS : POSITIVE_TTL_MS);

  /** The stored entry for this manifest's current source, of any age. */
  function lookup(m: ConnectorManifest): CacheEntry | undefined {
    const source = sourceOf(m);
    if (!source) return undefined;
    const mem = memory.get(m.id);
    if (mem && mem.source === source) return mem;
    const file = fileFor(m.id);
    if (!file) return undefined;
    try {
      const e = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<CacheEntry>;
      if (typeof e.source === 'string' && typeof e.fetchedAt === 'number' && (e.dataUri === null || (typeof e.dataUri === 'string' && DATA_URI.test(e.dataUri)))) {
        const entry = e as CacheEntry;
        if (entry.source === source) { memory.set(m.id, entry); return entry; }
      }
    } catch { /* missing or unreadable: a miss */ }
    return undefined;
  }

  function store(id: string, entry: CacheEntry): void {
    memory.set(id, entry);
    const file = fileFor(id);
    if (!file) return;
    try {
      fs.mkdirSync(deps.dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(entry));
      try {
        fs.renameSync(tmp, file);
      } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
    } catch { /* the logo still works from memory */ }
  }

  /** One capped GET. Null on any failure, a non-https hop, or (unless truncating) an oversize body. */
  async function fetchBytes(url: string, cap: number, truncate: boolean): Promise<{ bytes: Uint8Array; type: string | null; finalUrl: string } | null> {
    if (!isHttps(url)) return null;
    try {
      const res = await doFetch(url, {
        headers: { 'User-Agent': 'Yuri' },
        credentials: 'omit',
        redirect: 'follow',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const finalUrl = res.url || url;
      if (!res.ok || !isHttps(finalUrl)) { void res.body?.cancel().catch(() => {}); return null; }
      const declared = Number(res.headers.get('content-length'));
      if (!truncate && Number.isFinite(declared) && declared > cap) { void res.body?.cancel().catch(() => {}); return null; }
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > cap) {
            void reader.cancel().catch(() => {});
            if (!truncate) return null;
            chunks.push(value.subarray(0, value.length - (total - cap)));
            break;
          }
          chunks.push(value);
        }
      }
      return { bytes: Buffer.concat(chunks), type: res.headers.get('content-type'), finalUrl };
    } catch {
      return null;
    }
  }

  async function fetchImage(url: string): Promise<string | null> {
    const r = await fetchBytes(url, IMAGE_CAP, false);
    if (!r || r.bytes.length === 0) return null;
    const mime = sniffImageType(r.bytes, r.type);
    return mime ? `data:${mime};base64,${Buffer.from(r.bytes).toString('base64')}` : null;
  }

  async function fromHomepage(homepage: string): Promise<string | null> {
    const page = await fetchBytes(homepage, HTML_CAP, true);
    const tried = new Set<string>();
    if (page) {
      const href = pickIconHref(Buffer.from(page.bytes).toString('utf8'), page.finalUrl);
      if (href) {
        tried.add(href);
        const uri = await fetchImage(href);
        if (uri) return uri;
      }
    }
    let favicon: string;
    try { favicon = new URL('/favicon.ico', page?.finalUrl ?? homepage).toString(); } catch { return null; }
    return tried.has(favicon) ? null : fetchImage(favicon);
  }

  async function resolveLogo(m: ConnectorManifest, source: string): Promise<string | null> {
    const prev = lookup(m);
    let uri: string | null = null;
    if (m.logoUrl) uri = await fetchImage(m.logoUrl);
    if (!uri && m.homepage && isHttps(m.homepage)) uri = await fromHomepage(m.homepage);
    if (!uri && prev?.dataUri) {
      // A failed refresh must not erase a good logo: keep it and retry in a day.
      store(m.id, { source, fetchedAt: now() - POSITIVE_TTL_MS + NEGATIVE_TTL_MS, dataUri: prev.dataUri });
      return prev.dataUri;
    }
    store(m.id, { source, fetchedAt: now(), dataUri: uri });
    return uri;
  }

  return {
    get(m) {
      // Served whatever its age; expiry only decides whether ensure() refetches.
      return lookup(m)?.dataUri ?? undefined;
    },
    remove(id) {
      memory.delete(id);
      for (const k of inflight.keys()) if (k.startsWith(`${id}\n`)) inflight.delete(k);
      const file = fileFor(id);
      if (file) { try { fs.rmSync(file, { force: true }); } catch { /* best effort */ } }
    },
    ensure(m) {
      const source = sourceOf(m);
      if (!source) return Promise.resolve(null);
      const hit = lookup(m);
      if (hit && valid(hit, source)) return Promise.resolve(hit.dataUri);
      const key = `${m.id}\n${source}`;
      const pending = inflight.get(key);
      if (pending) return pending;
      const p = resolveLogo(m, source).catch(() => null).finally(() => { inflight.delete(key); });
      inflight.set(key, p);
      return p;
    },
  };
}
