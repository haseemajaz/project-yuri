# Integrations — connect Yuri to the user's platforms

Date: 2026-10-17 · Status: design, awaiting final read

## Why

Yuri can see the screen, run the shell and delegate to coding agents, but she cannot touch the
places the user's work actually lives: mail, calendar, chat, code hosting. The user wants a Zoey
OS–style **Integrations page** — a searchable catalogue of platforms with a `+` to connect each —
after which Yuri, and every agent she drives, can read and act in those platforms.

Today Yuri is a single-user daily driver on the maintainer's Mac. Later it will be published to
end users. The design has to be pleasant for one person now and must not need a rewrite to serve
many people later.

The user's explicit ask: **auth and connectors are one standard, common service from day one**, so
that adding a new platform is a data change (often done from the UI) rather than development.

## How Zoey OS does it (reference, from the installed app + `yuri-os/docs/zoey-os-teardown.md`)

- Catalogue = Composio's toolkit list (logos from `logos.composio.dev`).
- Connect = OAuth in a popup window (`oauth-*` window label), via their backend
  `/integrations/composio/{id}/connect`; tokens live in their cloud.
- Exposure = ONE MCP server. At startup the app writes `.mcp.json` registering `zoey-tools`, which
  proxies to their backend `/api/mcp/message`; the agent sees `mcp__zoey-tools__*`. Connecting a
  platform grows that one server; the agent config never changes.
- UI learns of changes through `integration_*` server events.

Yuri copies the shape (one hub, one MCP endpoint, data-driven catalogue) but runs it **locally**,
with no third-party broker.

## Alternatives considered (Oct 2026)

| Option | Verdict |
|---|---|
| Composio (hosted) | Works, but data and tokens transit a third party. Kept as a possible future *auth provider*, not v1. |
| Nango | Self-hosting is now Enterprise-only, and needs Postgres + Redis + ElasticSearch. Rejected. |
| Metorial | Self-hosting requires an enterprise licence. Rejected. |
| Pipedream Connect, Arcade | Hosted; self-host absent / enterprise-only. Rejected. |
| ACI.dev, Klavis Strata | Apache-2.0 and good ideas (search+execute meta-tools, progressive discovery), but repos quiet since May/June 2026. Borrow the patterns, don't depend on them. |
| Activepieces | MIT, broad catalogue, but a whole workflow platform — too heavy beside a desktop app. |
| Executor (executor.sh) | MIT, active, single MCP endpoint over MCP/OpenAPI/GraphQL sources. Candidate *later* for platforms with an API spec but no MCP server. Not in v1. |
| **Build a small local hub over MCP** | **Chosen.** Many platforms now host official MCP servers; Yuri already has an MCP client. The missing pieces are auth, a catalogue, and fan-out to consumers. |

## Goals

1. An **Integrations view** in the desktop UI modelled on Zoey's: search, category chips with
   counts, a card grid (logo, name, one-line description, `+`), and Browse / Connected tabs.
2. A **connector hub** in the daemon that is the single owner of: the catalogue, every connection,
   every credential, token refresh, connection status, the merged tool list, and the read/write
   approval policy.
3. **Connectors are data.** A connector is a manifest (JSON). Adding one never requires code as long
   as it fits a supported transport and auth kind (below). The UI can add a custom connector.
4. **Every consumer shares the hub**: the Gemini Live voice session, the opencode thinker, and the
   background agents (opencode, Claude Code, Gemini CLI via `dispatch_subagent`).
5. **Reads run freely; anything that sends, posts, creates, edits or deletes asks first.**
6. First four connectors working end to end: **GitHub, Slack, Gmail, Google Calendar.**

## Non-goals (v1)

- No hosted/cloud component. Nothing leaves the Mac except calls to the platforms themselves.
- No verified, Yuri-owned OAuth apps. The user registers their own (one-time, guided in the UI).
- No 900-entry catalogue. Start curated; the catalogue grows by adding manifests.
- No triggers/webhooks ("when an email arrives, do X"). Pull only.
- No multi-user / multi-account-per-platform. One account per connector.

## Anti-goals (would make this a failure even if it "works")

- A token reaching a model, a log line, the activity feed, or a background agent's environment.
  *My call — the bar is "never handed", not "cannot obtain":* background agents run as the same macOS
  user with a shell, so they could in principle read the Keychain item or `~/.yuri` the same way they
  can read `~/.ssh`. Closing that would need a code-signature-bound keychain ACL (native module,
  signed app) and is deferred to the public release. v1 guarantees no token is ever passed to an
  agent (args, env, config files, tool results) and that agents reach platforms only through the hub.
- Yuri sending an email or posting a message without the user's yes.
- Connecting a platform costing Gemini quota, or forcing a Live session reconnect.
- A second, parallel tool/auth path appearing for "just this one platform".

## Constraints (from the repo)

- Daemon ⇄ UI is the one WebSocket; new message types are handled on both sides (CLAUDE.md §4).
- Approvals share one channel: `permission_request` / `permission_reply` / `permission_resolved`;
  Yuri's own ids are prefixed `yuri-`. Hub approvals reuse this (`approvals.ts`).
- Failures surface through the activity log (`{kind:'error', status:'failed'}`), de-duped (§7).
- Free-tier quota (§6): no new per-utterance `generateContent` calls.
- No new native dependencies without updating `pnpm-workspace.yaml allowBuilds` and the daemon's
  esbuild externals (§5). Prefer none.
- Config schema lives in `packages/shared-types/src/config.ts`; config flows renderer store →
  `update_*` → daemon → `saveConfig()`.
- Existing pieces to build on: `packages/mcp-client` (stdio / SSE / Streamable HTTP with headers),
  `apps/daemon/src/mcp/server-manager.ts` (MCP servers → `ToolRegistry`, `mcp_<server>_<tool>`),
  `apps/daemon/src/job-manager.ts` (spawns `claude` / `gemini`, drives opencode via SDK),
  `apps/daemon/src/agents/agent-policy.ts`.

## Design

### 1. Connector manifest (the unit of "data, not code")

One JSON object per platform. Shipped built-ins live in the repo (e.g.
`packages/connectors/catalog/*.json`); user-added ones in `~/.yuri/connectors/custom/*.json`. Shape
(illustrative — exact field names are the builder's):

```jsonc
{
  "id": "slack",
  "name": "Slack",
  "description": "Read and send messages in your workspace.",
  "category": "communication",          // fixed enum, drives the chips
  "logo": "slack.svg",                   // bundled asset; custom ones may give a URL or none
  "account": "slack",                    // connectors sharing an account share one sign-in (see Google)
  "transport": { "type": "remote-mcp", "url": "https://mcp.slack.com/mcp" },
  "auth": {
    "kind": "oauth-client",              // see §2
    "authorizeUrl": "...", "tokenUrl": "...",
    "scopes": ["channels:history", "chat:write", "..."],
    "userScopes": true,
    "extraAuthParams": {}
  },
  "setup": {                             // shown in the UI before first connect
    "steps": ["Create a Slack app at api.slack.com/apps …", "Mark it internal, enable MCP …",
              "Add redirect URL {{redirectUri}}", "Paste Client ID and Secret below"],
    "fields": [{ "key": "clientId" }, { "key": "clientSecret", "secret": true }]
  },
  "toolPolicy": {                        // optional overrides of §4's default classification
    "read":  ["search_*", "get_*", "list_*"],
    "write": ["post_message"]
  }
}
```

Supported **transports**: `remote-mcp` (Streamable HTTP / SSE URL) and `local-mcp` (a command the
hub spawns over stdio, with args and env templated from the connection's credentials).

Adding a platform that fits these transports and §2's auth kinds = adding a manifest. A platform
with **no** MCP server at all still needs one (community or written once); that is the honest limit.
(Wrapping OpenAPI-only APIs via Executor is a later, optional transport.)

### 2. Auth kinds (one implementation each, shared by every connector)

| Kind | What the hub does | v1 users |
|---|---|---|
| `none` | Nothing. | local tools |
| `token` | User pastes an API key / personal access token; sent as a header the manifest names. | GitHub (PAT path) |
| `oauth-client` | OAuth 2.0 authorization-code + PKCE with **the user's own client ID/secret**, opened in the system browser, redirect to a **loopback** `http://127.0.0.1:<port>/oauth/callback` the daemon listens on. Stores access + refresh token, refreshes before expiry, marks the connection `needs_reauth` on `invalid_grant`. | Slack, GitHub (OAuth app path), Google |
| `mcp-oauth` | The MCP authorization spec: discover the server's auth metadata, register via Dynamic Client Registration, then the same browser + loopback flow. | Notion, Linear, Atlassian … (none of the first four support DCR — checked) |

**Redirect URI.** *My call:* one **fixed** loopback port (configurable, default chosen by the
builder), because Slack and others match the registered redirect exactly, port included; the setup
steps show the exact URI to paste. If a provider refuses an `http://127.0.0.1` redirect (the builder
verifies Slack first), that connector falls back to `token` — for Slack, the user token shown on the
internal app's install page — rather than adding a self-signed HTTPS listener or a hosted relay.

Everything above sits behind one internal interface (`getCredentials(connectionId)` →
headers/env), so a future hosted broker (Yuri's own verified apps, or Composio) is a fifth kind and
nothing else changes.

**Secret storage.** Client secrets, access and refresh tokens go in the **macOS Keychain**, one item
per connection, service `yuri.connector.<id>`. *My call:* use the system `security` CLI from the
daemon rather than a native keychain module, to avoid a new native dependency (§5). Non-secret
connection metadata (connector id, account label, scopes granted, status, connected-at) goes in
`~/.yuri/config.json` under a new `connections` key.

### 3. The hub (daemon) and its three doors

A new daemon module (e.g. `apps/daemon/src/connectors/`) owns connections. On startup it loads the
catalogue, starts an MCP client per **connected** connector (reusing `packages/mcp-client`), and
keeps a merged tool index `{connectorId, tool, schema, readOnly}`.

```
                ┌──────────────── Connector hub (daemon) ────────────────┐
 Gemini Live ──►│ voice meta-tools ─┐                                     │
 opencode   ───►│                   ├─► policy (read / write→approval) ─► MCP clients ─► Slack / GitHub /
 claude CLI ───►│ local MCP endpoint┘        ▲                             Google … (tokens injected here)
 gemini CLI ───►│ (127.0.0.1, bearer)        │ permission_request ──► UI toast / voice yes
                └────────────────────────────┴───────────────────────────────────────┘
```

**Door A — voice (Gemini Live).** Two fixed tools are always declared, so connecting a platform
never changes the Live tool list (no reconnect):
- `find_connected_tools(query)` → short list of matching tools across connected platforms
  (name, one-line description, read/write, input schema).
- `use_connected_tool(tool, args)` → runs it through the policy.

Her prompt says: use these for quick reads; hand multi-step platform work to the thinker or a
background agent. Tool calls run inside the Live session — no `generateContent` call is added.
*My guess, for the builder to confirm in-app:* the full schema returned by `find_connected_tools`
is small enough for Live; if not, return names first and the schema on a second call.

**Door B — local MCP endpoint (thinker + every background agent).** The hub serves **one**
Streamable-HTTP MCP server on `127.0.0.1` (random port, per-run random bearer token), exposing the
connected tools (namespaced `<connector>__<tool>`, e.g. `slack__post_message`). Each consumer is
pointed at it when it starts:
- **opencode** (thinker and background jobs share one server): add it to opencode's MCP config for
  the server Yuri spawns.
- **Claude Code** (`claude --print`): pass `--mcp-config <tmpfile>` naming the endpoint and token.
- **Gemini CLI** (`gemini -p`): register it through the CLI's MCP settings for that run.

Exactly how each CLI is pointed at it (flag, generated settings file in a temp dir, env var) is the
builder's call; the requirement is that the user's own global CLI configs are **not** modified, and
the bearer token is not written anywhere world-readable. Agents only ever see the endpoint, never a
platform token.

*My guess:* the endpoint exposes the full merged tool list (not search+execute), because these
agents handle large tool sets well; if one CLI struggles, it can get the meta-tool pair instead.

**Door C — the UI** (over the existing WebSocket; message names are the builder's):
- `connectors_catalog` / `connections_update` (snapshot on join + broadcast on change — the
  equivalent of Zoey's `integration_*` events);
- `connect_connector {id, fields}` → starts the flow; `disconnect_connector {id}`;
- `add_custom_connector {manifest}` / `remove_custom_connector {id}`;
- `update_tool_policy {connectorId, tool, mode}`.

### 4. Read/write policy and approvals

- Classification per tool, in order: user override (UI) → manifest `toolPolicy` → the MCP tool's
  own annotations (`readOnlyHint: true` → read; `destructiveHint` → write) → **default: write**.
  An unknown tool never acts silently.
- **Read** → runs. **Write** → the hub raises a `permission_request` on the existing channel with id
  prefix `yuri-conn-`, `who` = the consumer (Yuri / opencode / Claude Code / Gemini CLI), and a
  human summary of the action (recipient, channel, subject, repo — the builder derives it from the
  args). The tool call blocks until reply or the same 2-minute timeout opencode approvals use;
  timeout or deny returns a clear error to the caller.
- "Always allow" is remembered per connector + tool, editable on the connector's page.
- **Approval is on-screen only (user's decision).** Before a write she says what she is about to do
  ("Send to Priya, subject 'Friday demo' — approve it on screen"), but only a click on the toast
  (main window or tray) resolves it. A spoken "yes" is never accepted, matching the existing rule in
  `tool-agent.ts` ("a yes on screen, whatever she was told out loud") — overheard speech, playback
  and her own echo must not be able to send anything.
- Every tool call (read or write) is recorded in the activity log with connector, tool, consumer and
  outcome — never args containing secrets, never tokens.

### 5. The first four connectors

| Connector | Transport | Auth | One-time user setup (written into the manifest's `setup`) |
|---|---|---|---|
| GitHub | remote-mcp `https://api.githubcopilot.com/mcp/` | `token` (PAT) in v1; `oauth-client` (GitHub OAuth app) also offered | Create a fine-grained PAT, paste it. |
| Slack | remote-mcp `https://mcp.slack.com/mcp` (builder confirms exact URL) | `oauth-client` | Create a Slack app, mark it internal, enable MCP, add user scopes and the loopback redirect, paste client ID/secret. |
| Gmail | local-mcp: community `google_workspace_mcp` (MIT, maintained) | `oauth-client`, `account: "google"` | One Google Cloud project, Gmail + Calendar APIs enabled, a **Desktop** OAuth client, consent screen published to Production (single user: click past the one-time "unverified app" warning; avoids Testing mode's 7-day refresh-token expiry). |
| Google Calendar | same server, same account | shared `google` sign-in | none beyond Gmail's. |

Why not Google's official MCP endpoints (`gmailmcp.googleapis.com`, `calendarmcp.googleapis.com`):
Developer Preview behind a programme membership, Gmail limited to read + draft, Calendar
**read-only**. Revisit when they are GA — switching is a manifest edit.

**Shared Google account.** Gmail and Calendar declare `account: "google"`; connecting either runs one
sign-in requesting the union of their scopes; disconnecting the last one revokes it. The local
server is spawned once per account, not once per connector.

**Known compromise — local servers that run their own OAuth.** If `google_workspace_mcp` cannot take
an externally supplied access token, the hub passes it the client ID/secret and a credentials
directory under `~/.yuri/connectors/google/` (mode 700) and lets it hold the token there. The hub
still owns status (probe call on start), approvals and exposure. The builder should first try the
server's external-token mode so the Keychain stays the one store; fall back only if needed, and
note which happened.

**Not installed** (e.g. `uvx` / Python missing for the Google server) is its own state, like
opencode's: the card says what to install, not a stack trace.

### 6. The Integrations view

A new rail view, built with the existing design system (`apps/desktop-ui/src/renderer/styles/*`,
`components/{views,ui}`) — Zoey's layout, Yuri's tokens:
- Header "Integrations" + one-line subtitle; search box; **Browse** / **Connected (n)** tabs.
- Category chips with counts (fixed category enum).
- Card grid: logo, name, truncated description, `+` (Browse) or a status dot (Connected:
  connected / needs sign-in / error / not installed).
- Clicking a card opens a **connector panel**: description, the setup steps with the redirect URI
  to copy, the credential fields, Connect / Reconnect / Disconnect, and the tool list with a
  read / ask toggle per tool.
- An **Add custom connector** card: name, MCP URL or command, auth kind, fields → saved as a manifest.

Connection failures (refresh failed, server unreachable, scopes missing) go to the activity log as
errors, de-duped per connector per hour, and the card shows `needs sign-in`.

## Left to the builder

- Package boundaries (a new `packages/connectors` for manifests + pure policy/auth logic, daemon
  module for lifecycle is the suggested split), file names, message names, manifest field names.
- Port selection, loopback server lifetime, PKCE details, refresh scheduling.
- How each agent CLI is pointed at the local endpoint (within §3's constraints).
- Whether the existing hand-added MCP servers (`mcpServers` in config / Tools view) migrate into the
  hub as `custom` connectors now or later — they must keep working either way.
- Tests: pure pieces (manifest validation, policy classification, scope union, approval summary,
  refresh timing) get vitest tests next to source. OAuth flows, voice calls and agent fan-out need a
  manual run in the app.

## Future (designed for, not built)

- Yuri-owned verified OAuth apps / a hosted broker as an extra auth kind — removes the "create your
  own app" step for end users.
- Remote catalogue URL so new built-in manifests ship without an app release.
- Executor (or similar) as an `http-api` transport for OpenAPI/GraphQL-only platforms.
- Triggers (new email, new mention) feeding Yuri's task scheduler.
