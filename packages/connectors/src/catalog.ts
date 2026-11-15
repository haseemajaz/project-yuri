import type { ConnectorManifest } from './types.js'

const GOOGLE_PORT = 47824

/**
 * Google runs as a local `workspace-mcp` process (taylorwilsdon/google_workspace_mcp),
 * pinned to 2.1.0. Yuri owns OAuth and forwards the access token as a bearer, so the
 * server is put in "External OAuth provider mode" + "Stateless mode".
 *
 * Env var names verified in the v2.1.0 source (auth/oauth_config.py, main.py):
 *   MCP_ENABLE_OAUTH21=true          OAuth 2.1 mode (prerequisite for both below)
 *   EXTERNAL_OAUTH21_PROVIDER=true   External OAuth provider mode (bearer tokens from caller)
 *   WORKSPACE_MCP_STATELESS_MODE=true  Stateless mode (no credential files on disk)
 *   WORKSPACE_MCP_PORT               listen port (read as PORT/WORKSPACE_MCP_PORT)
 * Source: https://github.com/taylorwilsdon/google_workspace_mcp/tree/v2.1.0
 *   and https://workspacemcp.com/docs/deployment (env-var reference).
 */
const googleTransport = (): ConnectorManifest['transport'] => ({
  type: 'local-http',
  // The hub starts uvx with --exclude-newer <connect time> (freezeUvx): a pin bumped to a
  // release newer than a user's connect only resolves after they Reconnect.
  command: 'uvx',
  // One server for every Google connector: they share one sign-in, so its tools are loaded
  // together and the hub splits them by name (tool-index.ts attributeTool).
  args: ['workspace-mcp==2.1.0', '--transport', 'streamable-http', '--tools', 'gmail', 'calendar', 'drive', 'docs', 'sheets', 'slides'],
  env: {
    MCP_ENABLE_OAUTH21: 'true',
    EXTERNAL_OAUTH21_PROVIDER: 'true',
    WORKSPACE_MCP_STATELESS_MODE: 'true',
    WORKSPACE_MCP_PORT: String(GOOGLE_PORT),
    // Without this, OAuth mode binds 0.0.0.0 (main.py resolve_bind_host_for_transport),
    // putting the server on every network the Mac joins.
    WORKSPACE_MCP_HOST: '127.0.0.1',
    // Client credentials only (the server validates the bearer it is sent); rendered by the
    // hub at spawn time. The access token itself travels only as the Authorization header.
    GOOGLE_OAUTH_CLIENT_ID: '{{clientId}}',
    GOOGLE_OAUTH_CLIENT_SECRET: '{{clientSecret}}',
  },
  port: GOOGLE_PORT,
  path: '/mcp',
})

const googleSetup = (): NonNullable<ConnectorManifest['setup']> => ({
  steps: [
    'Create one Google Cloud project (or reuse one) at console.cloud.google.com.',
    'Enable these APIs for that project: Gmail, Google Calendar, Google Drive, Google Docs, Google Sheets and Google Slides.',
    // A Desktop-app client has no redirect-URI field: loopback redirects are implicit.
    'Create an OAuth client ID of type "Desktop app".',
    // "Internal" only admits accounts of the Workspace org that owns the project, so a
    // personal Gmail sign-in fails with "Error 403: org_internal".
    'In Google Auth Platform → Audience, set User type to "External" (Internal only allows accounts in your Google Workspace organisation), then publish the app to Production so sign-in does not expire after 7 days.',
    'Paste the Client ID and Client Secret below.',
  ],
  fields: [
    { key: 'clientId', label: 'Client ID' },
    { key: 'clientSecret', label: 'Client Secret', secret: true },
  ],
  installHint: 'Install uv: brew install uv',
})

/**
 * Conservative defaults for the platforms whose servers send no annotations: reads run,
 * anything that sends, writes or deletes asks. `ask` beats `free` in classifyTool, so a
 * name matching both (e.g. `get_draft`) asks.
 */
const READ_GLOBS = ['search_*', 'get_*', 'list_*', 'read_*', 'query_*']
const WRITE_GLOBS = [
  '*send*', '*create*', '*update*', '*delete*', '*draft*', '*post*', '*modify*', '*remove*', '*add*', '*reply*',
]

/**
 * Drive, Docs, Sheets and Slides tools (workspace-mcp 2.1.0): inspecting and checking
 * read; copies, imports, exports, sharing, formatting and structural edits all change
 * the user's files, so they ask like writes do.
 */
const GOOGLE_FILE_POLICY: NonNullable<ConnectorManifest['toolPolicy']> = {
  free: [...READ_GLOBS, 'check_*', 'inspect_*'],
  ask: [
    ...WRITE_GLOBS, '*import*', '*copy*', '*manage*', 'set_*', '*replace*', 'insert_*', 'batch_*',
    'export_*', 'format_*', 'append_*', 'resize_*', 'move_*', '*style*',
  ],
}

// workspace-mcp's external-token mode validates every bearer by calling Google's
// userinfo API and rejects it (401 invalid_token) unless an email comes back — so the
// sign-in must include these on top of the Gmail/Calendar scopes.
const GOOGLE_IDENTITY_SCOPES = ['openid', 'https://www.googleapis.com/auth/userinfo.email']

const googleAuth = (scopes: string[]): ConnectorManifest['auth'] => ({
  kind: 'oauth-client',
  authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  scopes: [...scopes, ...GOOGLE_IDENTITY_SCOPES],
  extraAuthParams: { access_type: 'offline', prompt: 'consent' },
  // "Sign in with Google" through Yuri's own client when the daemon has one configured.
  builtinClient: 'google',
})

export const BUILTIN_CONNECTORS: readonly ConnectorManifest[] = [
  {
    id: 'github',
    name: 'GitHub',
    description: 'Repositories, issues, pull requests and code search.',
    usage: 'Repos, issues, pull requests, code search, what\'s open or failing — commenting or merging asks first.',
    category: 'dev-tools',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/github.svg',
    homepage: 'https://github.com',
    account: 'github',
    transport: { type: 'remote-mcp', url: 'https://api.githubcopilot.com/mcp/' },
    auth: {
      kind: 'oauth-client',
      authorizeUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      scopes: ['repo', 'read:org', 'read:user'],
      builtinClient: 'github',
      // Advanced path: a pasted personal access token, no OAuth app involved.
      tokenFallback: { header: 'Authorization', prefix: 'Bearer ' },
    },
    setup: {
      steps: [
        'Open github.com/settings/personal-access-tokens/new to create a fine-grained personal access token.',
        'Choose the repositories Yuri may use, and grant only the permissions you need (read access to contents, issues and pull requests is enough to start).',
        'Generate the token and paste it below.',
      ],
      fields: [{ key: 'token', label: 'Personal access token', secret: true }],
    },
  },
  {
    id: 'slack',
    name: 'Slack',
    description: 'Read channels and messages, search, and post.',
    usage: 'Reading channels and threads, searching messages, catching up on a channel — posting asks first.',
    category: 'communication',
    homepage: 'https://slack.com',
    account: 'slack',
    transport: { type: 'remote-mcp', url: 'https://mcp.slack.com/mcp' },
    auth: {
      kind: 'oauth-client',
      authorizeUrl: 'https://slack.com/oauth/v2/authorize',
      tokenUrl: 'https://slack.com/api/oauth.v2.access',
      scopeParam: 'user_scope',
      // Slack's PKCE desktop flow accepts http://localhost:<port> (not 127.0.0.1) redirects.
      builtinClient: 'slack',
      redirectHost: 'localhost',
      scopes: [
        'channels:history',
        'groups:history',
        'im:history',
        'mpim:history',
        'channels:read',
        'users:read',
        'search:read',
        'chat:write',
      ],
    },
    setup: {
      steps: [
        'Create a Slack app at api.slack.com/apps (From scratch, pick your workspace).',
        'Mark the app as internal (not distributed) and enable MCP in the app settings.',
        'Under OAuth & Permissions, add these user scopes: channels:history, groups:history, im:history, mpim:history, channels:read, users:read, search:read, chat:write.',
        'Add {{redirectUri}} as a redirect URL.',
        'Turn on PKCE for the app (OAuth & Permissions; it cannot be turned off again).',
        'Paste the Client ID (Basic Information) below. The Client Secret is optional — a PKCE app needs none.',
      ],
      fields: [
        { key: 'clientId', label: 'Client ID' },
        { key: 'clientSecret', label: 'Client Secret (optional)', secret: true },
      ],
    },
    // Slack's server prefixes its tools (`slack_search_public`, `slack_read_channel`), so
    // the read globs are repeated with that prefix.
    toolPolicy: {
      free: [...READ_GLOBS, ...READ_GLOBS.map((g) => `slack_${g}`)],
      ask: [...WRITE_GLOBS],
    },
  },
  {
    id: 'discord',
    name: 'Discord',
    description: 'Read channels and threads, search, and post as your bot.',
    usage: 'Reading channels and threads, searching messages — posting as your bot asks first.',
    category: 'communication',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/discord.svg',
    homepage: 'https://discord.com',
    account: 'discord',
    // Community server (cappyeo/discord-mcp, Apache-2.0), pinned. Discord has no official
    // MCP server. `progressive` exposes a search tool plus read / write / destructive
    // dispatchers instead of ~220 tools — and their names map straight onto free / ask.
    // MCP_WRITE_MODE stays at its default (allow): Yuri's own approval guards writes.
    transport: {
      type: 'local-mcp',
      command: 'npx',
      args: ['--yes', '@discord-mcp/cli@0.32.0', 'serve'],
      env: { DISCORD_TOKEN: 'Bot {{token}}', MCP_TOOL_SURFACE: 'progressive' },
    },
    // The header is unused by a local server; the token reaches it via DISCORD_TOKEN.
    auth: { kind: 'token', header: 'Authorization' },
    setup: {
      steps: [
        'Open discord.com/developers/applications → New Application, give it a name (e.g. "Yuri").',
        'Under Bot: click Reset Token and copy it; turn on "Message Content Intent" so Yuri can read message text.',
        'Under OAuth2 → URL Generator: tick the "bot" scope and the permissions View Channels, Send Messages and Read Message History; open the generated link and add the bot to your server.',
        'Paste the bot token below. Yuri only sees the servers and channels the bot was added to.',
      ],
      fields: [{ key: 'token', label: 'Bot token', secret: true }],
      installHint: 'Needs Node.js 22.12 or newer: brew install node',
    },
    toolPolicy: {
      free: ['mcp_tools_search', 'mcp_tools_read'],
      ask: ['mcp_tools_write', 'mcp_tools_destructive', 'build_discord_server'],
    },
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    description: 'Read and search your chats, and send messages from your own account.',
    usage: 'Reading and searching your chats, catching up on a conversation — sending a message asks first.',
    category: 'communication',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/whatsapp.svg',
    homepage: 'https://www.whatsapp.com',
    account: 'whatsapp',
    // Community server (Sealjay/mcp-whatsapp v0.6.0, MIT, Go) on whatsmeow. WhatsApp has no
    // official personal-account API; this links as a device. It keeps its session and message
    // cache in ./store, so the hub runs it in a per-account state dir.
    transport: {
      type: 'local-http',
      command: 'whatsapp-mcp',
      args: ['serve'],
      env: { WHATSAPP_MCP_ADDR: '127.0.0.1:8765' },
      port: 8765,
      path: '/mcp',
    },
    auth: { kind: 'none' },
    setup: {
      steps: [
        "Heads up: this uses WhatsApp's unofficial linked-device protocol (the same one WhatsApp Web uses). That is against Meta's terms, so there is a small risk your number gets restricted. Messages are cached on this Mac only.",
        'Install the server: brew install go, then go install github.com/sealjay/mcp-whatsapp/cmd/whatsapp-mcp@v0.6.0',
        'Click Connect. A pairing page opens: in WhatsApp go to Settings → Linked Devices → Link a Device and scan the QR code (or use the phone-number code).',
        'About every 20 days WhatsApp asks you to link again: click Reconnect to reopen the pairing page.',
      ],
      fields: [],
      installHint: 'Install Go (brew install go), then: go install github.com/sealjay/mcp-whatsapp/cmd/whatsapp-mcp@v0.6.0',
      openAfterConnect: 'http://127.0.0.1:8765/pair',
    },
    toolPolicy: {
      free: [...READ_GLOBS, 'is_on_whatsapp', 'pairing_status', 'request_sync', 'download_media'],
      ask: [...WRITE_GLOBS, '*mark*', 'edit_*', 'leave_*', 'set_*', 'join_*', '*block*'],
    },
  },
  {
    id: 'telegram',
    name: 'Telegram',
    description: 'Read and send messages as your Telegram bot.',
    usage: 'Reading your bot\'s chats and recent messages — sending a message asks first.',
    category: 'communication',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/telegram.svg',
    homepage: 'https://telegram.org',
    account: 'telegram',
    // Community server (n24q02m/better-telegram-mcp, Apache-2.0), pinned. Bot mode is chosen
    // by TELEGRAM_BOT_TOKEN and uses the plain Bot API (no api_id/api_hash).
    transport: {
      type: 'local-mcp',
      command: 'uvx',
      args: ['--python', '3.13', '--from', 'better-telegram-mcp==4.22.0', 'better-telegram-mcp'],
      env: { TELEGRAM_BOT_TOKEN: '{{token}}' },
    },
    // The header is unused by a local server; the token reaches it via TELEGRAM_BOT_TOKEN.
    auth: { kind: 'token', header: 'Authorization' },
    setup: {
      steps: [
        'Open Telegram, message @BotFather and send /newbot. Pick a name and a username.',
        'Copy the bot token BotFather gives you and paste it below.',
        'A bot only sees chats where people messaged it first, and groups it was added to — not your own chats.',
      ],
      fields: [{ key: 'token', label: 'Bot token', secret: true }],
      installHint: 'Install uv: brew install uv',
    },
    // Its tools are action dispatchers (message, chat, media, …), so read vs write cannot be
    // told by name: only help and doctor run freely, everything else falls to the default ask.
    toolPolicy: { free: ['help', 'doctor'] },
  },
  {
    id: 'gmail',
    name: 'Gmail',
    description: 'Search, read, draft and send email.',
    usage: 'Unread or recent mail, finding messages from someone, reading a thread, drafting replies — sending asks first.',
    category: 'communication',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/gmail.svg',
    homepage: 'https://mail.google.com',
    account: 'google',
    transport: googleTransport(),
    auth: googleAuth([
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/gmail.send',
    ]),
    setup: googleSetup(),
    toolPolicy: { free: [...READ_GLOBS], ask: [...WRITE_GLOBS] },
    toolMatch: ['*gmail*'],
  },
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    description: 'View and manage calendar events.',
    usage: 'Today\'s or upcoming events, free time, who\'s in a meeting — creating or changing events asks first.',
    category: 'calendar',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/googlecalendar.svg',
    homepage: 'https://calendar.google.com',
    account: 'google',
    transport: googleTransport(),
    auth: googleAuth(['https://www.googleapis.com/auth/calendar']),
    setup: googleSetup(),
    toolPolicy: { free: [...READ_GLOBS], ask: [...WRITE_GLOBS] },
    toolMatch: ['*calendar*', '*event*', 'query_freebusy'],
  },
  {
    id: 'google-drive',
    name: 'Google Drive',
    description: 'Search, read and organise your Drive files.',
    usage: 'Finding and opening files and folders in Drive, what was recently edited — moving or sharing asks first.',
    category: 'docs-data',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/googledrive.svg',
    homepage: 'https://drive.google.com',
    account: 'google',
    transport: googleTransport(),
    auth: googleAuth(['https://www.googleapis.com/auth/drive']),
    setup: googleSetup(),
    toolPolicy: GOOGLE_FILE_POLICY,
    // import_to_google_doc/slides/sheets are Drive uploads, so Drive is listed before Docs.
    toolMatch: ['*drive*', 'import_to_google_*'],
  },
  {
    id: 'google-docs',
    name: 'Google Docs',
    description: 'Read, write and format documents.',
    usage: 'Reading a Google Doc, summarising it, finding text in it — editing or creating docs asks first.',
    category: 'docs-data',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/googledocs.svg',
    homepage: 'https://docs.google.com/document/',
    account: 'google',
    transport: googleTransport(),
    auth: googleAuth(['https://www.googleapis.com/auth/documents']),
    setup: googleSetup(),
    toolPolicy: GOOGLE_FILE_POLICY,
    toolMatch: ['*doc*', '*paragraph*', 'create_table_with_data', 'debug_table_structure'],
  },
  {
    id: 'google-sheets',
    name: 'Google Sheets',
    description: 'Read and edit spreadsheets.',
    usage: 'Reading spreadsheet cells and ranges, totals and lookups — editing or creating sheets asks first.',
    category: 'docs-data',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/googlesheets.svg',
    homepage: 'https://docs.google.com/spreadsheets/',
    account: 'google',
    transport: googleTransport(),
    auth: googleAuth(['https://www.googleapis.com/auth/spreadsheets']),
    setup: googleSetup(),
    toolPolicy: GOOGLE_FILE_POLICY,
    toolMatch: ['*sheet*', 'append_table_rows', 'manage_named_range', 'manage_conditional_formatting'],
  },
  {
    id: 'google-slides',
    name: 'Google Slides',
    description: 'Read and build presentations.',
    usage: 'Reading a presentation, what each slide says — editing or building slides asks first.',
    category: 'docs-data',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/googleslides.svg',
    homepage: 'https://docs.google.com/presentation/',
    account: 'google',
    transport: googleTransport(),
    auth: googleAuth(['https://www.googleapis.com/auth/presentations']),
    setup: googleSetup(),
    toolPolicy: GOOGLE_FILE_POLICY,
    toolMatch: ['*presentation*', '*slide*', 'get_page', 'get_page_thumbnail'],
  },
  {
    id: 'notion',
    name: 'Notion',
    description: 'Search and edit pages and databases.',
    usage: 'Searching and reading Notion pages and databases, finding notes — editing or creating pages asks first.',
    category: 'docs-data',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/notion.svg',
    homepage: 'https://www.notion.so',
    account: 'notion',
    transport: { type: 'remote-mcp', url: 'https://mcp.notion.com/mcp' },
    auth: { kind: 'mcp-oauth' },
    setup: { steps: ['No setup needed: sign-in happens automatically when you connect.'], fields: [] },
  },
  {
    id: 'linear',
    name: 'Linear',
    description: 'Issues, projects and cycles.',
    usage: 'Issues, projects and cycles, what\'s assigned to you or in progress — creating or changing issues asks first.',
    category: 'project-mgmt',
    logoUrl: 'https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/linear.svg',
    homepage: 'https://linear.app',
    account: 'linear',
    transport: { type: 'remote-mcp', url: 'https://mcp.linear.app/mcp' },
    auth: { kind: 'mcp-oauth' },
    setup: { steps: ['No setup needed: sign-in happens automatically when you connect.'], fields: [] },
  },
]
