import { useEffect, useState } from 'react'
import type { AlertStyle, NotchSettings } from '@yuri/agent-watch'
import { Switch } from '../components/ui'
import type { NotchHost } from './host'

const ALERTS: Array<{ id: AlertStyle; label: string }> = [
  { id: 'off', label: 'Off' },
  { id: 'banner', label: 'Banner' },
  { id: 'card', label: 'Card until handled' },
]

export function AlertPicker({ value, onChange }: { value: AlertStyle; onChange(a: AlertStyle): void }) {
  return (
    <div className="seg" role="group" aria-label="Alerts">
      {ALERTS.map((a) => (
        <button key={a.id} type="button" aria-pressed={value === a.id} onClick={() => onChange(a.id)}>{a.label}</button>
      ))}
    </div>
  )
}

/** An Electron accelerator, saved on Enter or blur; a clash keeps the old one and says so. */
export function ShortcutField({ host }: { host: NotchHost }) {
  const [draft, setDraft] = useState(host.settings.shortcut)
  const [error, setError] = useState<string | null>(host.shortcutProblem)
  useEffect(() => setDraft(host.settings.shortcut), [host.settings.shortcut])
  useEffect(() => setError(host.shortcutProblem), [host.shortcutProblem])

  const save = async () => {
    const next = draft.trim()
    if (!next || next === host.settings.shortcut) { setDraft(host.settings.shortcut); return }
    const r = await host.setSettings({ shortcut: next })
    setError(r.shortcutError ?? null)
  }
  return (
    <div className="notch-shortcut">
      <input
        className="finput"
        value={draft}
        aria-label="Shortcut to open the notch"
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => { if (e.key === 'Enter') void save() }}
      />
      {error && <p className="notch-error">{error}</p>}
    </div>
  )
}

/** The notch's own settings (Phase 1 rows; the agent-watching rows come with Phase 2). */
export function NotchSettingsView({ host }: { host: NotchHost }) {
  const s = host.settings
  const set = (patch: Partial<NotchSettings>) => { void host.setSettings(patch) }
  return (
    <div className="notch-settings">
      <div className="notch-sec">Yuri</div>
      <Switch id="notch-enabled" title="Live in the notch" sub="Replaces the menu-bar tray. Turning it off brings the tray back."
        checked={s.enabled} onChange={(v) => set({ enabled: v })} />
      <Switch id="notch-jobs" title="Show Yuri's jobs and routines" sub="Her opencode, Claude Code and Antigravity runs, and the tasks she is running"
        checked={s.showYuriJobs} onChange={(v) => set({ showYuriJobs: v })} />

      <div className="notch-sec">Behaviour</div>
      <div className="notch-opt">
        <div><div>Alerts</div><div className="notch-opt-sub">When something needs you or finishes</div></div>
        <AlertPicker value={s.alerts} onChange={(a) => set({ alerts: a })} />
      </div>
      <div className="notch-opt">
        <div><div>Shortcut to open</div><div className="notch-opt-sub">Inside the notch: ↑↓ ↩ Esc</div></div>
        <ShortcutField host={host} />
      </div>
      <Switch id="notch-pill" title="On screens without a notch" sub="Draw one at the top centre of the screen"
        checked={s.pillWithoutNotch} onChange={(v) => set({ pillWithoutNotch: v })} />
      <Switch id="notch-fullscreen" title="Show over full-screen apps"
        checked={s.showOverFullScreen} onChange={(v) => set({ showOverFullScreen: v })} />
    </div>
  )
}
