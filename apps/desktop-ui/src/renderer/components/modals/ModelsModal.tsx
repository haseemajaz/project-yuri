import { useEffect } from 'react'
import GenericModal from '../overlays/GenericModal'
import { useModelsStore, type ModelsConfig } from '../../stores/models'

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
}

export default function ModelsModal({ isOpen, onClose, onUpdate, onRequestAvailable }: Props) {
  const config = useModelsStore((s) => s.config)
  const available = useModelsStore((s) => s.available)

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
          <div>· Wake-word + classifier (audio) → <span className="text-white/70">Gemini (direct, always — fast path)</span></div>
          <div>· Voice (Live) + embeddings → <span className="text-white/70">Gemini</span></div>
        </div>

        <p className="text-[10px] text-white/25 font-mono leading-relaxed">
          Changes save instantly to <span className="text-white/40">~/.yuri/config.json</span> and persist across
          restarts. Yuri knows her current setup and can switch by voice ("switch to Groq").
        </p>
      </div>
    </GenericModal>
  )
}
