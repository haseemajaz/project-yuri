import { useEffect, useState } from 'react'
import {
  CATEGORIES, CATEGORY_LABELS, EMPTY_FORM, credentialsChanged, formFromManifest, manifestFromForm, useIntegrationsStore,
  type AuthKind, type CategoryUI, type ConnectorViewUI, type CustomForm,
} from '../../stores/integrations'
import { Icon } from '../ui'
import { Overlay } from './connector-ui'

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

/**
 * Add a custom connector — any MCP server Yuri can reach, saved as a manifest — or, given
 * `editing`, change one already added (same id). The daemon validates it (the same checks a
 * hand-written manifest gets) and answers with `connector_custom_result`; its errors are
 * shown here verbatim. No secret is asked for here — those are typed in the connector's
 * panel — and saved header/env values are never sent back to fill it in: they show as
 * empty, and an empty one keeps what was saved.
 */
export default function AddConnectorForm({ editing, onSend, onClose, onAdded }: {
  /** The custom connector being edited; absent to add a new one. */
  editing?: ConnectorViewUI
  onSend: (msg: Record<string, unknown>) => void
  onClose: () => void
  /** Called with the id once the daemon accepts it. */
  onAdded: (id: string) => void
}) {
  const result = useIntegrationsStore((s) => s.customResult)
  const setResult = useIntegrationsStore((s) => s.setCustomResult)

  const orig = editing?.manifest
  const [f, setF] = useState<CustomForm>(() => (orig ? formFromManifest(orig) : EMPTY_FORM))
  const set = <K extends keyof CustomForm>(k: K) => (v: CustomForm[K]) => setF((prev) => ({ ...prev, [k]: v }))
  const [formError, setFormError] = useState<string | null>(null)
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

  const submit = () => {
    const built = manifestFromForm(f, orig)
    if (!built.ok) {
      setFormError(built.error)
      return
    }
    setFormError(null)
    setResult(null)
    setPending(built.manifest.id)
    onSend(orig
      ? { type: 'connector_update_custom', id: orig.id, manifest: built.manifest }
      : { type: 'connector_add_custom', manifest: built.manifest })
  }

  // Saving a new server or sign-in drops the saved one (the daemon never sends it elsewhere).
  const signsOut = editing !== undefined && orig !== undefined && editing.status !== 'disconnected' &&
    f.auth !== 'none' && credentialsChanged(f, orig)
  const title = orig ? `Edit ${orig.name}` : 'Add custom connector'
  const errors = !pending && result && !result.ok ? (result.errors ?? [orig ? 'The connector could not be saved.' : 'The connector could not be added.']) : null

  return (
    <Overlay title={title} head={<h2>{title}</h2>} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (!pending) submit() }} autoComplete="off">
        <div className="fgrid">
          <div className="field">
            <label htmlFor="cc-name">Name</label>
            <input id="cc-name" type="text" value={f.name} onChange={(e) => set('name')(e.target.value)} placeholder="Acme CRM" />
          </div>
          <div className="field">
            <label htmlFor="cc-id">Id</label>
            <input
              id="cc-id" type="text" className="mono" spellCheck={false} value={f.id} placeholder="acme-crm"
              readOnly={orig !== undefined}
              onChange={(e) => set('id')(e.target.value.toLowerCase())}
            />
            <span className="fhint">{orig ? "A connector's id can't be changed." : 'Lowercase letters, digits and hyphens.'}</span>
          </div>
        </div>

        <div className="field">
          <label htmlFor="cc-desc">Description</label>
          <input id="cc-desc" type="text" value={f.description} onChange={(e) => set('description')(e.target.value)} placeholder="What Yuri can do with it, in a line." />
        </div>

        <div className="field">
          <label htmlFor="cc-cat">Category</label>
          <div className="selwrap">
            <select id="cc-cat" value={f.category} onChange={(e) => set('category')(e.target.value as CategoryUI)}>
              {CATEGORIES.map((k) => <option key={k} value={k}>{CATEGORY_LABELS[k]}</option>)}
            </select>
          </div>
        </div>

        <div className="fgrid">
          <div className="field">
            <label htmlFor="cc-logo">Logo URL (optional)</label>
            <input id="cc-logo" type="url" className="mono" spellCheck={false} value={f.logoUrl} onChange={(e) => set('logoUrl')(e.target.value)} placeholder="https://example.com/logo.svg" />
          </div>
          <div className="field">
            <label htmlFor="cc-home">Website (optional)</label>
            <input id="cc-home" type="url" className="mono" spellCheck={false} value={f.homepage} onChange={(e) => set('homepage')(e.target.value)} placeholder="https://example.com" />
            <span className="fhint">https only. With no logo URL, its icon is used.</span>
          </div>
        </div>

        <div className="field">
          <span className="flabel">Server</span>
          <div className="seg" role="group" aria-label="Server">
            <button type="button" aria-pressed={f.transport === 'remote'} onClick={() => set('transport')('remote')}>Remote MCP URL</button>
            <button type="button" aria-pressed={f.transport === 'local'} onClick={() => set('transport')('local')}>Local command</button>
          </div>
        </div>
        {f.transport === 'remote' ? (
          <>
            <div className="field">
              <label htmlFor="cc-url">MCP URL</label>
              <input id="cc-url" type="url" className="mono" spellCheck={false} value={f.url} onChange={(e) => set('url')(e.target.value)} placeholder="https://mcp.example.com/mcp" />
            </div>
            <div className="field">
              <label htmlFor="cc-headers">Headers (optional)</label>
              <textarea
                id="cc-headers" className="mono" spellCheck={false} rows={2} value={f.headersText}
                onChange={(e) => set('headersText')(e.target.value)} placeholder="X-Team: blue"
              />
              <span className="fhint">
                One Name: value per line, sent on every request. Not for the sign-in — the token goes in the
                connector&apos;s panel.{orig && ' Saved values are hidden: a line left as "Name:" keeps its value.'}
              </span>
            </div>
          </>
        ) : (
          <div className="fgrid">
            <div className="field">
              <label htmlFor="cc-cmd">Command</label>
              <input id="cc-cmd" type="text" className="mono" spellCheck={false} value={f.command} onChange={(e) => set('command')(e.target.value)} placeholder="npx" />
            </div>
            <div className="field">
              <label htmlFor="cc-args">Arguments</label>
              <input id="cc-args" type="text" className="mono" spellCheck={false} value={f.args} onChange={(e) => set('args')(e.target.value)} placeholder="-y @acme/mcp-server" />
              <span className="fhint">Separated by spaces; quote one that contains a space.</span>
            </div>
          </div>
        )}
        {f.transport === 'local' && (
          <div className="field">
            <label htmlFor="cc-env">Environment</label>
            <textarea
              id="cc-env" className="mono" spellCheck={false} rows={3} value={f.envText}
              onChange={(e) => set('envText')(e.target.value)} placeholder={'ACME_TOKEN={{token}}'}
            />
            <span className="fhint">
              One KEY=value per line. The server gets only these and a few basics (PATH, HOME, proxies),
              not Yuri&apos;s own environment. To pass the sign-in, use {'{{token}}'}, {'{{accessToken}}'},
              {' {{clientId}}'} or {'{{clientSecret}}'} — filled in when the server starts (an access token
              is not refreshed until you reconnect). Secrets go here, never in the arguments.
              {orig && ' Saved values are hidden: a line left as KEY= keeps its value.'}
            </span>
          </div>
        )}

        <div className="field">
          <span className="flabel">Sign-in</span>
          <div className="seg" role="group" aria-label="Sign-in">
            {(Object.keys(AUTH_LABELS) as AuthKind[]).map((k) => (
              <button key={k} type="button" aria-pressed={f.auth === k} onClick={() => set('auth')(k)}>{AUTH_LABELS[k]}</button>
            ))}
          </div>
          <span className="fhint">{AUTH_HINTS[f.auth]}</span>
        </div>
        {f.auth === 'token' && (
          <div className="fgrid">
            <div className="field">
              <label htmlFor="cc-header">Header name</label>
              <input id="cc-header" type="text" className="mono" spellCheck={false} value={f.header} onChange={(e) => set('header')(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="cc-prefix">Value prefix</label>
              <input id="cc-prefix" type="text" className="mono" spellCheck={false} value={f.prefix} onChange={(e) => set('prefix')(e.target.value)} placeholder="(none)" />
            </div>
          </div>
        )}
        {f.auth === 'oauth-client' && (
          <>
            <div className="fgrid">
              <div className="field">
                <label htmlFor="cc-authz">Authorize URL</label>
                <input id="cc-authz" type="url" className="mono" spellCheck={false} value={f.authorizeUrl} onChange={(e) => set('authorizeUrl')(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="cc-token">Token URL</label>
                <input id="cc-token" type="url" className="mono" spellCheck={false} value={f.tokenUrl} onChange={(e) => set('tokenUrl')(e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="cc-scopes">Scopes</label>
              <input id="cc-scopes" type="text" className="mono" spellCheck={false} value={f.scopes} onChange={(e) => set('scopes')(e.target.value)} placeholder="read write" />
              <span className="fhint">Separated by spaces or commas.</span>
            </div>
          </>
        )}

        {formError && <div className="ferror">{formError}</div>}
        {signsOut && (
          <div className="fhint intg-note">
            Changing the server or sign-in signs it out, so its saved sign-in never reaches the new one — connect it
            again from its panel.
          </div>
        )}
        {errors && (
          <ul className="ferror intg-errors selectable">
            {errors.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        )}

        <div className="frow">
          <button type="submit" className="btn primary" disabled={pending !== null}>
            {pending
              ? <><span className="spinner" aria-hidden="true" /> {orig ? 'Saving…' : 'Adding…'}</>
              : orig ? <><Icon name="check" /> Save changes</> : <><Icon name="plus" /> Add connector</>}
          </button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Overlay>
  )
}
