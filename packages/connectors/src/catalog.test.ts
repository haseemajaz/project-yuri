import { describe, it, expect } from 'vitest'
import { BUILTIN_CONNECTORS } from './catalog.js'
import { validateManifest } from './manifest.js'
import { classifyTool } from './policy.js'
import { renderLaunch } from './oauth.js'

describe('BUILTIN_CONNECTORS', () => {
  it('every built-in has a usage hint of at most 160 chars', () => {
    for (const m of BUILTIN_CONNECTORS) {
      expect(m.usage, m.id).toBeTruthy()
      expect(m.usage!.trim().length, m.id).toBeGreaterThan(0)
      expect(m.usage!.length, m.id).toBeLessThanOrEqual(160)
    }
  })

  it('every built-in passes validateManifest', () => {
    for (const m of BUILTIN_CONNECTORS) {
      const r = validateManifest(m)
      expect(r.ok, `${m.id}: ${r.ok ? '' : r.errors.join('; ')}`).toBe(true)
    }
  })

  it('has the exact logo sources and homepages', () => {
    const icon = (slug: string) => `https://cdn.jsdelivr.net/npm/simple-icons@16.33.0/icons/${slug}.svg`
    const got = Object.fromEntries(BUILTIN_CONNECTORS.map((m) => [m.id, { logoUrl: m.logoUrl, homepage: m.homepage }]))
    expect(got).toEqual({
      github: { logoUrl: icon('github'), homepage: 'https://github.com' },
      slack: { logoUrl: undefined, homepage: 'https://slack.com' },
      gmail: { logoUrl: icon('gmail'), homepage: 'https://mail.google.com' },
      'google-calendar': { logoUrl: icon('googlecalendar'), homepage: 'https://calendar.google.com' },
      'google-drive': { logoUrl: icon('googledrive'), homepage: 'https://drive.google.com' },
      'google-docs': { logoUrl: icon('googledocs'), homepage: 'https://docs.google.com/document/' },
      'google-sheets': { logoUrl: icon('googlesheets'), homepage: 'https://docs.google.com/spreadsheets/' },
      'google-slides': { logoUrl: icon('googleslides'), homepage: 'https://docs.google.com/presentation/' },
      discord: { logoUrl: icon('discord'), homepage: 'https://discord.com' },
      whatsapp: { logoUrl: icon('whatsapp'), homepage: 'https://www.whatsapp.com' },
      telegram: { logoUrl: icon('telegram'), homepage: 'https://telegram.org' },
      notion: { logoUrl: icon('notion'), homepage: 'https://www.notion.so' },
      linear: { logoUrl: icon('linear'), homepage: 'https://linear.app' },
    })
    for (const m of BUILTIN_CONNECTORS) expect('logo' in m).toBe(false)
  })

  it('ids are unique', () => {
    const ids = BUILTIN_CONNECTORS.map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('gmail, google-calendar and google-drive share account "google" and an identical transport', () => {
    const g = BUILTIN_CONNECTORS.find((m) => m.id === 'gmail')!
    for (const id of ['google-calendar', 'google-drive', 'google-docs', 'google-sheets', 'google-slides']) {
      const c = BUILTIN_CONNECTORS.find((m) => m.id === id)!
      expect(c.account).toBe('google')
      expect(c.transport).toEqual(g.transport)
    }
    expect(g.account).toBe('google')
  })

  it('the one google server loads gmail, calendar and drive tools', () => {
    const t = BUILTIN_CONNECTORS.find((m) => m.id === 'gmail')!.transport
    if (t.type !== 'local-http') throw new Error('expected local-http')
    expect(t.args).toEqual([
      'workspace-mcp==2.1.0', '--transport', 'streamable-http', '--tools', 'gmail', 'calendar', 'drive', 'docs', 'sheets', 'slides',
    ])
  })

  it('drive, docs, sheets and slides ask for their own scope, in the docs-data category', () => {
    const scopes: Record<string, string> = {
      'google-drive': 'https://www.googleapis.com/auth/drive',
      'google-docs': 'https://www.googleapis.com/auth/documents',
      'google-sheets': 'https://www.googleapis.com/auth/spreadsheets',
      'google-slides': 'https://www.googleapis.com/auth/presentations',
    }
    for (const [id, scope] of Object.entries(scopes)) {
      const d = BUILTIN_CONNECTORS.find((m) => m.id === id)!
      expect(d.category).toBe('docs-data')
      if (d.auth.kind !== 'oauth-client') throw new Error('expected oauth-client')
      expect(d.auth.scopes).toContain(scope)
    }
  })

  it('the google command pins workspace-mcp==2.1.0', () => {
    const g = BUILTIN_CONNECTORS.find((m) => m.id === 'gmail')!
    expect(g.transport.type).toBe('local-http')
    if (g.transport.type === 'local-http') {
      expect(g.transport.command).toBe('uvx')
      expect(g.transport.args[0]).toBe('workspace-mcp==2.1.0')
    }
  })

  const builtin = (id: string) => BUILTIN_CONNECTORS.find((m) => m.id === id)!
  const mode = (id: string, tool: string) => classifyTool({ tool, manifestPolicy: builtin(id).toolPolicy })

  it('gmail, calendar and slack let reads run and ask before writes', () => {
    expect(mode('gmail', 'search_gmail_messages')).toBe('free')
    expect(mode('gmail', 'get_gmail_message_content')).toBe('free')
    expect(mode('gmail', 'list_gmail_labels')).toBe('free')
    expect(mode('gmail', 'send_gmail_message')).toBe('ask')
    expect(mode('gmail', 'draft_gmail_message')).toBe('ask')
    expect(mode('gmail', 'get_gmail_draft')).toBe('ask') // ask beats free
    expect(mode('gmail', 'start_google_auth')).toBe('ask') // unknown → ask
    expect(mode('google-calendar', 'get_events')).toBe('free')
    expect(mode('google-calendar', 'list_calendars')).toBe('free')
    expect(mode('google-calendar', 'create_event')).toBe('ask')
    expect(mode('google-calendar', 'modify_event')).toBe('ask')
    expect(mode('google-calendar', 'delete_event')).toBe('ask')
    expect(mode('slack', 'slack_search_public')).toBe('free')
    expect(mode('slack', 'slack_read_channel')).toBe('free')
    expect(mode('slack', 'slack_send_message')).toBe('ask')
    expect(mode('slack', 'slack_send_message_draft')).toBe('ask')
    expect(mode('slack', 'slack_schedule_message')).toBe('ask')
  })

  it('drive lets reads run and asks before writes, copies, imports and sharing changes', () => {
    // Tool names from workspace-mcp 2.1.0 gdrive/drive_tools.py.
    for (const t of ['search_drive_files', 'get_drive_file_content', 'get_drive_file_download_url', 'list_drive_items',
      'get_drive_file_permissions', 'check_drive_file_public_access', 'get_drive_shareable_link']) {
      expect(mode('google-drive', t), t).toBe('free')
    }
    for (const t of ['create_drive_folder', 'create_drive_file', 'import_to_google_doc', 'import_to_google_slides',
      'import_to_google_sheets', 'update_drive_file', 'manage_drive_access', 'copy_drive_file', 'set_drive_file_permissions']) {
      expect(mode('google-drive', t), t).toBe('ask')
    }
  })

  it('docs, sheets and slides let reads run and ask before edits', () => {
    // Tool names from workspace-mcp 2.1.0 gdocs/, gsheets/, gslides/.
    const free: Array<[string, string]> = [
      ['google-docs', 'search_docs'], ['google-docs', 'get_doc_content'], ['google-docs', 'list_docs_in_folder'],
      ['google-docs', 'inspect_doc_structure'], ['google-docs', 'get_doc_as_markdown'],
      ['google-sheets', 'list_spreadsheets'], ['google-sheets', 'get_spreadsheet_info'], ['google-sheets', 'read_sheet_values'],
      ['google-sheets', 'list_sheet_tables'],
      ['google-slides', 'get_presentation'], ['google-slides', 'get_page'], ['google-slides', 'get_page_thumbnail'],
    ]
    const ask: Array<[string, string]> = [
      ['google-docs', 'create_doc'], ['google-docs', 'modify_doc_text'], ['google-docs', 'find_and_replace_doc'],
      ['google-docs', 'insert_doc_image'], ['google-docs', 'batch_update_doc'], ['google-docs', 'export_doc_to_pdf'],
      ['google-docs', 'update_paragraph_style'], ['google-docs', 'create_table_with_data'], ['google-docs', 'manage_doc_tab'],
      ['google-sheets', 'modify_sheet_values'], ['google-sheets', 'format_sheet_range'], ['google-sheets', 'create_spreadsheet'],
      ['google-sheets', 'append_table_rows'], ['google-sheets', 'resize_sheet_dimensions'], ['google-sheets', 'move_sheet_rows'],
      ['google-sheets', 'manage_named_range'],
      ['google-slides', 'create_presentation'], ['google-slides', 'batch_update_presentation'],
    ]
    for (const [id, t] of free) expect(mode(id, t), `${id} ${t}`).toBe('free')
    for (const [id, t] of ask) expect(mode(id, t), `${id} ${t}`).toBe('ask')
  })

  it('every google connector names the tools it owns on the shared server', () => {
    for (const id of ['gmail', 'google-calendar', 'google-drive', 'google-docs', 'google-sheets', 'google-slides']) {
      expect(builtin(id).toolMatch?.length, id).toBeGreaterThan(0)
    }
  })

  it('discord runs the pinned @discord-mcp/cli with its bot token only in env, on the compact tool surface', () => {
    const d = builtin('discord')
    expect(d.category).toBe('communication')
    expect(d.auth.kind).toBe('token')
    const t = d.transport
    if (t.type !== 'local-mcp') throw new Error('expected local-mcp')
    expect(t.command).toBe('npx')
    expect(t.args).toEqual(['--yes', '@discord-mcp/cli@0.32.0', 'serve'])
    expect(t.env).toEqual({ DISCORD_TOKEN: 'Bot {{token}}', MCP_TOOL_SURFACE: 'progressive' })
    expect(JSON.stringify(t.args)).not.toContain('{{token}}')
  })

  it('discord reads run, its write and destructive dispatchers ask', () => {
    expect(mode('discord', 'mcp_tools_search')).toBe('free')
    expect(mode('discord', 'mcp_tools_read')).toBe('free')
    expect(mode('discord', 'mcp_tools_write')).toBe('ask')
    expect(mode('discord', 'mcp_tools_destructive')).toBe('ask')
    expect(mode('discord', 'build_discord_server')).toBe('ask')
  })

  it('whatsapp runs the pinned community server locally on 8765, pairing opens after connect', () => {
    const w = builtin('whatsapp')
    expect(w.category).toBe('communication')
    expect(w.auth).toEqual({ kind: 'none' })
    expect(w.transport).toEqual({
      type: 'local-http', command: 'whatsapp-mcp', args: ['serve'],
      env: { WHATSAPP_MCP_ADDR: '127.0.0.1:8765' }, port: 8765, path: '/mcp',
    })
    expect(w.setup!.openAfterConnect).toBe('http://127.0.0.1:8765/pair')
    expect(w.setup!.fields).toEqual([])
    expect(w.setup!.steps.join(' ')).toContain("against Meta's terms")
    expect(w.setup!.installHint).toContain('go install github.com/sealjay/mcp-whatsapp/cmd/whatsapp-mcp@v0.6.0')
  })

  it('whatsapp reads run; sends, marks, edits, group and block changes ask', () => {
    for (const t of ['search_contacts', 'list_messages', 'list_chats', 'get_chat', 'get_message_context', 'get_status',
      'pairing_status', 'is_on_whatsapp', 'download_media']) {
      expect(mode('whatsapp', t), t).toBe('free')
    }
    for (const t of ['send_message', 'send_file', 'send_reply', 'send_reaction', 'mark_read', 'mark_chat_read', 'edit_message',
      'delete_message', 'create_group', 'leave_group', 'update_group_participants', 'set_group_name', 'join_group_with_link',
      'block_contact', 'unblock_contact', 'set_privacy_setting']) {
      expect(mode('whatsapp', t), t).toBe('ask')
    }
  })

  it('telegram runs the pinned better-telegram-mcp with the bot token only in env', () => {
    const t = builtin('telegram')
    expect(t.category).toBe('communication')
    expect(t.auth.kind).toBe('token')
    expect(t.transport).toEqual({
      type: 'local-mcp', command: 'uvx',
      args: ['--python', '3.13', '--from', 'better-telegram-mcp==4.22.0', 'better-telegram-mcp'],
      env: { TELEGRAM_BOT_TOKEN: '{{token}}' },
    })
    expect(JSON.stringify(t.transport.type === 'local-mcp' ? t.transport.args : [])).not.toContain('{{token}}')
    expect(t.setup!.fields).toEqual([{ key: 'token', label: 'Bot token', secret: true }])
    expect(t.setup!.installHint).toBe('Install uv: brew install uv')
  })

  it('telegram only lets help and doctor run; its action dispatchers ask', () => {
    for (const x of ['help', 'doctor']) expect(mode('telegram', x), x).toBe('free')
    for (const x of ['message', 'chat', 'media', 'contact', 'config', 'auth', 'login', 'logout', 'relay', 'config__open_relay']) {
      expect(mode('telegram', x), x).toBe('ask')
    }
  })

  it('github keeps relying on annotations', () => {
    expect(builtin('github').toolPolicy).toBeUndefined()
  })

  it('google setup has no redirect-URI step (Desktop clients have none); slack keeps it', () => {
    expect(builtin('gmail').setup!.steps.join(' ')).not.toContain('{{redirectUri}}')
    expect(builtin('slack').setup!.steps.join(' ')).toContain('{{redirectUri}}')
  })

  it('the google server binds loopback only', () => {
    // workspace-mcp defaults to 0.0.0.0 in OAuth mode (main.py resolve_bind_host_for_transport).
    const t = builtin('gmail').transport
    if (t.type !== 'local-http') throw new Error('expected local-http')
    expect(t.env?.WORKSPACE_MCP_HOST).toBe('127.0.0.1')
  })

  it('google env templates the client credentials, so the rendered env is unchanged in effect', () => {
    const t = builtin('gmail').transport
    if (t.type !== 'local-http') throw new Error('expected local-http')
    expect(renderLaunch(t, { clientId: 'cid', clientSecret: 'cs', accessToken: 'AT' }).env).toMatchObject({
      GOOGLE_OAUTH_CLIENT_ID: 'cid', GOOGLE_OAUTH_CLIENT_SECRET: 'cs',
    })
    expect(JSON.stringify(renderLaunch(t, { clientId: 'cid', accessToken: 'ACCESS-XYZ' }))).not.toContain('ACCESS-XYZ')
    expect(renderLaunch(t, { clientId: 'cid' }).env.GOOGLE_OAUTH_CLIENT_SECRET).toBeUndefined()
  })
  it('every google connector may use the built-in google client; slack uses its own, via localhost', () => {
    for (const id of ['gmail', 'google-calendar', 'google-drive', 'google-docs', 'google-sheets', 'google-slides']) {
      const a = builtin(id).auth
      if (a.kind !== 'oauth-client') throw new Error('expected oauth-client')
      expect(a.builtinClient, id).toBe('google')
      expect(a.redirectHost, id).toBeUndefined()
    }
    const slack = builtin('slack').auth
    if (slack.kind !== 'oauth-client') throw new Error('expected oauth-client')
    expect(slack.builtinClient).toBe('slack')
    expect(slack.redirectHost).toBe('localhost')
  })

  it('slack setup covers the own-app PKCE path', () => {
    const steps = builtin('slack').setup!.steps.join(' ')
    expect(steps).toContain('{{redirectUri}}')
    expect(steps).toContain('PKCE')
    expect(builtin('slack').setup!.fields.map((f) => f.key)).toEqual(['clientId', 'clientSecret'])
  })

  it('github signs in with its built-in OAuth app, with a pasted token as the fallback', () => {
    const gh = builtin('github')
    expect(gh.auth).toEqual({
      kind: 'oauth-client',
      authorizeUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      scopes: ['repo', 'read:org', 'read:user'],
      builtinClient: 'github',
      tokenFallback: { header: 'Authorization', prefix: 'Bearer ' },
    })
    expect(gh.setup!.fields).toEqual([{ key: 'token', label: 'Personal access token', secret: true }])
    expect(gh.setup!.steps.join(' ')).toContain('personal access token')
    expect(gh.transport).toEqual({ type: 'remote-mcp', url: 'https://api.githubcopilot.com/mcp/' })
  })
})
