// apps/daemon/src/connectors/endpoint.ts
//
// Loopback Streamable-HTTP MCP server (JSON responses only) that exposes the connector
// hub to coding agents (opencode, Claude Code). Bound to 127.0.0.1 on a free
// port, guarded by random bearers. Yuri's own opencode server has its own bearer, which alone
// makes a caller `opencode` (and so able to carry a routine grant); the shared bearer's callers
// name themselves with X-Yuri-Consumer, but never as `opencode`. A CLI-brain run (Claude Code, agy)
// is `Yuri (<agent>)` by its own per-run bearer alone (brain/runs.ts): no header names one.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { CallOrigin, ConnectorHub, Consumer, HubTool, YoursConsumer } from './hub';
import { STRAY_GRANT_ARG, type RoutineGrants } from '../routines/grants';
import type { AgyApproveHandler } from '../agy/agy-approvals';
import { REACH_TOOLS, callReachTool, isReachTool, type ReachDeps } from './reach-tools';
import { brainConsumerFor, handlePluginCall, type PluginHandlers, type PluginRouteDeps } from './plugin-routes';
import { BRAIN_TOOLS, callBrainTool, isBrainTool } from './brain-tools';
import type { BrainRun } from '../brain/runs';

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

/** One permission prompt from a Claude Code job (`--permission-prompt-tool`), as the card needs it. */
export interface ClaudeApproveRequest {
  toolName: string;
  input: Record<string, unknown>;
  /** The job id from the X-Yuri-Job header: display only, never trusted for a decision. */
  jobHint?: string;
  /** Aborts when Claude Code hangs up (the job was killed): the card is withdrawn. */
  signal?: AbortSignal;
}
export interface ClaudeApproveResult { allow: boolean; message?: string }
export type ClaudeApproveFn = (r: ClaudeApproveRequest) => Promise<ClaudeApproveResult>;

/** A CLI-brain run's permission prompt (its `approval_prompt`), answered with a card (brain/run-approvals.ts). */
export interface ApprovalAnswer {
  allow: boolean;
  /** Not sent back: an allow returns the input exactly as the user saw it. */
  updatedInput?: unknown;
  message?: string;
}
export type ApproveBrainToolFn = (run: BrainRun, toolName: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<ApprovalAnswer>;

/** What handleRpc needs to serve one CLI-brain run (its bearer matched a live run). */
export interface BrainCallDeps {
  run: BrainRun;
  /** Yuri's own tools (`yuri_*`); absent → not listed. */
  tools?: PluginHandlers;
  /** Its `approval_prompt`; absent → not listed. */
  approve?: ApproveBrainToolFn;
  specialistConnectors?: (callerSession: string | undefined, run: BrainRun | undefined) => Promise<string[] | null>;
}

/** What handleRpc needs for `approval_prompt`; absent → the tool does not exist. */
export interface ClaudePromptDeps {
  claudeApprove?: ClaudeApproveFn;
  jobHint?: string;
}

export interface EndpointOptions {
  /** Port to bind; default 0 (any free port). Busy → falls back to 0 and sets `fallback`. */
  port?: number;
  /** Per-agent tokens: a match authenticates AND fixes the consumer to the agent's "(yours)" label. */
  agentTokens?: { agentForToken(token: string): 'claude' | 'opencode' | null };
  /** The notify / ask / remember tools; offered to "(yours)" consumers only. */
  reach?: ReachDeps;
  /** The `yuri` opencode plugin's bearer — distinct from the MCP one, and good for /plugin/* only. */
  pluginToken?: string;
  /** What /plugin/<method> dispatches to. Without it (or pluginToken) the route is not served. */
  plugin?: PluginRouteDeps;
  /** Called once per endpoint on the first /plugin call with a wrong or missing token, so a token
   *  mismatch between the daemon and the plugin's config is diagnosable without flooding the log. */
  onPluginUnauthorized?: () => void;
  /** Routine grants, resolved from the calling opencode session on connector tool calls. */
  grants?: Pick<RoutineGrants, 'forSession'>;
  /**
   * The bearer of Yuri's OWN opencode server's `yuri` MCP. It fixes the consumer to `opencode`,
   * the only consumer whose calling session is looked up for a routine grant. Without it no
   * HTTP caller is ever `opencode`: the shared bearer sits in Claude Code jobs' --mcp-config, so
   * a header claim must not be able to borrow a live routine's grant.
   */
  brainToken?: string;
  /** Her brain session's kind (`brain.sessionKind`, by the brain that owns it); a `summary` session's calls are refused. */
  sessionKind?: SessionKindFn;
  /**
   * Answers Yuri's own Claude Code jobs' permission prompts (`approval_prompt`, their
   * --permission-prompt-tool) with a card on screen. Offered to the shared-bearer `Claude Code`
   * consumer only: never `opencode`, `Yuri` or a "(yours)" agent.
   */
  claudeApprove?: ClaudeApproveFn;
  /** The live CLI-brain run behind a bearer (`BrainRuns.byToken`); a match fixes the consumer to `Yuri (<agent>)`. */
  brainRun?: (token: string) => BrainRun | undefined;
  /** Resolves the connector ids a specialist session may use; null means the caller is unrestricted. */
  specialistConnectors?: BrainCallDeps['specialistConnectors'];
  /** Serves a run's `yuri_*` tools: the same handlers as /plugin/*. */
  brainTools?: PluginHandlers;
  /** Answers a run's `approval_prompt` (Claude Code's --permission-prompt-tool) with a card. */
  approveBrainTool?: ApproveBrainToolFn;
}

const YOURS: Record<'claude' | 'opencode', YoursConsumer> = { claude: 'Claude Code (yours)', opencode: 'OpenCode (yours)' };

const SERVER_VERSION = '1.0.0';
const DEFAULT_PROTOCOL = '2025-03-26';
const MAX_BODY = 1024 * 1024;
/** What a shared-bearer caller may call itself. Never `opencode`: that takes the brain token. */
const SHARED_CONSUMERS: readonly Consumer[] = ['Yuri', 'Claude Code'];

const FIND_TOOL = 'find_connected_tools';
/** Claude Code's --permission-prompt-tool: `mcp__yuri__approval_prompt` (consumers.ts). */
export const APPROVAL_PROMPT_TOOL = 'approval_prompt';

/**
 * Claude Code calls it with `{tool_name, input, tool_use_id}` and reads the text block as JSON:
 * `{behavior:'allow', updatedInput}` or `{behavior:'deny', message}` (verified on 2.1.306).
 */
const APPROVAL_PROMPT = {
  name: APPROVAL_PROMPT_TOOL,
  description: "Claude Code's permission prompt: it asks the user on Yuri's screen. Claude Code calls this itself; never call it directly.",
  inputSchema: {
    type: 'object',
    properties: {
      tool_name: { type: 'string', description: 'The tool that needs permission' },
      input: { type: 'object', description: "That tool's input" },
      tool_use_id: { type: 'string' },
    },
    required: ['tool_name', 'input'],
  },
  annotations: { readOnlyHint: true },
};

/** Only Yuri's own Claude Code jobs (the shared bearer's default consumer) and her CLI-brain runs get the prompt tool. */
const promptsFor = (who: Consumer, deps?: ClaudePromptDeps, brain?: BrainCallDeps): ClaudeApproveFn | undefined => {
  if (brain) {
    const { run, approve } = brain;
    if (!approve) return undefined;
    // The same answer path as her Claude Code jobs; the run (from its bearer) is the only identity.
    return async (r) => {
      const a = await approve(run, r.toolName, r.input, r.signal ?? new AbortController().signal);
      return { allow: a.allow, ...(a.message ? { message: a.message } : {}) };
    };
  }
  return who === 'Claude Code' ? deps?.claudeApprove : undefined;
};

async function answerPrompt(args: Record<string, unknown>, approve: ClaudeApproveFn, jobHint?: string, signal?: AbortSignal): Promise<string> {
  const deny = (message: string) => JSON.stringify({ behavior: 'deny', message });
  const toolName = typeof args.tool_name === 'string' ? args.tool_name : '';
  // No input to show means nothing the user could approve: an allow would send back something unseen.
  if (!toolName || !isObject(args.input)) return deny('Yuri could not read that permission request.');
  const input = args.input;
  try {
    const r = await approve({ toolName, input, ...(jobHint ? { jobHint } : {}), ...(signal ? { signal } : {}) });
    // Allowed as asked: the input goes back unchanged.
    return r.allow ? JSON.stringify({ behavior: 'allow', updatedInput: input }) : deny(r.message || 'The user declined.');
  } catch {
    return deny('Yuri could not ask the user.');
  }
}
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

/** The calling session, stamped on `yuri_*` calls by Yuri's opencode plugin (the fallback for `_meta`). */
export const SESSION_ARG = 'yuri_session';
/** Where opencode puts the calling session in MCP `tools/call` params — set by opencode, not the model. */
const META_SESSION = 'ai.opencode/sessionID';

/**
 * Splits the calling session off a tool's arguments. The session comes from `_meta` first and
 * the plugin's `yuri_session` stamp second; both `yuri_session` and any `yuri_grant` are always
 * removed — they must never reach the platform server.
 */
export function takeSession(args: Record<string, unknown>, meta?: Record<string, unknown>): { args: Record<string, unknown>; sessionId?: string } {
  const { [SESSION_ARG]: stamped, [STRAY_GRANT_ARG]: _grant, ...rest } = args;
  const fromMeta = meta?.[META_SESSION];
  const sessionId = typeof fromMeta === 'string' && fromMeta ? fromMeta : typeof stamped === 'string' && stamped ? stamped : undefined;
  return sessionId ? { args: rest, sessionId } : { args: rest };
}

const isYours = (who: Consumer): boolean => who.endsWith(' (yours)');

export type SessionKindFn = (sessionId: string) => Promise<string | undefined>;
const SUMMARY_REFUSAL = 'This is a summary session: it only writes the summary of the text it was given, and has no tools.';

/**
 * `brain` is set only when the bearer was a live CLI-brain run's: then `who` must be that run's
 * `Yuri (<agent>)` consumer, and the run — never `_meta` or an argument — is the calling session.
 */
export async function handleRpc(
  msg: unknown, hub: HubLike, who: Consumer, reach?: ReachDeps, signal?: AbortSignal, grants?: Pick<RoutineGrants, 'forSession'>,
  prompts?: ClaudePromptDeps, sessionKind?: SessionKindFn, brain?: BrainCallDeps,
  specialistConnectors?: BrainCallDeps['specialistConnectors'],
): Promise<object | null> {
  if (!isObject(msg) || typeof msg.method !== 'string') return rpcError(isObject(msg) ? msg.id : null, -32600, 'Invalid request');
  const { method, id } = msg;
  const params = isObject(msg.params) ? msg.params : {};
  const meta = isObject(params._meta) ? params._meta : undefined;
  const lookupSpecialistConnectors = brain?.specialistConnectors ?? specialistConnectors;
  const callerSession = brain?.run.sessionId ?? (who === 'opencode' ? takeSession({}, meta).sessionId : undefined);
  const allowedConnectors = method === 'tools/list' && lookupSpecialistConnectors
    ? await lookupSpecialistConnectors(callerSession, brain?.run)
    : null;
  const connectorTools = (tools: HubTool[]): HubTool[] =>
    allowedConnectors === null ? tools : tools.filter((t) => allowedConnectors.includes(t.connectorId));
  // Her session behind a call: the opencode `_meta`/stamp for her own server; for a CLI-brain run,
  // the session its registry entry holds (a `_meta` or argument from it is ignored).
  const herSession = (sessionId?: string): string | undefined =>
    (brain ? brain.run.sessionId ?? undefined : who === 'opencode' ? sessionId : undefined);
  // Only her own runs can carry a routine run's grant: her opencode server's by session, and a
  // CLI-brain run only when it IS that routine run (kind and routine run id), not merely its session.
  const grantFor = (sessionId?: string): string | undefined => {
    const sid = herSession(sessionId);
    if (!sid) return undefined;
    const g = grants?.forSession(sid);
    if (!g) return undefined;
    if (brain && (brain.run.kind !== 'routine' || !brain.run.routineRunId || g.runId !== brain.run.routineRunId)) return undefined;
    return g.token;
  };
  // Where the call came from, for its approval card only: her session (other callers' sessions
  // are not hers, so their cards stay alone) and the Claude Code job hint.
  const originFor = (sessionId?: string): CallOrigin => {
    const sid = herSession(sessionId);
    return { ...(sid ? { sessionId: sid } : {}), ...(prompts?.jobHint && !brain ? { jobHint: prompts.jobHint } : {}) };
  };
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
          ...connectorTools(hub.tools()).map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: { readOnlyHint: t.mode === 'free' },
          })),
          ...META_TOOLS,
          ...(reach && isYours(who) ? REACH_TOOLS : []),
          ...(promptsFor(who, prompts, brain) ? [APPROVAL_PROMPT] : []),
          ...(brain?.tools ? BRAIN_TOOLS : []),
        ],
      });
    case 'tools/call': {
      const name = params.name;
      if (typeof name !== 'string') return rpcError(id, -32602, 'tools/call needs a tool name');
      const args = isObject(params.arguments) ? params.arguments : {};
      const callConnectors = lookupSpecialistConnectors
        ? await lookupSpecialistConnectors(takeSession(args, meta).sessionId ?? callerSession, brain?.run)
        : null;
      const callTools = (tools: HubTool[]): HubTool[] =>
        callConnectors === null ? tools : tools.filter((t) => callConnectors.includes(t.connectorId));
      const callRefusal = (toolName: string): string | undefined => {
        if (callConnectors === null) return undefined;
        const tool = hub.tools().find((t) => t.name === toolName);
        return tool && !callConnectors.includes(tool.connectorId)
          ? `This specialist isn't allowed to use ${tool.connectorId}`
          : undefined;
      };
      // A roll-up session must never reach a connector, even if v2's rule order let a call through
      // its deny-only permissions. Only her own server's sessions can be hers (brain token only).
      // A CLI-brain summary run is refused everything, by its registry kind.
      if (brain?.run.kind === 'summary') return rpcResult(id, textResult(SUMMARY_REFUSAL, true));
      const caller = takeSession(args, meta).sessionId;
      if (caller && who === 'opencode' && sessionKind && (await sessionKind(caller).catch(() => undefined)) === 'summary') {
        return rpcResult(id, textResult(SUMMARY_REFUSAL, true));
      }
      // Yuri's own tools, for her CLI-brain runs only (the reach tools share some names, so first).
      if (brain && isBrainTool(name)) {
        if (!brain.tools) return rpcResult(id, textResult(`Unknown tool "${name}".`, true));
        const r = await callBrainTool(name, args, brain.run, brain.tools, signal);
        return rpcResult(id, textResult(r.text, r.isError));
      }
      // Agent-only tools: for any other caller they simply do not exist (and never fall through to the hub).
      if (isReachTool(name)) {
        if (!reach || !isYours(who)) return rpcResult(id, textResult(`Unknown tool "${name}".`, true));
        const r = await callReachTool(name, args, who, reach, signal);
        return rpcResult(id, textResult(r.text, r.isError));
      }
      if (name === APPROVAL_PROMPT_TOOL) {
        const approve = promptsFor(who, prompts, brain);
        if (!approve) return rpcResult(id, textResult(`Unknown tool "${name}".`, true));
        return rpcResult(id, textResult(await answerPrompt(args, approve, brain ? undefined : prompts?.jobHint, signal), false));
      }
      if (name === FIND_TOOL) {
        const q = typeof args.query === 'string' ? args.query : '';
        const hits = callConnectors === null
          ? hub.searchTools(q)
          : callTools(hub.searchTools(q));
        return rpcResult(id, textResult(formatToolHits(hits), false));
      }
      if (name === USE_TOOL) {
        if (typeof args.tool !== 'string') return rpcResult(id, textResult('use_connected_tool needs a "tool" name.', true));
        const refusal = callRefusal(args.tool);
        if (refusal) return rpcResult(id, textResult(refusal, true));
        // The session is read from the outer call only: the plugin stamps that one, while the
        // inner arguments are the model's own and a session there is stripped, never trusted.
        const outer = takeSession(args, meta);
        const inner = takeSession(isObject(args.arguments) ? args.arguments : {});
        const r = await hub.callTool(args.tool, inner.args, who, grantFor(outer.sessionId), originFor(outer.sessionId));
        return rpcResult(id, textResult(r.text, !r.ok));
      }
      const refusal = callRefusal(name);
      if (refusal) return rpcResult(id, textResult(refusal, true));
      const direct = takeSession(args, meta);
      const r = await hub.callTool(name, direct.args, who, grantFor(direct.sessionId), originFor(direct.sessionId));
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

/** A shared-bearer caller's self-declared consumer; anything else (`opencode` too) is a background job. */
function consumerOf(req: IncomingMessage): Consumer {
  const h = req.headers['x-yuri-consumer'];
  const v = Array.isArray(h) ? h[0] : h;
  return SHARED_CONSUMERS.find((c) => c === v) ?? 'Claude Code';
}

/** The job a shared-bearer call says it comes from (`X-Yuri-Job`, expanded by Claude Code from
 *  the job's YURI_JOB_ID). A job-id shape only, so an odd value never reaches a card. */
function jobOf(req: IncomingMessage): string | undefined {
  const h = req.headers['x-yuri-job'];
  const v = Array.isArray(h) ? h[0] : h;
  return v && /^job_[A-Za-z0-9]{1,32}$/.test(v) ? v : undefined;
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
  let pluginAuthReported = false;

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
        // The bridge hanging up (agy's hook timed out, the run was killed) withdraws a pending card.
        const ac = new AbortController();
        res.on('close', () => { if (!res.writableFinished) ac.abort(); });
        return send(res, 200, await agyApprove(job, parsed, ac.signal));
      }
      if (pathname.startsWith('/plugin/') && opts.plugin && opts.pluginToken) {
        if (!bearerOk(req.headers.authorization, opts.pluginToken)) {
          if (!pluginAuthReported) { pluginAuthReported = true; opts.onPluginUnauthorized?.(); }
          return send(res, 401, { error: 'Unauthorized' });
        }
        if (req.method !== 'POST') return send(res, 405, undefined, { allow: 'POST' });
        const raw = await readBody(req, res);
        if (raw === null) return;
        let body: unknown;
        try { body = raw ? JSON.parse(raw) : {}; } catch { return send(res, 400, { error: 'The request body is not JSON.' }); }
        // A plugin that hangs up (turn cancelled, its own timeout) aborts a pending ask or delegation.
        const ac = new AbortController();
        res.on('close', () => { if (!res.writableFinished) ac.abort(); });
        let method: string;
        try { method = decodeURIComponent(pathname.slice('/plugin/'.length)); } catch { return send(res, 400, { error: 'Bad request.' }); }
        const out = await handlePluginCall(method, body, opts.plugin, ac.signal);
        return send(res, out.status, out.json);
      }
      if (pathname !== '/mcp') return send(res, 404);
      // The brain token is `opencode`; the shared bearer (Yuri's Claude Code jobs) keeps the
      // header-chosen consumer, never `opencode`; an agent token fixes its "(yours)" label.
      let who: Consumer | null = null;
      let jobHint: string | undefined;
      let brain: BrainCallDeps | undefined;
      if (opts.brainToken && bearerOk(req.headers.authorization, opts.brainToken)) who = 'opencode';
      else if (bearerOk(req.headers.authorization, token)) { who = consumerOf(req); jobHint = jobOf(req); }
      else {
        const t = bearerOf(req.headers.authorization);
        // A live run's bearer (compared in constant time by the registry); an ended run's is 401.
        const run = t && opts.brainRun ? opts.brainRun(t) : undefined;
        if (run && run.state === 'running' && (run.agent === 'claude' || run.agent === 'agy')) {
          who = brainConsumerFor(run);
          // Only Claude Code has a permission-prompt tool; agy's shell reaches cards through /agy/approve.
          const approve = run.agent === 'claude' ? opts.approveBrainTool : undefined;
          brain = {
            run,
            ...(opts.brainTools ? { tools: opts.brainTools } : {}),
            ...(approve ? { approve } : {}),
            ...(opts.specialistConnectors ? { specialistConnectors: opts.specialistConnectors } : {}),
          };
        } else {
          const agent = t && opts.agentTokens ? opts.agentTokens.agentForToken(t) : null;
          if (agent) who = YOURS[agent];
        }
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
      const out = await handleRpc(
        msg, hub, who, opts.reach, ac.signal, opts.grants,
        { claudeApprove: opts.claudeApprove, jobHint }, opts.sessionKind, brain, opts.specialistConnectors,
      );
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
