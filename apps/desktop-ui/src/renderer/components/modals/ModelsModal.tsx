import { useEffect, useState } from 'react'
import { Plus, Trash2, KeyRound } from 'lucide-react'
import GenericModal from '../overlays/GenericModal'
import { useModelsStore, type ModelsConfig } from '../../stores/models'
import { useUsageStore } from '../../stores/usage'

const PROVIDERS: Array<{ id: ModelsConfig['provider']; label: string; note: string }> = [
  { id: 'gemini', label: 'Gemini (direct)', note: 'Google free tier — ~20 req/day per model.' },
  { id: 'omniroute', label: 'OmniRoute', note: 'Local gateway → free Groq/NVIDIA models, multi-account.' },
]

interface Props {
  isOpen: boolean
  onClose: () => void
  /** Persist a new selection (sends update_models to the daemon). */
  onUpdate: (config: ModelsConfig) => void
  /** Ask the daemon for the live per-provider model list. */
  onRequestAvailable: () => void
  /** Add a Gemini account key to the rotation pool. */
  onAddKey: (key: string) => void
  /** Remove a Gemini account key from the pool by its index. */
  onRemoveKey: (index: number) => void
}

export default function ModelsModal({ isOpen, onClose, onUpdate, onRequestAvailable, onAddKey, onRemoveKey }: Props) {
  const config = useModelsStore((s) => s.config)
  const available = useModelsStore((s) => s.available)
  const geminiKeys = useUsageStore((s) => s.snapshot?.geminiKeys) ?? []
  const [newKey, setNewKey] = useState('')

  const addKey = () => {
    const k = newKey.trim()
    if (!k) return
    onAddKey(k)
    setNewKey('')
  }

  // Refresh the available-model list whenever the panel opens. Intentionally keyed only on
  // `isOpen` — `onRequestAvailable` is a fresh closure each render, and depending on it would
  // re-fire on every store update (the daemon's response), causing a request loop.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (isOpen) onRequestAvailable()
  }, [isOpen])

  const provider = config?.provider ?? 'gemini'
  const primaryModel = config?.primaryModel ?? ''
  const modelsForProvider = provider === 'omniroute' ? available.omniroute : available.gemini

  const changeProvider = (p: ModelsConfig['provider']) => {
    if (p === provider) return
    // Default to the current model if it's valid for the new provider, else the first available.
    const list = p === 'omniroute' ? available.omniroute : available.gemini
    const nextModel = list.includes(primaryModel) ? primaryModel : (list[0] ?? primaryModel)
    onUpdate({ provider: p, primaryModel: nextModel })
  }

  const changeModel = (m: string) => {
    if (m === primaryModel) return
    onUpdate({ provider, primaryModel: m })
  }

  return (
    <GenericModal isOpen={isOpen} onClose={onClose} title="MODELS & PROVIDER">
      <div className="flex flex-col gap-4">
        <div>
          <div className="text-[10px] tracking-widest text-white/40 font-mono mb-2">PROVIDER</div>
          <div className="grid grid-cols-2 gap-2">
            {PROVIDERS.map((p) => {
              const active = p.id === provider
              return (
                <button
                  key={p.id}
                  onClick={() => changeProvider(p.id)}
                  className={`text-left p-3 rounded-xl border transition-all ${active ? 'bg-cyan-500/15 border-cyan-500/40' : 'bg-white/5 border-white/10 hover:bg-white/10'}`}
                >
                  <div className={`text-[13px] font-mono ${active ? 'text-cyan-300' : 'text-white/80'}`}>{p.label}</div>
                  <div className="text-[10px] text-white/40 font-mono mt-1 leading-snug">{p.note}</div>
                </button>
              )
            })}
          </div>
        </div>

        <div>
          <div className="text-[10px] tracking-widest text-white/40 font-mono mb-2">
            PRIMARY MODEL <span className="text-white/25">(reasoning · memory · profiles)</span>
          </div>
          <select
            value={primaryModel}
            onChange={(e) => changeModel(e.target.value)}
            className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-[13px] font-mono text-white/85 focus:outline-none focus:border-cyan-500/40"
          >
            {/* Keep the current value selectable even if the live list hasn't loaded yet. */}
            {primaryModel && !modelsForProvider.includes(primaryModel) && (
              <option value={primaryModel}>{primaryModel}</option>
            )}
            {modelsForProvider.length === 0 && !primaryModel && <option value="">Loading…</option>}
            {modelsForProvider.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </div>

        <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3 text-[11px] font-mono text-white/55 leading-relaxed">
          <div className="text-white/40 mb-1">Resolved per role</div>
          <div>· Reasoning / memory / profiles → <span className="text-cyan-300">{provider} / {primaryModel || '—'}</span></div>
          <div>· Wake-word + classifier (audio) → <span className="text-white/70">Gemini key-pool (rotates by quota)</span></div>
          <div>· Voice (Live) + embeddings → <span className="text-white/70">Gemini key-pool</span></div>
        </div>

        <div>
          <div className="text-[10px] tracking-widest text-white/40 font-mono mb-2 flex items-center gap-1.5">
            <KeyRound className="w-3 h-3" /> GEMINI ACCOUNTS ({geminiKeys.length}) — quota × {geminiKeys.length || 1}
          </div>
          <div className="flex flex-col gap-1.5">
            {geminiKeys.map((k) => {
              const cooling = k.coolingModels.length > 0
              return (
                <div key={k.index} className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/[0.03]">
                  <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0`} style={{ background: cooling ? '#fbbf24' : '#34d399' }} />
                  <span className="text-[11px] font-mono text-white/75">{k.masked}</span>
                  {k.primary && <span className="text-[9px] text-white/35">primary</span>}
                  {cooling && <span className="text-[9px] text-amber-400 truncate">cooling: {k.coolingModels.join(', ')}</span>}
                  {!k.primary && (
                    <button onClick={() => onRemoveKey(k.index)} aria-label="Remove key" className="ml-auto text-white/30 hover:text-rose-400">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <div className="flex gap-2 mt-2">
            <input
              type="password"
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') addKey() }}
              placeholder="Paste another Gemini API key (AIza…)"
              className="flex-1 bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-[12px] font-mono text-white/85 focus:outline-none focus:border-cyan-500/40"
            />
            <button onClick={addKey} className="px-3 py-2 rounded-lg bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-[12px] flex items-center gap-1.5 hover:bg-cyan-500/25">
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </div>
        </div>

        <p className="text-[10px] text-white/25 font-mono leading-relaxed">
          Changes save instantly to <span className="text-white/40">~/.yuri/config.json</span> and persist across
          restarts. Each added account multiplies Gemini's free-tier quota; OmniRoute is the final fallback.
        </p>
      </div>
    </GenericModal>
  )
}
