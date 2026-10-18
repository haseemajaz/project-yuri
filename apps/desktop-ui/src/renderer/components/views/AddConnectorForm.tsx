import { useEffect, useState } from 'react'
import {
  CATEGORIES, CATEGORY_LABELS, parseEnvLines, useIntegrationsStore,
  type AuthSpecUI, type CategoryUI, type ConnectorManifestUI, type SetupFieldUI,
} from '../../stores/integrations'
import { Icon } from '../ui'
import { Overlay } from './connector-ui'

type TransportKind = 'remote' | 'local'
type AuthKind = AuthSpecUI['kind']

const AUTH_LABELS: Record<AuthKind, string> = {
  none: 'None',
  token: 'Token',
  'oauth-client': 'OAuth app',
  'mcp-oauth': 'MCP sign-in',
}

const AUTH_HINTS: Record<AuthKind, string> = {
  none: 'The server needs no credentials.',
  token: 'A token you paste when you connect, sent in a header on every request.',
  'oauth-client': 'An OAuth app you register with the service; you paste its Client ID and Secret when you connect.',
  'mcp-oauth': 'The MCP server runs its own sign-in — nothing to set up.',
}

/** Space-separated, with "double quotes" keeping an argument that contains spaces together. */
function splitArgs(raw: string): string[] {
  return (raw.match(/"[^"]*"|\S+/g) ?? []).map((a) => a.replace(/^"(.*)"$/, '$1'))
}

const splitList = (raw: string) => raw.split(/[\s,]+/).filter(Boolean)

/** What the user fills in at connect time, and the steps that tell them how — derived from the auth kind. */
function setupFor(kind: AuthKind): { steps: string[]; fields: SetupFieldUI[] } {
  switch (kind) {
    case 'token':
      return { steps: ['Create an access token for this service and paste it below.'], fields: [{ key: 'token', label: 'Token', secret: true }] }
    case 'oauth-client':
      return {
        steps: [
          'Register an OAuth app with the service and add {{redirectUri}} as its redirect URL.',
          'Paste its Client ID and Client Secret below.',
        ],
        fields: [{ key: 'clientId', label: 'Client ID' }, { key: 'clientSecret', label: 'Client Secret', secret: true }],
      }
    case 'mcp-oauth':
      return { steps: ['No setup needed: sign-in happens automatically when you connect.'], fields: [] }
    case 'none':
      return { steps: [], fields: [] }
  }
}

/**
 * Add a custom connector: any MCP server Yuri can reach, saved as a manifest.
 * The daemon validates it (the same checks a hand-written manifest gets) and
 * answers with `connector_custom_result`; its errors are shown here verbatim.
 * No secret is asked for here — those are typed in the connector's panel.
 */
export default function AddConnectorForm({ onSend, onClose, onAdded }: {
  onSend: (msg: Record<string, unknown>) => void
  onClose: () => void
  /** Called with the new id once the daemon accepts it. */
  onAdded: (id: string) => void
}) {
  const result = useIntegrationsStore((s) => s.customResult)
  const setResult = useIntegrationsStore((s) => s.setCustomResult)

  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [category, setCategory] = useState<CategoryUI>('other')
  const [logoUrl, setLogoUrl] = useState('')
  const [homepage, setHomepage] = useState('')
  const [transport, setTransport] = useState<TransportKind>('remote')
  const [url, setUrl] = useState('')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [envText, setEnvText] = useState('')
  const [envError, setEnvError] = useState<string | null>(null)
  const [auth, setAuth] = useState<AuthKind>('none')
  const [header, setHeader] = useState('Authorization')
  const [prefix, setPrefix] = useState('Bearer ')
  const [authorizeUrl, setAuthorizeUrl] = useState('')
  const [tokenUrl, setTokenUrl] = useState('')
  const [scopes, setScopes] = useState('')
  const [pending, setPending] = useState<string | null>(null)

  // A stale answer from an earlier attempt must not close or mark this one.
  useEffect(() => { setResult(null) }, [setResult])

  useEffect(() => {
    if (!pending || !result) return
    if (result.ok) {
      setResult(null)
      onAdded(pending)
    }
    setPending(null)
  }, [result, pending, onAdded, setResult])

  const buildAuth = (): AuthSpecUI => {
    switch (auth) {
      case 'token':
        return { kind: 'token', header: header.trim(), ...(prefix ? { prefix } : {}) }
      case 'oauth-client':
        return { kind: 'oauth-client', authorizeUrl: authorizeUrl.trim(), tokenUrl: tokenUrl.trim(), scopes: splitList(scopes) }
      default:
        return { kind: auth }
    }
  }

  const submit = () => {
    const slug = id.trim()
    const parsedEnv = parseEnvLines(envText)
    if (transport === 'local' && parsedEnv.invalid.length) {
      setEnvError(`Not KEY=value: ${parsedEnv.invalid.join(', ')}`)
      return
    }
    setEnvError(null)
    const hasEnv = Object.keys(parsedEnv.env).length > 0
    // No `account`: the daemon defaults it to the id, so an empty id is reported once, not twice.
    const manifest: Omit<ConnectorManifestUI, 'account'> = {
      id: slug,
      name: name.trim(),
      description: description.trim(),
      category,
      ...(logoUrl.trim() ? { logoUrl: logoUrl.trim() } : {}),
      ...(homepage.trim() ? { homepage: homepage.trim() } : {}),
      transport: transport === 'remote'
        ? { type: 'remote-mcp', url: url.trim() }
        : { type: 'local-mcp', command: command.trim(), args: splitArgs(args), ...(hasEnv ? { env: parsedEnv.env } : {}) },
      auth: buildAuth(),
      setup: setupFor(auth),
    }
    setResult(null)
    setPending(slug)
    onSend({ type: 'connector_add_custom', manifest })
  }

  const errors = !pending && result && !result.ok ? (result.errors ?? ['The connector could not be added.']) : null

  return (
    <Overlay title="Add custom connector" head={<h2>Add custom connector</h2>} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (!pending) submit() }} autoComplete="off">
        <div className="fgrid">
          <div className="field">
            <label htmlFor="cc-name">Name</label>
            <input id="cc-name" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme CRM" />
          </div>
          <div className="field">
            <label htmlFor="cc-id">Id</label>
            <input
              id="cc-id" type="text" className="mono" spellCheck={false} value={id} placeholder="acme-crm"
              onChange={(e) => setId(e.target.value.toLowerCase())}
            />
            <span className="fhint">Lowercase letters, digits and hyphens.</span>
          </div>
        </div>

        <div className="field">
          <label htmlFor="cc-desc">Description</label>
          <input id="cc-desc" type="text" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What Yuri can do with it, in a line." />
        </div>

        <div className="field">
          <label htmlFor="cc-cat">Category</label>
          <div className="selwrap">
            <select id="cc-cat" value={category} onChange={(e) => setCategory(e.target.value as CategoryUI)}>
              {CATEGORIES.map((k) => <option key={k} value={k}>{CATEGORY_LABELS[k]}</option>)}
            </select>
          </div>
        </div>

        <div className="fgrid">
          <div className="field">
            <label htmlFor="cc-logo">Logo URL (optional)</label>
            <input id="cc-logo" type="url" className="mono" spellCheck={false} value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} placeholder="https://example.com/logo.svg" />
          </div>
          <div className="field">
            <label htmlFor="cc-home">Website (optional)</label>
            <input id="cc-home" type="url" className="mono" spellCheck={false} value={homepage} onChange={(e) => setHomepage(e.target.value)} placeholder="https://example.com" />
            <span className="fhint">https only. With no logo URL, its icon is used.</span>
          </div>
        </div>

        <div className="field">
          <span className="flabel">Server</span>
          <div className="seg" role="group" aria-label="Server">
            <button type="button" aria-pressed={transport === 'remote'} onClick={() => setTransport('remote')}>Remote MCP URL</button>
            <button type="button" aria-pressed={transport === 'local'} onClick={() => setTransport('local')}>Local command</button>
          </div>
        </div>
        {transport === 'remote' ? (
          <div className="field">
            <label htmlFor="cc-url">MCP URL</label>
            <input id="cc-url" type="url" className="mono" spellCheck={false} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" />
          </div>
        ) : (
          <div className="fgrid">
            <div className="field">
              <label htmlFor="cc-cmd">Command</label>
              <input id="cc-cmd" type="text" className="mono" spellCheck={false} value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx" />
            </div>
            <div className="field">
              <label htmlFor="cc-args">Arguments</label>
              <input id="cc-args" type="text" className="mono" spellCheck={false} value={args} onChange={(e) => setArgs(e.target.value)} placeholder="-y @acme/mcp-server" />
              <span className="fhint">Separated by spaces; quote one that contains a space.</span>
            </div>
          </div>
        )}
        {transport === 'local' && (
          <div className="field">
            <label htmlFor="cc-env">Environment</label>
            <textarea
              id="cc-env" className="mono" spellCheck={false} rows={3} value={envText}
              onChange={(e) => setEnvText(e.target.value)} placeholder={'ACME_TOKEN={{token}}'}
            />
            <span className="fhint">
              One KEY=value per line. The server gets only these and a few basics (PATH, HOME, proxies),
              not Yuri&apos;s own environment. To pass the sign-in, use {'{{token}}'}, {'{{accessToken}}'},
              {' {{clientId}}'} or {'{{clientSecret}}'} — filled in when the server starts (an access token
              is not refreshed until you reconnect). Secrets go here, never in the arguments.
            </span>
            {envError && <span className="ferror">{envError}</span>}
          </div>
        )}

        <div className="field">
          <span className="flabel">Sign-in</span>
          <div className="seg" role="group" aria-label="Sign-in">
            {(Object.keys(AUTH_LABELS) as AuthKind[]).map((k) => (
              <button key={k} type="button" aria-pressed={auth === k} onClick={() => setAuth(k)}>{AUTH_LABELS[k]}</button>
            ))}
          </div>
          <span className="fhint">{AUTH_HINTS[auth]}</span>
        </div>
        {auth === 'token' && (
          <div className="fgrid">
            <div className="field">
              <label htmlFor="cc-header">Header name</label>
              <input id="cc-header" type="text" className="mono" spellCheck={false} value={header} onChange={(e) => setHeader(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="cc-prefix">Value prefix</label>
              <input id="cc-prefix" type="text" className="mono" spellCheck={false} value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="(none)" />
            </div>
          </div>
        )}
        {auth === 'oauth-client' && (
          <>
            <div className="fgrid">
              <div className="field">
                <label htmlFor="cc-authz">Authorize URL</label>
                <input id="cc-authz" type="url" className="mono" spellCheck={false} value={authorizeUrl} onChange={(e) => setAuthorizeUrl(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="cc-token">Token URL</label>
                <input id="cc-token" type="url" className="mono" spellCheck={false} value={tokenUrl} onChange={(e) => setTokenUrl(e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="cc-scopes">Scopes</label>
              <input id="cc-scopes" type="text" className="mono" spellCheck={false} value={scopes} onChange={(e) => setScopes(e.target.value)} placeholder="read write" />
              <span className="fhint">Separated by spaces or commas.</span>
            </div>
          </>
        )}

        {errors && (
          <ul className="ferror intg-errors selectable">
            {errors.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        )}

        <div className="frow">
          <button type="submit" className="btn primary" disabled={pending !== null}>
            {pending ? <><span className="spinner" aria-hidden="true" /> Adding…</> : <><Icon name="plus" /> Add connector</>}
          </button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Overlay>
  )
}
