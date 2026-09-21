import { useEffect, useState } from 'react'
import { useModelsStore, type ModelsConfig } from '../../stores/models'
import { useUsageStore } from '../../stores/usage'
import { Icon, Section } from '../ui'

const PROVIDERS: Array<{ id: ModelsConfig['provider']; label: string; note: string }> = [
  { id: 'gemini', label: 'Gemini (direct)', note: 'Google free tier — about 20 requests a day per model.' },
  { id: 'omniroute', label: 'OmniRoute', note: 'Local gateway to free Groq/NVIDIA models, multi-account.' },
]

interface ModelsViewProps {
  /** Persist a new selection (sends update_models to the daemon). */
  onUpdate: (config: ModelsConfig) => void
  /** Ask the daemon for the live per-provider model list. */
  onRequestAvailable: () => void
  /** Add a Gemini account key to the rotation pool. */
  onAddKey: (key: string) => void
  /** Remove a Gemini account key from the pool by its index. */
  onRemoveKey: (index: number) => void
}

/**
 * Which brain does the thinking, and which accounts pay for it. Every change
 * saves straight to ~/.yuri/config.json, so there is no Save button.
 */
export default function ModelsView({
  onUpdate, onRequestAvailable, onAddKey, onRemoveKey,
}: ModelsViewProps) {
  const config = useModelsStore((s) => s.config)
  const available = useModelsStore((s) => s.available)
  const geminiKeys = useUsageStore((s) => s.snapshot?.geminiKeys) ?? []
  const [newKey, setNewKey] = useState('')

  // Refresh the available-model list when the view mounts. Deliberately not
  // keyed on onRequestAvailable — it is a fresh closure each render, and
  // depending on it would re-fire on the daemon's own reply and loop.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { onRequestAvailable() }, [])

  const provider = config?.provider ?? 'gemini'
  const primaryModel = config?.primaryModel ?? ''
  const list = provider === 'omniroute' ? available.omniroute : available.gemini

  const changeProvider = (p: ModelsConfig['provider']) => {
    if (p === provider) return
    // Keep the current model if it is valid for the new provider, else take the
    // first one it offers.
    const next = p === 'omniroute' ? available.omniroute : available.gemini
    onUpdate({ provider: p, primaryModel: next.includes(primaryModel) ? primaryModel : (next[0] ?? primaryModel) })
  }

  const addKey = () => {
    const k = newKey.trim()
    if (!k) return
    onAddKey(k)
    setNewKey('')
  }

  return (
    <>
      <h2 className="viewtitle">Models</h2>
      <p className="viewsub">
        Saved instantly to <code>~/.yuri/config.json</code> — there is nothing to confirm.
      </p>

      <Section title="Provider">
        <div className="rows">
          {PROVIDERS.map((p) => (
            <button
              key={p.id}
              type="button"
              className="row"
              data-tone={p.id === provider ? 'acc' : undefined}
              aria-pressed={p.id === provider}
              onClick={() => changeProvider(p.id)}
              style={{ textAlign: 'left', font: 'inherit', color: 'inherit', width: '100%' }}
            >
              <span className="row-main">
                <span className="row-title" style={{ color: p.id === provider ? 'var(--acc)' : undefined }}>
                  {p.label}
                </span>
                <span className="row-sub">{p.note}</span>
              </span>
              {p.id === provider && <Icon name="check" style={{ color: 'var(--acc)', flex: '0 0 auto' }} />}
            </button>
          ))}
        </div>
      </Section>

      <Section title="Primary model" note="Used for reasoning, memory extraction and person profiles.">
        <div className="selwrap">
          <select
            value={primaryModel}
            onChange={(e) => e.target.value !== primaryModel && onUpdate({ provider, primaryModel: e.target.value })}
            aria-label="Primary model"
          >
            {/* Keep the current value selectable even before the live list loads. */}
            {primaryModel && !list.includes(primaryModel) && <option value={primaryModel}>{primaryModel}</option>}
            {list.length === 0 && !primaryModel && <option value="">Loading…</option>}
            {list.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>

        <div className="row" style={{ marginTop: 10, flexDirection: 'column', gap: 3 }}>
          <span className="row-sub" style={{ marginTop: 0 }}>
            Reasoning, memory, profiles → <b style={{ color: 'var(--acc)' }}>{provider} / {primaryModel || '—'}</b>
          </span>
          <span className="row-sub" style={{ marginTop: 0 }}>
            Wake-word + classifier → Gemini key pool (rotates by quota)
          </span>
          <span className="row-sub" style={{ marginTop: 0 }}>
            Voice (Live) + embeddings → Gemini key pool, separate buckets
          </span>
        </div>
      </Section>

      <Section
        title="Gemini accounts"
        count={`${geminiKeys.length} · quota × ${geminiKeys.length || 1}`}
        note="Each added account multiplies the free-tier daily quota. OmniRoute is the final fallback."
      >
        {geminiKeys.length > 0 && (
          <div className="rows" style={{ marginBottom: 10 }}>
            {geminiKeys.map((k) => {
              const cooling = k.coolingModels.length > 0
              return (
                <div key={k.index} className="row tight" data-tone={cooling ? 'warn' : 'good'}>
                  <div className="row-main">
                    <div className="row-title mono">
                      <span className={`dotmark ${cooling ? 'warn' : 'good'}`} aria-hidden="true" />
                      {' '}{k.masked}
                      {k.primary && <span className="pill" style={{ marginLeft: 6 }}>primary</span>}
                    </div>
                    {cooling && (
                      <div className="row-sub">Cooling down: {k.coolingModels.join(', ')}</div>
                    )}
                  </div>
                  {/* The primary key comes from .env / config and is not removable
                      here — removing it would leave her with no way to connect. */}
                  {!k.primary && (
                    <button
                      type="button" className="iconbtn danger" onClick={() => onRemoveKey(k.index)}
                      aria-label={`Remove key ${k.masked}`} title="Remove this key"
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}

        <div className="field">
          <label htmlFor="gem-key">Add another key</label>
          <input
            id="gem-key"
            type="password"
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addKey() } }}
            placeholder="AIza…"
            autoComplete="off"
          />
          <span className="fhint">Stored in ~/.yuri/config.json on this machine only.</span>
        </div>
        <div className="frow" style={{ marginTop: 0 }}>
          <button type="button" className="btn primary" onClick={addKey} disabled={!newKey.trim()}>
            <Icon name="plus" /> Add account
          </button>
        </div>
      </Section>
    </>
  )
}
