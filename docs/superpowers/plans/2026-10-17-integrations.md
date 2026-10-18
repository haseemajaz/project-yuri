# Integrations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local connector hub in the daemon plus a Zoey-style Integrations view, so Yuri's voice, the opencode thinker and every background agent can read from and (with on-screen approval) act in GitHub, Slack, Gmail and Google Calendar — with new platforms added as data.

**Architecture:** A new pure package `@yuri/connectors` holds the manifest types, the built-in catalogue, tool-policy classification, approval summaries and OAuth helpers. A daemon module `apps/daemon/src/connectors/` owns secrets (macOS Keychain via `security`), OAuth flows, one MCP client per connected account, and exposes the merged tools through three doors: two voice meta-tools, one loopback MCP endpoint for opencode / Claude Code / Gemini CLI, and WebSocket messages for the new Integrations view.

**Tech Stack:** TypeScript, Node 22 (daemon, esbuild CJS bundle), vitest, existing custom `@yuri/mcp-client`, React + zustand renderer, macOS `security` CLI, `uvx workspace-mcp==2.1.0` for Google.

**Spec:** `docs/superpowers/specs/2026-10-17-integrations-design.md`

## Global Constraints

- Do NOT `git commit` or push — the maintainer commits manually (CLAUDE.md §1.2). Each task ends with verification, not a commit.
- Verify every affected package in order `typecheck` → `test` → `build` and show the output (CLAUDE.md §1.1). For `desktop-ui` use its `typecheck` script, never bare `tsc --noEmit`.
- Rebuild `@yuri/connectors`, `@yuri/mcp-client` and `@yuri/shared-types` after editing them; the daemon imports their `dist`.
- No new native dependencies. No new npm dependencies at all unless a task names one; pin exact versions (no `^`/`~`) for anything new.
- A platform token never appears in: a model-visible tool result, a log line, the activity log, an agent's argv/env/config file, or a WebSocket message.
- Writes need a click on screen. A spoken "yes" is never accepted (spec §4).
- Unknown tools default to `ask`. An unknown tool never runs silently.
- No new `generateContent` calls anywhere in this feature (CLAUDE.md §6).
- Connecting/disconnecting a platform must not reconnect the Gemini Live session.
- Operational failures go to `activityLog.record({kind:'error', status:'failed', …})`, de-duped once per connector per hour (CLAUDE.md §7).
- Approval timeout is `APPROVAL_TIMEOUT_MS` (2 minutes) from `apps/daemon/src/approvals.ts`.
- OAuth redirect: `http://127.0.0.1:<port>/oauth/callback`, `port` = `config.connectorRedirectPort ?? 47823`.
- Keychain service name: `yuri.connector.<account>`; Keychain account name: `yuri`.
- Google server command is pinned: `uvx workspace-mcp==2.1.0`.

## Review Focus

1. **A token expiring mid-session** (Slack/Google access tokens) — the next tool call must refresh transparently and succeed, not fail with 401. Pinned in Task 8 (`refreshes an expired token before calling`).
2. **Two consumers calling a write tool at once** (voice + a background job) — two separate toasts, each resolving only its own call. Pinned in Task 8 (`concurrent writes get independent approvals`).
3. **No Yuri window open when an agent hits a write** — the call must be refused at once with a clear message, not hang 2 minutes. Pinned in Task 11 (`connectorApprove refuses with no window`).
4. **The Google server (`uvx`) not installed** — card shows `not_installed` with an install hint; nothing else breaks. Pinned in Task 8 (`missing command → not_installed`).
5. **A malformed custom connector** (bad URL, unknown auth kind, id clashing with a built-in) — rejected with readable errors, never saved, never crashes the hub at startup. Pinned in Task 1 (`rejects …` cases) and Task 8 (`skips an invalid custom manifest on load`).

---

## File Structure

```
packages/connectors/                      NEW pure package (no I/O)
  package.json, tsconfig.json             copy of packages/mcp-client's, + vitest
  src/types.ts                            manifest, transport, auth, tool-mode types; CATEGORIES
  src/manifest.ts (+ .test.ts)            validateManifest()
  src/catalog.ts (+ .test.ts)             BUILTIN_CONNECTORS (data)
  src/policy.ts (+ .test.ts)              classifyTool(), globMatch()
  src/summary.ts (+ .test.ts)             describeAction()
  src/oauth.ts (+ .test.ts)               PKCE, authorize URL, token parsing, refresh timing, scope union, templates
  src/index.ts

packages/mcp-client/src/types.ts          + MCPTool.annotations
packages/mcp-client/src/client.ts         + setHeaders()
packages/shared-types/src/config.ts       + connections, connectorRedirectPort

apps/daemon/src/connectors/               NEW
  secret-store.ts (+ .test.ts)            SecretStore, KeychainSecretStore, MemorySecretStore
  oauth-flow.ts (+ .test.ts)              loopback code capture, code exchange, refresh, MCP auth discovery + DCR
  hub.ts (+ .test.ts)                     ConnectorHub
  endpoint.ts (+ .test.ts)                loopback MCP server for agents
  consumers.ts (+ .test.ts)               opencode / claude / gemini wiring builders
apps/daemon/src/approvals.ts              ApprovalBroker prefix + who
apps/daemon/src/agents/tool-agent.ts      find_connected_tools / use_connected_tool
apps/daemon/src/system-instruction.ts     one CONNECTED PLATFORMS prompt block
apps/daemon/src/brain/opencode-brain.ts   pass endpoint as opencode MCP config
apps/daemon/src/job-manager.ts            claude / gemini MCP wiring
apps/daemon/src/server.ts                 hub construction, WS messages, approval routing

apps/desktop-ui/src/renderer/
  stores/integrations.ts (+ .test.ts)     catalogue/connection state, filtering
  hooks/useDaemonSocket.ts                handle connectors_* messages
  components/views/IntegrationsView.tsx   grid, search, chips, tabs
  components/views/ConnectorPanel.tsx     setup steps, fields, connect, tool modes
  components/views/AddConnectorForm.tsx   custom connector
  components/views/index.ts, shell/Rail.tsx, shell/Stage.tsx, stores/ui.ts   route
  styles/integrations.css + index.css import
  assets/connectors/*.svg                 logos
```

---

### Task 1: `@yuri/connectors` package — types and manifest validation

**Files:**
- Create: `packages/connectors/package.json`, `packages/connectors/tsconfig.json` (mirror `packages/mcp-client`, name `@yuri/connectors`, add `"test": "vitest run"` and devDependency `vitest` at the exact version `packages/memory-engine` resolves)
- Create: `packages/connectors/src/types.ts`, `src/manifest.ts`, `src/index.ts`
- Test: `packages/connectors/src/manifest.test.ts`
- Modify: `apps/daemon/package.json` (add `"@yuri/connectors": "workspace:*"`)

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export const CATEGORIES = ['communication','dev-tools','docs-data','project-mgmt','calendar','crm-sales','finance','marketing-support','analytics','other'] as const;
  export type Category = (typeof CATEGORIES)[number];
  export type Transport =
    | { type: 'remote-mcp'; url: string }
    | { type: 'local-mcp'; command: string; args: string[]; env?: Record<string, string> }
    | { type: 'local-http'; command: string; args: string[]; env?: Record<string, string>; port: number; path: string };
  export type AuthSpec =
    | { kind: 'none' }
    | { kind: 'token'; header: string; prefix?: string }                // e.g. Authorization / "Bearer "
    | { kind: 'oauth-client'; authorizeUrl: string; tokenUrl: string; scopes: string[];
        scopeParam?: 'scope' | 'user_scope'; extraAuthParams?: Record<string, string> }
    | { kind: 'mcp-oauth' };
  export interface SetupField { key: string; label: string; secret?: boolean }
  export type ToolMode = 'free' | 'ask';
  export interface ConnectorManifest {
    id: string; name: string; description: string; category: Category; logo?: string;
    account: string; transport: Transport; auth: AuthSpec;
    setup?: { steps: string[]; fields: SetupField[]; installHint?: string };
    toolPolicy?: { free?: string[]; ask?: string[] };
    custom?: boolean;
  }
  ```
- Produces (`manifest.ts`): `validateManifest(raw: unknown, opts?: { reservedIds?: string[] }): { ok: true; manifest: ConnectorManifest } | { ok: false; errors: string[] }`

- [ ] **Step 1: Write failing tests** in `manifest.test.ts`:
  - `accepts a minimal remote-mcp manifest` → `ok: true`, `manifest.account` defaults to `id` when omitted.
  - `rejects a non-https remote url` → `{ url: 'http://x.com/mcp' }` gives an error containing `"https"`; `http://127.0.0.1:…` and `http://localhost:…` are accepted.
  - `rejects an unknown auth kind` → `errors` contains `"auth.kind"`.
  - `rejects an id clashing with a reserved id` → `validateManifest(m, { reservedIds: ['slack'] })` with `id: 'slack'` fails with `"already exists"`.
  - `rejects ids that are not lowercase slugs` → `'My Thing'` fails; `'my-thing'` passes.
  - `rejects an unknown category` → fails with `"category"`.
- [ ] **Step 2: Run** `pnpm install && pnpm --filter @yuri/connectors test` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `types.ts`, `validateManifest` (hand-written checks, no schema library), `index.ts` re-exports.
- [ ] **Step 4: Run** `pnpm --filter @yuri/connectors typecheck && pnpm --filter @yuri/connectors test && pnpm --filter @yuri/connectors build` — Expected: all PASS.

---

### Task 2: Built-in catalogue

**Files:**
- Create: `packages/connectors/src/catalog.ts`
- Test: `packages/connectors/src/catalog.test.ts`

**Interfaces:**
- Consumes: `ConnectorManifest`, `validateManifest` (Task 1)
- Produces: `export const BUILTIN_CONNECTORS: readonly ConnectorManifest[]`

Entries (exact values):

| id | account | transport | auth |
|---|---|---|---|
| `github` | `github` | remote-mcp `https://api.githubcopilot.com/mcp/` | `token`, header `Authorization`, prefix `Bearer ` |
| `slack` | `slack` | remote-mcp `https://mcp.slack.com/mcp` | `oauth-client`, authorize `https://slack.com/oauth/v2/authorize`, token `https://slack.com/api/oauth.v2.access`, `scopeParam: 'user_scope'`, scopes `channels:history groups:history im:history mpim:history channels:read users:read search:read chat:write` |
| `gmail` | `google` | local-http `uvx` args `['workspace-mcp==2.1.0','--transport','streamable-http','--tools','gmail','calendar']`, port `47824`, path `/mcp` | `oauth-client`, authorize `https://accounts.google.com/o/oauth2/v2/auth`, token `https://oauth2.googleapis.com/token`, extraAuthParams `{access_type:'offline', prompt:'consent'}`, scopes `https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/gmail.send` |
| `google-calendar` | `google` | identical transport to `gmail` | same URLs/params, scopes `https://www.googleapis.com/auth/calendar` |
| `notion` | `notion` | remote-mcp `https://mcp.notion.com/mcp` | `mcp-oauth` |
| `linear` | `linear` | remote-mcp `https://mcp.linear.app/mcp` | `mcp-oauth` |

The `gmail`/`google-calendar` transport `env` sets the server's external-bearer, stateless mode (exact variable names: take them from the workspace-mcp 2.1.0 environment-variable reference — "External OAuth provider mode" + "Stateless mode" — and record them in a code comment). `setup.steps` carries the one-time instructions from the spec §5 table, using `{{redirectUri}}` where the user must paste it; `setup.fields` are `clientId` / `clientSecret` (secret) for oauth-client and `token` (secret) for GitHub. Google entries set `setup.installHint: 'Install uv: brew install uv'`. `toolPolicy` is left empty for all — annotations decide.

- [ ] **Step 1: Write failing tests**: `every built-in passes validateManifest`; `ids are unique`; `gmail and google-calendar share account "google" and an identical transport` (deep-equal); `the google command pins workspace-mcp==2.1.0`.
- [ ] **Step 2: Run** `pnpm --filter @yuri/connectors test` — Expected: FAIL.
- [ ] **Step 3: Implement** `catalog.ts`; export from `index.ts`.
- [ ] **Step 4: Run** typecheck → test → build for `@yuri/connectors` — Expected: PASS.

---

### Task 3: Tool policy and action summaries

**Files:**
- Create: `packages/connectors/src/policy.ts`, `packages/connectors/src/summary.ts`
- Test: `policy.test.ts`, `summary.test.ts`

**Interfaces:**
- Produces:
  - `globMatch(pattern: string, name: string): boolean` — `*` only.
  - `classifyTool(i: { tool: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }; manifestPolicy?: ConnectorManifest['toolPolicy']; override?: ToolMode }): ToolMode` — order: `override` → manifest `ask` globs → manifest `free` globs → `readOnlyHint === true` → `'free'`; everything else `'ask'`.
  - `describeAction(connectorName: string, tool: string, args: Record<string, unknown>): string`

- [ ] **Step 1: Write failing tests**:
  - `override wins over everything` (override `free` beats manifest `ask`).
  - `manifest ask beats readOnlyHint`.
  - `readOnlyHint true → free`; `destructiveHint true → ask`; `no annotations → ask`.
  - `describeAction('Slack','post_message',{channel:'#eng', text:'hi'})` → `'Slack: post_message — channel #eng, text "hi"'`.
  - `describeAction` picks only keys among `to, cc, channel, recipient, subject, title, repo, owner, calendar, summary, start, text, body` in that order, max 3, values truncated to 60 chars with `…`, total ≤ 160 chars.
  - `describeAction never includes keys matching /token|secret|password|auth/i` even if listed.
- [ ] **Step 2: Run** `pnpm --filter @yuri/connectors test` — Expected: FAIL.
- [ ] **Step 3: Implement** both modules; export from `index.ts`.
- [ ] **Step 4: Run** typecheck → test → build — Expected: PASS.

---

### Task 4: OAuth helpers (pure)

**Files:**
- Create: `packages/connectors/src/oauth.ts`
- Test: `packages/connectors/src/oauth.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface TokenSet { accessToken: string; refreshToken?: string; expiresAt?: number; scope?: string }
  export function createPkce(): { verifier: string; challenge: string }          // S256, base64url, verifier 64 chars
  export function buildAuthorizeUrl(a: { authorizeUrl: string; clientId: string; redirectUri: string; scopes: string[];
    state: string; challenge: string; scopeParam?: 'scope'|'user_scope'; extra?: Record<string,string> }): string
  export function parseTokenResponse(json: unknown, now: number): TokenSet        // throws Error(message) on error/missing token
  export function needsRefresh(t: TokenSet, now: number, skewMs?: number): boolean // default skew 120_000
  export function accountScopes(manifests: readonly ConnectorManifest[], account: string): string[] // union, sorted, deduped
  export function renderTemplate(s: string, vars: Record<string, string>): string  // {{name}}; unknown → left as is
  ```

- [ ] **Step 1: Write failing tests**:
  - `pkce challenge is base64url sha256 of verifier` (recompute with `node:crypto`).
  - `buildAuthorizeUrl uses user_scope when asked` and joins scopes with a space; includes `code_challenge_method=S256`, `response_type=code`, `state`.
  - `parseTokenResponse` reads `access_token`, `refresh_token`, `expires_in` → `expiresAt = now + expires_in*1000`; Slack's nested `{ ok:true, authed_user:{ access_token, refresh_token, expires_in } }` is also read; `{ ok:false, error:'invalid_code' }` and `{ error:'invalid_grant' }` throw with that code in the message.
  - `needsRefresh` true within 2 minutes of expiry, false without `expiresAt`.
  - `accountScopes(BUILTIN_CONNECTORS, 'google')` equals the sorted union of the gmail + calendar scopes.
  - `renderTemplate('{{redirectUri}}', {redirectUri:'http://127.0.0.1:47823/oauth/callback'})`.
- [ ] **Step 2: Run** tests — Expected: FAIL.
- [ ] **Step 3: Implement** with `node:crypto` only.
- [ ] **Step 4: Run** typecheck → test → build — Expected: PASS.

---

### Task 5: MCP client — tool annotations and header updates

**Files:**
- Modify: `packages/mcp-client/src/types.ts` (`MCPTool`), `packages/mcp-client/src/client.ts`
- Test: `packages/mcp-client/src/client.test.ts` (new; add `"test": "vitest run"` + exact-pinned `vitest` devDependency to the package)

**Interfaces:**
- Produces: `MCPTool.annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string }`; `MCPClient.setHeaders(headers: Record<string, string>): void` — replaces `config.headers`; subsequent HTTP/SSE requests use them.

- [ ] **Step 1: Write failing test** `setHeaders changes the Authorization sent on the next request` — stub `globalThis.fetch`, construct an `http` client, `setHeaders({Authorization:'Bearer b'})`, trigger a request, assert the captured header is `Bearer b`.
- [ ] **Step 2: Run** `pnpm --filter @yuri/mcp-client test` — Expected: FAIL.
- [ ] **Step 3: Implement**: add the type field (tools/list already passes it through as JSON); add `setHeaders`. Confirm `transport.ts` reads `this.config.headers` per request for both `sse` and `http` (line ~296 `buildHeaders`); if the SSE path captured headers at construction, make it read them per request.
- [ ] **Step 4: Run** typecheck → test → build for `@yuri/mcp-client`, then `pnpm --filter @yuri/daemon typecheck` — Expected: PASS.

---

### Task 6: Config fields and Keychain secret store

**Files:**
- Modify: `packages/shared-types/src/config.ts` (`YuriConfig`)
- Create: `apps/daemon/src/connectors/secret-store.ts`
- Test: `apps/daemon/src/connectors/secret-store.test.ts`

**Interfaces:**
- Produces (shared-types):
  ```ts
  export interface ConnectionRecord {
    connectorId: string; account: string; connectedAt: number;
    label?: string;                                   // e.g. the Slack team or Google email, if known
    toolModes?: Record<string, 'free' | 'ask'>;       // user overrides, keyed by raw tool name
  }
  // on YuriConfig:
  connections?: Record<string, ConnectionRecord>;     // keyed by connectorId
  connectorRedirectPort?: number;                     // default 47823
  ```
- Produces (daemon):
  ```ts
  export interface AccountSecrets { clientId?: string; clientSecret?: string; token?: TokenSet; staticToken?: string;
    registeredClient?: { clientId: string; clientSecret?: string } }   // DCR result for mcp-oauth
  export interface SecretStore { get(account: string): Promise<AccountSecrets | null>;
    set(account: string, s: AccountSecrets): Promise<void>; delete(account: string): Promise<void> }
  export class KeychainSecretStore implements SecretStore { constructor(run?: (stdin: string, args: string[]) => Promise<{ code: number; stdout: string }>) }
  export class MemorySecretStore implements SecretStore {}
  export function keychainCommands(op: 'set'|'get'|'delete', account: string, value?: string): { args: string[]; stdin: string }
  ```
  `KeychainSecretStore` stores `JSON.stringify(secrets)` base64-encoded as the password of service `yuri.connector.<account>`, account `yuri`. `set` writes via `security -i` with the command on **stdin** (`add-generic-password -U -s <svc> -a yuri -w <base64>`), so the secret is never in argv. `get` uses `security find-generic-password -s <svc> -a yuri -w` (no secret in argv); exit code 44 → `null`. `delete` ignores 44.

- [ ] **Step 1: Write failing tests**:
  - `keychainCommands('set', …)` puts the secret only in `stdin`, never in `args`; `args` is `['-i']`.
  - `get` returns `null` when the runner reports exit 44.
  - `round-trips through a fake runner` (fake keeps a map keyed by service).
  - `MemorySecretStore` round-trip.
- [ ] **Step 2: Run** `pnpm --filter @yuri/daemon test -- secret-store` — Expected: FAIL.
- [ ] **Step 3: Implement**; the default runner uses `child_process.spawn('/usr/bin/security', args)` writing `stdin` then `quit\n`.
- [ ] **Step 4: Rebuild** `@yuri/shared-types`; run daemon typecheck → test — Expected: PASS.
- [ ] **Step 5: Manual check** (macOS): a 5-line script under the scratchpad calls `set`/`get`/`delete` for account `yuri-selftest` — Expected: value round-trips; `security find-generic-password -s yuri.connector.yuri-selftest` fails after delete.

---

### Task 7: OAuth flows (loopback capture, exchange, refresh, MCP discovery + DCR)

**Files:**
- Create: `apps/daemon/src/connectors/oauth-flow.ts`
- Test: `apps/daemon/src/connectors/oauth-flow.test.ts`

**Interfaces:**
- Consumes: Task 4 helpers.
- Produces:
  ```ts
  export function captureAuthCode(o: { port: number; state: string; timeoutMs?: number /*300_000*/ }):
    { ready: Promise<void>; result: Promise<{ code: string }>; cancel(): void }
  export function exchangeCode(o: { tokenUrl: string; clientId: string; clientSecret?: string; code: string;
    redirectUri: string; verifier: string; fetchImpl?: typeof fetch }): Promise<TokenSet>
  export function refreshToken(o: { tokenUrl: string; clientId: string; clientSecret?: string; refreshToken: string;
    fetchImpl?: typeof fetch }): Promise<TokenSet>          // keeps the old refreshToken if none returned
  export function discoverMcpAuth(serverUrl: string, fetchImpl?: typeof fetch):
    Promise<{ authorizeUrl: string; tokenUrl: string; registrationUrl?: string; scopes?: string[] }>
  export function registerClient(registrationUrl: string, redirectUri: string, fetchImpl?: typeof fetch):
    Promise<{ clientId: string; clientSecret?: string }>
  export class OAuthError extends Error { constructor(message: string, readonly code: 'invalid_grant'|'denied'|'timeout'|'state_mismatch'|'http') }
  ```
  `captureAuthCode` serves only `GET /oauth/callback` on `127.0.0.1:<port>`, answers a small "You can close this tab" HTML page, rejects with `state_mismatch` / `denied` (`?error=access_denied`) / `timeout`, and closes the listener in every outcome. Token POSTs are `application/x-www-form-urlencoded`; client secret sent in the body. `discoverMcpAuth` follows the MCP authorization spec: `GET <server>/.well-known/oauth-protected-resource` (or the `WWW-Authenticate` `resource_metadata` of an unauthenticated 401) → authorization server → `/.well-known/oauth-authorization-server`. `registerClient` posts RFC 7591 `{client_name:'Yuri', redirect_uris:[redirectUri], grant_types:['authorization_code','refresh_token'], response_types:['code'], token_endpoint_auth_method:'none'}`.

- [ ] **Step 1: Write failing tests** (real loopback on a random free port; fake `fetch` for HTTP):
  - `captureAuthCode resolves with the code for the right state`.
  - `rejects state_mismatch and still closes the port` (a second `captureAuthCode` on the same port then succeeds).
  - `rejects denied on ?error=access_denied`.
  - `rejects timeout` (timeoutMs 50).
  - `exchangeCode sends code_verifier and redirect_uri form-encoded`.
  - `refreshToken keeps the old refresh token when none is returned`; `maps invalid_grant to OAuthError code invalid_grant`.
  - `discoverMcpAuth reads protected-resource then authorization-server metadata`.
- [ ] **Step 2: Run** `pnpm --filter @yuri/daemon test -- oauth-flow` — Expected: FAIL.
- [ ] **Step 3: Implement** with `node:http` and global `fetch`.
- [ ] **Step 4: Run** daemon typecheck → test — Expected: PASS.

---

### Task 8: ConnectorHub

**Files:**
- Create: `apps/daemon/src/connectors/hub.ts`
- Test: `apps/daemon/src/connectors/hub.test.ts`

**Interfaces:**
- Consumes: Tasks 1–7.
- Produces:
  ```ts
  export type ConnectionStatus = 'disconnected'|'connecting'|'connected'|'needs_auth'|'error'|'not_installed';
  export type Consumer = 'Yuri' | 'opencode' | 'Claude Code' | 'Gemini CLI';
  export interface HubTool { name: string /* `${connectorId}__${tool}` */; connectorId: string; tool: string;
    description: string; inputSchema: MCPTool['inputSchema']; mode: ToolMode }
  export interface ConnectorView { manifest: ConnectorManifest; status: ConnectionStatus; error?: string;
    label?: string; redirectUri: string; tools: Array<{ tool: string; description: string; mode: ToolMode }> }
  export interface ConnectorApproval { connectorId: string; tool: string; who: Consumer; summary: string }
  export interface HubDeps {
    secrets: SecretStore;
    getConnections(): Record<string, ConnectionRecord>;
    saveConnections(c: Record<string, ConnectionRecord>): void;
    loadCustom(): unknown[];                       // raw JSON from ~/.yuri/connectors/custom/*.json
    saveCustom(m: ConnectorManifest): void; deleteCustom(id: string): void;
    approve(a: ConnectorApproval): Promise<'once'|'always'|'reject'>;
    reportError(connectorId: string, title: string, detail: string): void;   // server de-dupes + logs
    openUrl(url: string): void;
    redirectPort: number;
    findExecutable(cmd: string): string | null;    // existing helper used for opencode/gemini
    createClient?(cfg: MCPServerConfig): MCPClient; // test seam
    now?(): number;
  }
  export class ConnectorHub {
    constructor(deps: HubDeps);
    start(): Promise<void>;            // load catalogue + custom, connect every recorded connection
    stop(): Promise<void>;
    views(): ConnectorView[];
    connect(connectorId: string, fields: Record<string, string>): Promise<void>;
    disconnect(connectorId: string): Promise<void>;
    addCustom(raw: unknown): { ok: true } | { ok: false; errors: string[] };
    removeCustom(connectorId: string): Promise<void>;
    setToolMode(connectorId: string, tool: string, mode: ToolMode): void;
    tools(): HubTool[];
    searchTools(query: string, limit?: number /*8*/): HubTool[];
    callTool(name: string, args: Record<string, unknown>, who: Consumer): Promise<{ ok: boolean; text: string }>;
    onChange(cb: () => void): () => void;
  }
  ```
Behaviour the tests pin:
  - One MCP client **per account**, shared by connectors with the same `account`; its tools are attributed to each connector of that account (Gmail tools to `gmail`, calendar tools to `google-calendar`: route by tool-name prefix `gmail`/`calendar`, falling back to the first connector of the account — note this rule in a comment).
  - `connect` with `oauth-client`: store `clientId/clientSecret`, run PKCE + `captureAuthCode` + `openUrl(authorizeUrl)` with `accountScopes(...)`, exchange, save `token`, write `ConnectionRecord`, start client with `Authorization: Bearer <access>`. `token`: save `staticToken`, header per `auth.header`/`prefix`. `mcp-oauth`: `discoverMcpAuth` + `registerClient` (once, saved as `registeredClient`) then the same flow. `local-http`: spawn the command with the manifest `env` (the token is sent as a request header, never via env), wait for the port (poll ≤ 20 s), then connect over `http://127.0.0.1:<port><path>`.
  - Before each `callTool`, `needsRefresh` → `refreshToken` → save → `client.setHeaders`. `invalid_grant` → status `needs_auth` + `reportError`.
  - `callTool`: unknown name → `{ok:false, text:'Unknown tool …'}`; mode `ask` → `approve(...)`; `reject` → `{ok:false, text:'The user did not approve this on screen …'}`; `always` → `setToolMode(..., 'free')` and proceed. Result text = concatenated `text` contents, truncated to 8000 chars with a trailing `…[truncated]`.
  - Missing executable for `local-*` → `not_installed`, no throw.
  - Every state change fires `onChange`.

- [ ] **Step 1: Write failing tests** with `MemorySecretStore`, a fake `createClient` and fake `approve`:
  - `connects a token connector and lists its tools with modes from annotations`.
  - `gmail and calendar share one client and one sign-in`.
  - `ask tool waits for approval and runs on once`; `reject returns a not-approved message`; `always flips the tool to free and persists it`.
  - `concurrent writes get independent approvals` (two calls, approve second, reject first → results match).
  - `refreshes an expired token before calling` (fake clock; asserts `setHeaders` got the new token).
  - `invalid_grant on refresh → needs_auth and reportError called once`.
  - `missing command → not_installed`.
  - `skips an invalid custom manifest on load` (and reports it) while loading valid ones.
  - `addCustom rejects a built-in id`.
  - `disconnect deletes secrets only when no other connector uses the account`.
  - `searchTools ranks name matches above description matches and caps at limit`.
  - `no token appears in views() or callTool results` (serialize and grep for the fake token).
- [ ] **Step 2: Run** `pnpm --filter @yuri/daemon test -- hub` — Expected: FAIL.
- [ ] **Step 3: Implement** `ConnectorHub`.
- [ ] **Step 4: Run** daemon typecheck → test — Expected: PASS.

---

### Task 9: Loopback MCP endpoint for agents

**Files:**
- Create: `apps/daemon/src/connectors/endpoint.ts`
- Test: `apps/daemon/src/connectors/endpoint.test.ts`

**Interfaces:**
- Consumes: `ConnectorHub.tools()`, `searchTools()`, `callTool()` (Task 8).
- Produces:
  ```ts
  export interface ConnectorEndpoint { url: string /* http://127.0.0.1:<port>/mcp */; token: string; close(): Promise<void> }
  export function startConnectorEndpoint(hub: Pick<ConnectorHub,'tools'|'searchTools'|'callTool'>): Promise<ConnectorEndpoint>
  export function handleRpc(msg: unknown, hub: Pick<ConnectorHub,'tools'|'searchTools'|'callTool'>, who: Consumer): Promise<object | null>   // null for notifications
  ```
  Streamable HTTP, JSON responses only: `POST /mcp` handles `initialize` (protocolVersion echoed, `capabilities.tools`, serverInfo `{name:'yuri', version}`), `notifications/initialized`, `ping`, `tools/list`, `tools/call`; `GET /mcp` → 405. Bearer = 32 random bytes hex; a wrong/missing bearer → 401. Bound to `127.0.0.1` on a free port. `tools/list` returns every `HubTool` (name, description, inputSchema, `annotations.readOnlyHint = mode === 'free'`) **plus** the two meta-tools `find_connected_tools {query}` and `use_connected_tool {tool, arguments}`, so platforms connected after an agent started stay reachable. The consumer is read from an `X-Yuri-Consumer` header set in Task 10 (default `'opencode'`; only the four `Consumer` values accepted).

- [ ] **Step 1: Write failing tests**: `rejects a wrong bearer with 401`; `initialize → tools/list includes hub tools and both meta-tools`; `tools/call passes the consumer header through as who`; `tools/call of an unknown tool returns isError true`; `GET returns 405`; `binds 127.0.0.1 only` (`server.address().address`).
- [ ] **Step 2: Run** `pnpm --filter @yuri/daemon test -- endpoint` — Expected: FAIL.
- [ ] **Step 3: Implement** with `node:http`.
- [ ] **Step 4: Run** daemon typecheck → test — Expected: PASS.

---

### Task 10: Point opencode, Claude Code and Gemini CLI at the endpoint

**Files:**
- Create: `apps/daemon/src/connectors/consumers.ts`
- Test: `apps/daemon/src/connectors/consumers.test.ts`
- Modify: `apps/daemon/src/brain/opencode-brain.ts:242` (`createOpencodeServer({ port, config })`), `apps/daemon/src/job-manager.ts:137-170` (claude/gemini args + env)

**Interfaces:**
- Consumes: `ConnectorEndpoint` (Task 9).
- Produces:
  ```ts
  export function opencodeMcpConfig(ep: ConnectorEndpoint): { mcp: Record<string, unknown> }
    // { mcp: { yuri: { type:'remote', url, enabled:true, headers:{ Authorization:`Bearer ${token}`, 'X-Yuri-Consumer':'opencode' } } } }
  export function writeAgentMcpFiles(ep: ConnectorEndpoint, dir: string): { claudeConfig: string; geminiSettings: string }
    // files mode 0600 inside a 0700 dir; claude: { mcpServers: { yuri: { type:'http', url, headers } } }
    // gemini: { mcpServers: { yuri: { httpUrl: url, headers, trust: true } } }
  export function claudeMcpArgs(claudeConfigPath: string): string[]   // ['--mcp-config', path, '--allowedTools', 'mcp__yuri']
  export function geminiMcpEnv(geminiSettingsPath: string): Record<string, string>
  export function setConnectorEndpoint(ep: ConnectorEndpoint | null, dir?: string): void
  export function currentAgentMcp(): { endpoint: ConnectorEndpoint; claudeConfig: string; geminiSettings: string } | null
  ```
  `dir` = `fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-mcp-'))` created once at daemon start and removed on exit. `opencode-brain.ts` and `job-manager.ts` read `currentAgentMcp()`; when it is null (hub failed to start) they spawn exactly as today.
  The endpoint must be started **before** the opencode server (daemon boot order, Task 11). `trust: true` / `--allowedTools mcp__yuri` are deliberate: the hub enforces approvals, and headless CLIs would otherwise withhold every MCP tool. The user's own `~/.claude.json`, `~/.gemini/settings.json` and opencode config are never written.

- [ ] **Step 1: Write failing tests**: `opencodeMcpConfig carries bearer and consumer header`; `files are 0600 in a 0700 dir and contain no platform token` (only the endpoint bearer); `claude headers say Claude Code, gemini headers say Gemini CLI`; `claudeMcpArgs` exact array.
- [ ] **Step 2: Run** `pnpm --filter @yuri/daemon test -- consumers` — Expected: FAIL.
- [ ] **Step 3: Implement** `consumers.ts`; wire `opencode-brain.ts` and `job-manager.ts`.
- [ ] **Step 4: Verify Gemini CLI settings injection** — check `gemini --help` and the Gemini CLI docs for how a run takes an extra settings file (expected: env `GEMINI_CLI_SYSTEM_SETTINGS_PATH`). If system settings would *replace* the user's `mcpServers` instead of merging, write the merged object (user's `mcpServers` + `yuri`) into the temp file; note the outcome in a comment. Fill `geminiMcpEnv` accordingly.
- [ ] **Step 5: Run** daemon typecheck → test — Expected: PASS.

---

### Task 11: Daemon wiring — hub lifecycle, approvals, WebSocket messages

**Files:**
- Modify: `apps/daemon/src/approvals.ts` (prefix + who), `apps/daemon/src/approvals.test.ts`
- Modify: `apps/daemon/src/server.ts` (construct hub + endpoint at startup, `handleMessage` cases, `handlePermissionReply` ~line 1213, join snapshot ~line 1000)

**Interfaces:**
- `ApprovalNeed.kind` gains `'connector_write'`. `ApprovalBroker` constructor becomes `(timeoutMs = APPROVAL_TIMEOUT_MS, prefix = 'yuri-')`; `request(need, onOpen, who = 'Yuri')`; `static owns(id)` unchanged (`'yuri-'`), so `yuri-conn-…` ids still route to Yuri's side.
- Server holds `private readonly connectorApprovals = new ApprovalBroker(APPROVAL_TIMEOUT_MS, 'yuri-conn-')` — **not** reset in `closeSession()`, because background agents outlive the voice session. Its pending requests are included in the `permission_snapshot`.
- `export function noWindowReply(clients: number): 'reject' | null` (in `approvals.ts`).
- `connectorApprove(a: ConnectorApproval)`: `noWindowReply(this.clients.size)` → `'reject'` immediately; else open a request with `need = { kind:'connector_write', action: \`wants to ${a.summary}\`, target: a.summary }`, `who = a.who`, broadcast `permission_request`, notify primary, record activity — the same steps `approveToolCall` (server.ts ~1188) performs; then broadcast `permission_resolved`.
- `handlePermissionReply`: for `ApprovalBroker.owns(id)`, try `this.approvals.reply` then `this.connectorApprovals.reply`.
- New daemon → UI message: `connectors_state { connectors: ConnectorView[] }` (in the join snapshot and on every `hub.onChange`, debounced 100 ms).
- New UI → daemon messages: `connector_connect { id, fields }`, `connector_disconnect { id }`, `connector_add_custom { manifest }` (reply `connector_custom_result { ok, errors? }` to the sender), `connector_remove_custom { id }`, `connector_tool_mode { id, tool, mode }`.
- `reportError` → `activityLog.record({ kind:'error', status:'failed', title, detail })` at most once per connector per hour.
- Boot order in the daemon: hub `start()` → `startConnectorEndpoint` → `setConnectorEndpoint` → (existing) opencode `ensureServer`. A hub/endpoint failure is logged and Yuri runs without integrations.
- `connections` writes go through the existing `this.saveConfig()`.
- Custom manifests: `~/.yuri/connectors/custom/<id>.json` via `readYuriFile`/`writeYuriFile`.

- [ ] **Step 1: Write failing tests** in `approvals.test.ts`: `a broker with prefix yuri-conn- issues ids it and owns() recognise`; `who is carried into the request`; `reset() on one broker leaves the other's pending request open`; `connectorApprove refuses with no window` (`noWindowReply(0) === 'reject'`, `noWindowReply(1) === null`).
- [ ] **Step 2: Run** `pnpm --filter @yuri/daemon test -- approvals` — Expected: FAIL.
- [ ] **Step 3: Implement** the broker change and the server wiring above.
- [ ] **Step 4: Run** daemon typecheck → test → build (`pnpm --filter @yuri/daemon build`) — Expected: PASS; the bundle builds with no new externals.

---

### Task 12: Voice meta-tools and prompt block

**Files:**
- Modify: `apps/daemon/src/agents/tool-agent.ts` (register two tools next to `remember_speaker`, ~line 429; a `setConnectorHub(hub)` setter mirroring `rememberSpeakerFn`)
- Modify: `apps/daemon/src/system-instruction.ts` (+ `system-instruction.test.ts`)

**Interfaces:**
- Consumes: `ConnectorHub.searchTools`, `callTool` (Task 8).
- Tools (always registered, `PermissionTier.Safe` — approval happens inside the hub):
  - `find_connected_tools` — params `query: string (required)`. Returns up to 8 hits as lines `name — description [free|asks first]` plus each input schema as compact JSON. With no connections: `'No platforms are connected. The user can connect them in Integrations.'`
  - `use_connected_tool` — params `tool: string (required)`, `arguments: string (required, a JSON object)`. Invalid JSON → error `'arguments must be a JSON object'`. Calls `hub.callTool(tool, parsed, 'Yuri')`; result text capped at 4000 chars for voice.
- Prompt block `connectorsPromptBlock(names: string[]): string`: header `--- CONNECTED PLATFORMS ---`, the connected connector names (or `none`), and these rules verbatim:
  - `Use find_connected_tools then use_connected_tool for quick reads (unread mail, today's events, a Slack thread, a PR).`
  - `Hand multi-step platform work (triage, drafting several replies, reviewing many PRs) to think or dispatch_subagent; they have the same platforms.`
  - `Anything that sends, posts, creates, edits or deletes needs the user's click on screen. Say what you are about to do and that they need to approve it on screen. A spoken yes does not approve it.`
  Built at session start like `agentsPromptBlock`; a mid-session connection change is not re-sent (the meta-tools already see it).

- [ ] **Step 1: Write failing tests**: `connectorsPromptBlock lists names and contains the on-screen approval rule`; `says none when empty`.
- [ ] **Step 2: Run** `pnpm --filter @yuri/daemon test -- system-instruction` — Expected: FAIL.
- [ ] **Step 3: Implement** both tools and the block; wire `setConnectorHub` from `server.ts`.
- [ ] **Step 4: Run** daemon typecheck → test → build — Expected: PASS.

---

### Task 13: Renderer store and socket handling

**Files:**
- Create: `apps/desktop-ui/src/renderer/stores/integrations.ts`, `stores/integrations.test.ts`
- Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts` (`switch (payload.type)`, near `mcp_servers_update`)

**Interfaces:**
- Renderer-local mirror types of `ConnectorView` named `ConnectorViewUI` (the renderer does not import daemon packages — follow `stores/mcp-servers.ts`).
- Store:
  ```ts
  interface IntegrationsState {
    connectors: ConnectorViewUI[]; tab: 'browse' | 'connected'; category: string; /* 'all' or a Category */ query: string;
    selectedId: string | null; customResult: { ok: boolean; errors?: string[] } | null;
    setConnectors(c: ConnectorViewUI[]): void; setTab(t: 'browse' | 'connected'): void; setCategory(c: string): void;
    setQuery(q: string): void; select(id: string | null): void; setCustomResult(r: { ok: boolean; errors?: string[] } | null): void;
  }
  export function visibleConnectors(s: Pick<IntegrationsState,'connectors'|'tab'|'category'|'query'>): ConnectorViewUI[]
  export function categoryCounts(connectors: ConnectorViewUI[]): Record<string, number>   // includes 'all'
  ```
  `visibleConnectors`: `connected` tab = status not `disconnected`; query matches name or description case-insensitively; sorted connected-first, then name.
- Socket: `connectors_state` → `setConnectors`; `connector_custom_result` → `setCustomResult`. Components send with `sendRawJSON`.

- [ ] **Step 1: Write failing tests**: `visibleConnectors filters by tab, category and query`; `categoryCounts counts all and per category`; `connected tab includes needs_auth and error`.
- [ ] **Step 2: Run** `pnpm --filter @yuri/desktop-ui test -- integrations` — Expected: FAIL.
- [ ] **Step 3: Implement** store + socket cases.
- [ ] **Step 4: Run** `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test` — Expected: PASS.

---

### Task 14: Integrations view, connector panel, custom connector form

**Files:**
- Create: `components/views/IntegrationsView.tsx`, `ConnectorPanel.tsx`, `AddConnectorForm.tsx`; `styles/integrations.css` (imported in `renderer/index.css` after `views.css`); `assets/connectors/{github,slack,gmail,google-calendar,notion,linear}.svg`
- Modify: `components/views/index.ts`, `stores/ui.ts` (`ViewId` + `'integrations'`), `components/shell/Rail.tsx` (route `{ id:'integrations', label:'Integrations' }` placed after `tools`, with a plug icon in the same 24-px stroke style), `components/shell/Stage.tsx` (render the view)

**Requirements** (spec §6; Yuri's tokens only — read `styles/base.css` / `views.css` and the memory note on the yuri-code design system before styling; invent no colours):
- Header "Integrations", subtitle "Connect your platforms — Yuri and her agents can use them.", search input, Browse / Connected (n) tabs, category chips with counts (from `categoryCounts`), responsive card grid (logo 40 px, name, one-line description with ellipsis, `+` on Browse; status dot + label on Connected: connected / needs sign-in / error / not installed).
- Logos: from `simple-icons` SVGs (CC0) copied into `assets/connectors/` (no runtime dependency); custom connectors without a logo show their initial in a token-coloured tile.
- Clicking a card opens `ConnectorPanel` in the existing overlay pattern (`styles/overlays.css`): description; setup steps with `{{redirectUri}}` replaced by the view's `redirectUri` plus a copy button; credential fields (secret ones as password inputs; the daemon never sends secrets back, so fields are empty after reload); Connect / Reconnect / Disconnect sending `connector_connect` / `connector_disconnect`; a spinner while `connecting`; the error text when `error`; `installHint` when `not_installed`; the tool list with a Free / Asks-first toggle per tool sending `connector_tool_mode`.
- An "Add custom connector" card (last in Browse) opens `AddConnectorForm`: id, name, description, category select, transport (Remote MCP URL | Local command + args), auth kind (none | token + header name | oauth-client fields | mcp-oauth). Submit sends `connector_add_custom { manifest }`; show `customResult.errors` inline; close on `ok`. Custom connectors show a Remove button in their panel.
- Works at the narrow tray width without horizontal scroll.

- [ ] **Step 1: Implement** the view, panel, form, route, styles and logos.
- [ ] **Step 2: Run** `pnpm --filter @yuri/desktop-ui typecheck && pnpm --filter @yuri/desktop-ui test && pnpm --filter @yuri/desktop-ui build` — Expected: PASS.
- [ ] **Step 3: Visual check** — `pnpm dev`, open Integrations: grid, chips, search, tabs, panel and form render with Yuri's styling in the main window and the tray; screenshot both.

---

### Task 15: End-to-end with the four connectors, and docs

**Files:**
- Modify: `CLAUDE.md` (§3 table: connector hub, endpoint, Integrations view rows; §4: the new message types and that `yuri-conn-` approvals route through `handlePermissionReply`; §5: `uv` is a user-installed prerequisite for Google, like opencode)

Manual run in the app (`pnpm dev`), recording the outcome of each line:
- [ ] **GitHub**: paste a fine-grained PAT → `connected`, tools listed. Voice: "what PRs are open on project-yuri?" → answers via `find_connected_tools`/`use_connected_tool`, no toast. Ask her to comment on a PR → toast appears, Deny → she says it wasn't approved.
- [ ] **Slack**: create the internal app per the panel's steps; Connect → browser → back to `connected`. If Slack rejects the `http://127.0.0.1` redirect, switch the manifest to `token` (user token from the app's install page) per spec §2 and record that. Voice read of a channel works; posting asks first.
- [ ] **Gmail + Calendar**: with `uv` installed, one Connect covers both cards. "Anything from <name> today?" and "What's on my calendar tomorrow?" work. Confirm the server runs in external-bearer mode and **no token file** appears under `~/.yuri/connectors/` or workspace-mcp's default credentials dir; if it does, apply the spec's documented fallback and record it. Without `uv` on PATH: cards show `not_installed` + hint.
- [ ] **Background agents**: dispatch a Claude Code job "list my unread Gmail subjects" and a Gemini CLI job "list open PRs on project-yuri" → both reach the tools; a write from a job shows a toast whose `who` is the agent's name.
- [ ] **Thinker**: `think` "summarise today's Slack #general" → uses `slack__*` tools.
- [ ] **Connect mid-session**: with voice on, connect Notion (mcp-oauth) → no Live reconnect; voice finds Notion tools immediately.
- [ ] **Token hygiene**: `grep -r` the activity log export, `~/.yuri/config.json`, the temp MCP dir and the daemon log for each token → no hits.
- [ ] **Packaged app**: `pnpm package`, copy the daemon out of the bundle per CLAUDE.md §5 and confirm it starts (no new externals needed).
- [ ] **Docs**: update `CLAUDE.md` as listed above.
- [ ] **Final verification**: `pnpm typecheck && pnpm --filter @yuri/connectors test && pnpm --filter @yuri/mcp-client test && pnpm --filter @yuri/daemon test && pnpm --filter @yuri/desktop-ui test && pnpm build` — Expected: all PASS; paste the output.
