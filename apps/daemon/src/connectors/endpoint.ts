// apps/daemon/src/connectors/endpoint.ts
//
// Loopback Streamable-HTTP MCP server (JSON responses only) that exposes the connector
// hub to coding agents (opencode, Claude Code). Bound to 127.0.0.1 on a free
// port, guarded by a random bearer. The agent's identity comes from X-Yuri-Consumer.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { ConnectorHub, Consumer, HubTool, YoursConsumer } from './hub';
import { ROUTINE_GRANT_ARG } from '../routines/grants';
import type { AgyApproveHandler } from '../agy/agy-approvals';
import { REACH_TOOLS, callReachTool, isReachTool, type ReachDeps } from './reach-tools';

type HubLike = Pick<ConnectorHub, 'tools' | 'searchTools' | 'callTool'>;

export interface ConnectorEndpoint {
  url: string;
  /** `http://127.0.0.1:<port>` — what the agy approval bridge posts to (`/agy/approve`). */
  baseUrl: string;
  token: string;
  /** True when the requested port was busy and a free one was bound instead. */
  fallback?: boolean;
  close(): Promise<void>;
}

export interface EndpointOptions {
  /** Port to bind; default 0 (any free port). Busy → falls back to 0 and sets `fallback`. */
  port?: number;
  /** Per-agent tokens: a match authenticates AND fixes the consumer to the agent's "(yours)" label. */
  agentTokens?: { agentForToken(token: string): 'claude' | 'opencode' | null };
  /** The notify / ask / remember tools; offered to "(yours)" consumers only. */
  reach?: ReachDeps;
}

const YOURS: Record<'claude' | 'opencode', YoursConsumer> = { claude: 'Claude Code (yours)', opencode: 'OpenCode (yours)' };

const SERVER_VERSION = '1.0.0';
const DEFAULT_PROTOCOL = '2025-03-26';
const MAX_BODY = 1024 * 1024;
const CONSUMERS: readonly Consumer[] = ['Yuri', 'opencode', 'Claude Code'];

const FIND_TOOL = 'find_connected_tools';
const USE_TOOL = 'use_connected_tool';

const META_TOOLS = [
  {
    name: FIND_TOOL,
    description: 'Search the tools of the platforms the user has connected to Yuri (Gmail, Calendar, GitHub, …). Returns matching tool names, descriptions and input schemas. Use this for platforms connected after this session started.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'What you want to do, e.g. "send email"' } }, required: ['query'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: USE_TOOL,
    description: `Run a connected tool by its full name (as returned by ${FIND_TOOL}) with a JSON object of arguments.`,
    inputSchema: {
      type: 'object',
      properties: {
        tool: { type: 'string', description: 'Full tool name, e.g. github__list_issues' },
        arguments: { type: 'object', description: 'Arguments matching the tool input schema' },
      },
      required: ['tool', 'arguments'],
    },
    annotations: { readOnlyHint: false },
  },
];

/** Plain-text search results: one line per tool plus its input schema as compact JSON. */
export function formatToolHits(hits: HubTool[]): string {
  if (hits.length === 0) return 'No matching connected tools. Try a different search, or the platform may not be connected.';
  return hits
    .map((t) => `${t.name} — ${t.description} [${t.mode === 'free' ? 'free' : 'asks first'}]\n  input: ${JSON.stringify(t.inputSchema)}`)
    .join('\n');
}

const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });
const textResult = (text: string, isError: boolean) => ({ content: [{ type: 'text', text }], isError });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The argument a routine run's prompt tells the agent to pass its grant in (routines/grants.ts). */
const GRANT_ARG = ROUTINE_GRANT_ARG;

/**
 * Splits the run grant off a tool's arguments. It is always removed — it must never reach
 * the platform server — and only a string is kept as the grant.
 */
function takeGrant(args: Record<string, unknown>): { args: Record<string, unknown>; grant?: string } {
  if (!(GRANT_ARG in args)) return { args };
  const { [GRANT_ARG]: g, ...rest } = args;
  return typeof g === 'string' && g ? { args: rest, grant: g } : { args: rest };
}

const isYours = (who: Consumer): boolean => who.endsWith(' (yours)');

export async function handleRpc(msg: unknown, hub: HubLike, who: Consumer, reach?: ReachDeps, signal?: AbortSignal): Promise<object | null> {
  if (!isObject(msg) || typeof msg.method !== 'string') return rpcError(isObject(msg) ? msg.id : null, -32600, 'Invalid request');
  const { method, id } = msg;
  const params = isObject(msg.params) ? msg.params : {};
  // A message with no id is a notification: never answered.
  if (id === undefined || id === null) return null;

  switch (method) {
    case 'initialize':
      return rpcResult(id, {
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'yuri', version: SERVER_VERSION },
      });
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, {
        tools: [
          ...hub.tools().map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: { readOnlyHint: t.mode === 'free' },
          })),
          ...META_TOOLS,
          ...(reach && isYours(who) ? REACH_TOOLS : []),
        ],
      });
    case 'tools/call': {
      const name = params.name;
      if (typeof name !== 'string') return rpcError(id, -32602, 'tools/call needs a tool name');
      const args = isObject(params.arguments) ? params.arguments : {};
      // Agent-only tools: for any other caller they simply do not exist (and never fall through to the hub).
      if (isReachTool(name)) {
        if (!reach || !isYours(who)) return rpcResult(id, textResult(`Unknown tool "${name}".`, true));
        const r = await callReachTool(name, args, who, reach, signal);
        return rpcResult(id, textResult(r.text, r.isError));
      }
      if (name === FIND_TOOL) {
        const q = typeof args.query === 'string' ? args.query : '';
        return rpcResult(id, textResult(formatToolHits(hub.searchTools(q)), false));
      }
      if (name === USE_TOOL) {
        if (typeof args.tool !== 'string') return rpcResult(id, textResult('use_connected_tool needs a "tool" name.', true));
        const outer = takeGrant(args);
        const inner = takeGrant(isObject(args.arguments) ? args.arguments : {});
        const r = await hub.callTool(args.tool, inner.args, who, inner.grant ?? outer.grant);
        return rpcResult(id, textResult(r.text, !r.ok));
      }
      const direct = takeGrant(args);
      const r = await hub.callTool(name, direct.args, who, direct.grant);
      return rpcResult(id, textResult(r.text, !r.ok));
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

function bearerOf(header: string | undefined): string | null {
  return /^Bearer (.+)$/.exec(header ?? '')?.[1] ?? null;
}

function bearerOk(header: string | undefined, token: string): boolean {
  const presented = bearerOf(header);
  if (presented === null) return false;
  const got = Buffer.from(presented);
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

function consumerOf(req: IncomingMessage): Consumer {
  const h = req.headers['x-yuri-consumer'];
  const v = Array.isArray(h) ? h[0] : h;
  return CONSUMERS.find((c) => c === v) ?? 'opencode';
}

function send(res: ServerResponse, status: number, body?: unknown, extra: Record<string, string> = {}): void {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { ...(payload ? { 'content-type': 'application/json' } : {}), ...extra });
  res.end(payload);
}

/** Reads the body; resolves null (and has already answered 413) when it exceeds the cap. */
function readBody(req: IncomingMessage, res: ServerResponse): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > MAX_BODY) {
        over = true;
        send(res, 413, rpcError(null, -32600, 'Request body too large'), { connection: 'close' });
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!over) resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', () => { if (!over) resolve(null); });
  });
}

/**
 * `agyApprove` (optional) serves POST /agy/approve?job=<id> for Antigravity's PreToolUse hook. The decision
 * logic is injected so this file stays free of approval state; the same bearer guards it.
 */
export function startConnectorEndpoint(hub: HubLike, agyApprove?: AgyApproveHandler, opts: EndpointOptions = {}): Promise<ConnectorEndpoint> {
  const token = randomBytes(32).toString('hex');
  const sockets = new Set<Socket>();

  const server: Server = createServer((req, res) => {
    void (async () => {
      const [pathname = '', query = ''] = (req.url ?? '').split('?');
      if (pathname === '/agy/approve' && agyApprove) {
        if (!bearerOk(req.headers.authorization, token)) return send(res, 401, rpcError(null, -32001, 'Unauthorized'));
        if (req.method !== 'POST') return send(res, 405, undefined, { allow: 'POST' });
        const raw = await readBody(req, res);
        if (raw === null) return;
        let parsed: unknown = null;
        try { parsed = JSON.parse(raw); } catch { /* not JSON: no decision */ }
        const job = new URLSearchParams(query).get('job') ?? '';
        return send(res, 200, await agyApprove(job, parsed));
      }
      if (pathname !== '/mcp') return send(res, 404);
      // The shared bearer (Yuri's own jobs) keeps the header-chosen consumer; an agent token fixes it.
      let who: Consumer | null = null;
      if (bearerOk(req.headers.authorization, token)) who = consumerOf(req);
      else {
        const t = bearerOf(req.headers.authorization);
        const agent = t && opts.agentTokens ? opts.agentTokens.agentForToken(t) : null;
        if (agent) who = YOURS[agent];
      }
      if (!who) return send(res, 401, rpcError(null, -32001, 'Unauthorized'));
      if (req.method !== 'POST') return send(res, 405, undefined, { allow: 'POST' });
      const raw = await readBody(req, res);
      if (raw === null) return;
      let msg: unknown;
      try { msg = JSON.parse(raw); } catch { return send(res, 200, rpcError(null, -32700, 'Parse error')); }
      // A client that hangs up (agent cancelled) aborts its pending ask.
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableFinished) ac.abort(); });
      const out = await handleRpc(msg, hub, who, opts.reach, ac.signal);
      if (out === null) return send(res, 202);
      send(res, 200, out);
    })().catch(() => {
      if (!res.headersSent) send(res, 500, rpcError(null, -32603, 'Internal error'));
      else res.end();
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

  const listen = (port: number) => new Promise<void>((ok, fail) => {
    const onError = (e: Error) => { server.off('listening', onListening); fail(e); };
    const onListening = () => { server.off('error', onError); ok(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });

  return (async () => {
    let fallback = false;
    try {
      await listen(opts.port ?? 0);
    } catch (e) {
      if (!opts.port || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
      fallback = true;
      await listen(0);
    }
    const port = (server.address() as { port: number }).port;
    return {
      url: `http://127.0.0.1:${port}/mcp`,
      baseUrl: `http://127.0.0.1:${port}`,
      token,
      ...(fallback ? { fallback: true } : {}),
      close: () => new Promise<void>((done) => {
        server.close(() => done());
        for (const s of sockets) s.destroy();
      }),
    };
  })();
}
