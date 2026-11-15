import { useEffect, useState } from 'react'
import { advancedLabels, signInMode, type ConnectorViewUI, type ToolModeUI } from '../../stores/integrations'
import { Icon, Section } from '../ui'
import { ConnectorLogo, Overlay, STATUS } from './connector-ui'

const REDIRECT = '{{redirectUri}}'

/** The redirect URI, with a button that copies it — the one thing a setup step asks the user to paste elsewhere. */
function CopyUri({ uri }: { uri: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <span className="intg-uri">
      <code className="selectable">{uri}</code>
      <button
        type="button" className="iconbtn" title={copied ? 'Copied' : 'Copy'} aria-label="Copy redirect URI"
        onClick={() => { void navigator.clipboard.writeText(uri).then(() => setCopied(true), () => {}) }}
      >
        <Icon name={copied ? 'check' : 'copy'} size={13} />
      </button>
    </span>
  )
}

/** One setup step, with `{{redirectUri}}` replaced by the real URI and its copy button. */
function Step({ text, uri }: { text: string; uri: string }) {
  const parts = text.split(REDIRECT)
  return (
    <li>
      {parts.map((p, i) => (
        <span key={i}>
          {p}
          {i < parts.length - 1 && <CopyUri uri={uri} />}
        </span>
      ))}
    </li>
  )
}

/** Google's multicolour "G" — its sign-in branding guidelines require it on the button. */
function GoogleMark() {
  return (
    <svg className="intg-gmark" width="16" height="16" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  )
}

/**
 * One connector: what it is, how to set it up, its credentials, connect /
 * reconnect / disconnect, and a Free / Asks-first switch per tool.
 *
 * Secrets live only in this component's state while being typed, and are
 * cleared the moment they are sent — the daemon never sends them back, so the
 * fields are always empty when the panel opens.
 */
export default function ConnectorPanel({ c, onSend, onClose, onEdit }: {
  c: ConnectorViewUI
  onSend: (msg: Record<string, unknown>) => void
  onClose: () => void
  /** Opens the edit form; custom connectors only. */
  onEdit?: () => void
}) {
  const m = c.manifest
  const id = m.id
  const st = STATUS[c.status]
  const fields = m.setup?.fields ?? []
  const steps = m.setup?.steps ?? []
  const [values, setValues] = useState<Record<string, string>>({})

  const connecting = c.status === 'connecting'
  const setUp = c.status !== 'disconnected'
  const mode = signInMode(c)
  const typedAny = fields.some((f) => values[f.key]?.trim())

  const connect = () => {
    // Only what was typed: an empty field keeps what the daemon already holds.
    const sent: Record<string, string> = {}
    for (const f of fields) {
      const v = values[f.key]?.trim()
      if (v) sent[f.key] = v
    }
    onSend({ type: 'connector_connect', id, fields: sent })
    setValues({})
  }

  const setMode = (tool: string, next: ToolModeUI) => onSend({ type: 'connector_tool_mode', id, tool, mode: next })

  const remove = () => {
    onSend({ type: 'connector_remove_custom', id })
    onClose()
  }

  // The setup steps and credential fields — the whole sign-in for most cards, and the
  // advanced "your own client" path when Yuri's built-in client is available.
  const setupBody = (
    <>
      {steps.length > 0 && (
        <ol className="intg-steps selectable">
          {steps.map((s, i) => <Step key={i} text={s} uri={c.redirectUri} />)}
        </ol>
      )}
      {fields.length > 0 && (
        <form
          className="intg-fields"
          autoComplete="off"
          // With the built-in sign-in, an empty submit would quietly use Yuri's client instead.
          onSubmit={(e) => { e.preventDefault(); if (!connecting && (mode.kind === 'fields' || typedAny)) connect() }}
        >
          {fields.map((f) => (
            <div className="field" key={f.key}>
              <label htmlFor={`conn-${id}-${f.key}`}>{f.label}</label>
              <input
                id={`conn-${id}-${f.key}`}
                type={f.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                value={values[f.key] ?? ''}
                placeholder={mode.kind === 'fields' && (c.status === 'connected' || c.status === 'needs_auth') ? 'Saved — leave empty to keep it' : undefined}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            </div>
          ))}
          {/* Lets Enter submit; the visible buttons are below. */}
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
      )}
    </>
  )

  const head = (
    <>
      <ConnectorLogo name={m.name} logo={c.logo} size={32} />
      <h2>{m.name}</h2>
    </>
  )

  return (
    <Overlay title={m.name} head={head} onClose={onClose}>
      <p className="intg-lede">{m.description}</p>

      {setUp && (
        <div className="intg-status">
          <span className={`pill ${st.tone}`}>
            {connecting ? <span className="spinner" aria-hidden="true" /> : <span className={`dotmark ${st.tone}`} aria-hidden="true" />}
            {st.label}
          </span>
          {c.label && <span className="muted-line">{c.label}</span>}
        </div>
      )}
      {c.status === 'error' && c.error && <div className="ferror selectable">{c.error}</div>}
      {c.status === 'needs_auth' && (
        <div className="fhint intg-note">Its sign-in has lapsed. Reconnect to sign in again.{c.error ? ` ${c.error}` : ''}</div>
      )}
      {c.status === 'not_installed' && (
        <div className="row intg-note" data-tone="warn">
          <div className="row-main">
            <div className="row-title">Something it needs isn't installed</div>
            <div className="row-sub">
              {m.setup?.installHint
                ?? (m.transport.type !== 'remote-mcp'
                  ? <>Yuri couldn't find <span className="mono">{m.transport.command}</span> on this Mac. Install it, then Connect again.</>
                  : 'Install what it needs, then Connect again.')}
            </div>
          </div>
        </div>
      )}
      {connecting && (
        <div className="fhint intg-note">Waiting for the sign-in to finish — it may have opened in your browser. A local server's first start can take a few minutes while it downloads its packages.</div>
      )}

      {mode.kind === 'fields' && (steps.length > 0 || fields.length > 0) && (
        <Section title="Setup">
          {setupBody}
        </Section>
      )}

      <div className="frow intg-actions">
        {connecting ? (
          <button type="button" className="btn primary" disabled>
            <span className="spinner" aria-hidden="true" /> Connecting…
          </button>
        ) : mode.kind === 'builtin' ? (
          // Yuri's built-in client: no fields — the daemon signs in with it.
          <button
            type="button" className="btn primary intg-google"
            onClick={() => { onSend({ type: 'connector_connect', id, fields: {} }); setValues({}) }}
          >
            {mode.provider === 'Google'
              ? <GoogleMark />
              : c.logo && <ConnectorLogo name={m.name} logo={c.logo} size={16} />} {mode.label}
          </button>
        ) : (
          <button type="button" className="btn primary" onClick={connect}>
            {setUp ? 'Reconnect' : 'Connect'}
          </button>
        )}
        {setUp && (
          <button type="button" className="btn" onClick={() => onSend({ type: 'connector_disconnect', id })}>
            Disconnect
          </button>
        )}
        {m.custom && onEdit && (
          <button type="button" className="btn" onClick={onEdit}>
            <Icon name="edit" /> Edit
          </button>
        )}
        {m.custom && (
          <button type="button" className="btn danger" onClick={remove}>
            <Icon name="trash" /> Remove
          </button>
        )}
      </div>

      {mode.kind === 'builtin' && (steps.length > 0 || fields.length > 0) && (
        <details className="intg-advanced">
          <summary>{advancedLabels(c, mode.provider).summary}</summary>
          <div className="intg-advanced-body">
            {setupBody}
            <div className="frow">
              <button type="button" className="btn" disabled={connecting || !typedAny} onClick={connect}>
                {advancedLabels(c, mode.provider).buttonLabel}
              </button>
            </div>
          </div>
        </details>
      )}

      {c.tools.length > 0 && (
        <Section
          title="Tools"
          count={`${c.tools.length}`}
          note="Free tools run when asked. Asks-first tools wait for your click on screen — never a spoken yes."
        >
          <div className="rows">
            {c.tools.map((t) => (
              <div key={t.tool} className="row tight intg-tool">
                <div className="row-main">
                  <span className="row-title mono">{t.tool}</span>
                  {t.description && <span className="row-sub">{t.description}</span>}
                </div>
                <div className="seg" role="group" aria-label={`${t.tool} permission`}>
                  <button type="button" aria-pressed={t.mode === 'free'} onClick={() => setMode(t.tool, 'free')}>Free</button>
                  <button type="button" aria-pressed={t.mode === 'ask'} onClick={() => setMode(t.tool, 'ask')}>Asks first</button>
                </div>
              </div>
            ))}
          </div>
        </Section>
      )}
    </Overlay>
  )
}
