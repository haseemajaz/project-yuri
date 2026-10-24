import { useEffect, useState } from 'react'
import { useSettingsStore, type SettingsConfig, type SettingsUpdate } from '../../stores/settings'
import { useVaultStore } from '../../stores/vault'
import { useConnectionStore } from '../../stores/connection'
import { Section, Switch } from '../ui'
import SearchSelect from '../ui/SearchSelect'

/**
 * The Settings sections for what used to be environment variables (.env). They
 * save to ~/.yuri/config.json through the daemon, which validates and answers;
 * these show the daemon's answer, never an optimistic guess.
 */

const VOICES = [
  { name: 'Kore', desc: 'Warm, quick, high-energy. The default.' },
  { name: 'Aoede', desc: 'Breezy and easy-going.' },
  { name: 'Leda', desc: 'Youthful and bright.' },
  { name: 'Zephyr', desc: 'Soft and airy.' },
  { name: 'Puck', desc: 'Playful and fast-paced.' },
  { name: 'Charon', desc: 'Calm and supportive.' },
  { name: 'Fenrir', desc: 'Bold and confident.' },
  { name: 'Orus', desc: 'Firm and steady.' },
]

const LANGUAGES = [
  ['en-IN', 'English (India)'], ['en-US', 'English (US)'], ['en-GB', 'English (UK)'],
  ['hi-IN', 'Hindi'], ['gu-IN', 'Gujarati'], ['mr-IN', 'Marathi'], ['ta-IN', 'Tamil'], ['te-IN', 'Telugu'],
  ['bn-IN', 'Bengali'], ['es-ES', 'Spanish'], ['fr-FR', 'French'], ['de-DE', 'German'], ['ja-JP', 'Japanese'],
] as const

interface Props {
  settings: SettingsConfig
  onSave: (update: SettingsUpdate) => void
}

/** A draft that follows the saved value until the user edits it. */
function useDraft<T>(saved: T): [T, (v: T) => void, boolean] {
  const [draft, setDraft] = useState(saved)
  const key = JSON.stringify(saved)
  // A save (or one made in another window) changes `saved`; the draft follows it.
  useEffect(() => { setDraft(JSON.parse(key) as T) }, [key])
  return [draft, setDraft, JSON.stringify(draft) !== key]
}

/** What the daemon said about the last save, shown under the section it concerns. */
function SaveResult({ match }: { match: RegExp }) {
  const errors = useSettingsStore((s) => s.errors).filter((e) => match.test(e))
  const restart = useSettingsStore((s) => s.restart).filter((r) => match.test(r))
  return (
    <>
      {errors.map((e) => <p key={e} className="ferror">{e}</p>)}
      {restart.length > 0 && <p className="fok">Saved. Restart Yuri to apply the new {restart.join(' and ')}.</p>}
    </>
  )
}

export function VoiceSettings({ onSave, settings }: Props) {
  const { voiceName, language, systemPrompt } = settings.voice
  const [lang, setLang, langDirty] = useDraft(language)
  const [prompt, setPrompt, promptDirty] = useDraft(systemPrompt)

  return (
    <Section title="Her voice" note="Saved to config.json. A change reconnects her voice for a moment.">
      <div className="field">
        <label htmlFor="voice">Voice</label>
        <select
          id="voice"
          value={voiceName}
          onChange={(e) => e.target.value !== voiceName && onSave({ voice: { voiceName: e.target.value } })}
        >
          {VOICES.map((v) => <option key={v.name} value={v.name}>{v.name} — {v.desc}</option>)}
        </select>
        <span className="fhint">{VOICES.find((v) => v.name === voiceName)?.desc ?? 'A voice set outside this list.'}</span>
      </div>

      <div className="field" style={{ marginTop: 14 }}>
        <label htmlFor="lang">Language she speaks</label>
        <input id="lang" type="text" list="lang-options" value={lang} onChange={(e) => setLang(e.target.value)} placeholder="en-IN" />
        <datalist id="lang-options">
          {LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </datalist>
        <span className="fhint">A language code like en-IN or gu-IN. She answers only in this language.</span>
      </div>
      <div className="frow" style={{ marginTop: 0 }}>
        <button type="button" className="btn" disabled={!langDirty} onClick={() => onSave({ voice: { language: lang } })}>Save language</button>
      </div>

      <div className="field" style={{ marginTop: 14 }}>
        <label htmlFor="persona">Personality</label>
        <textarea id="persona" rows={8} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        <span className="fhint">Who she is and how she sounds. Her tools and working rules are added after this automatically. Empty restores the default.</span>
      </div>
      <div className="frow" style={{ marginTop: 0 }}>
        <button type="button" className="btn" disabled={!promptDirty} onClick={() => onSave({ voice: { systemPrompt: prompt } })}>Save personality</button>
        <button type="button" className="btn" onClick={() => onSave({ voice: { systemPrompt: '' } })}>Restore default</button>
      </div>
      <SaveResult match={/language|voice|personality|prompt/i} />
    </Section>
  )
}

/** Value of a provider/model pair in the dropdown. Provider ids have no '::'; model ids may contain '/'. */
const pinValue = (providerID?: string, modelID?: string) => (providerID && modelID ? `${providerID}::${modelID}` : '')

export function ThinkerSettings({ onSave, settings, onSend }: Props & { onSend: (msg: Record<string, unknown>) => void }) {
  const list = useSettingsStore((s) => s.thinkerModels)
  const current = pinValue(settings.thinker.providerID, settings.thinker.modelID)
  const [pin, setPin, dirty] = useDraft({ providerID: settings.thinker.providerID ?? '', modelID: settings.thinker.modelID ?? '' })

  // Ask the daemon what the user's opencode can run (starts its server if needed).
  // Only once the daemon link is up (voice need not be) — a message sent while
  // it is down is dropped — and again whenever it reopens.
  const connected = useConnectionStore((s) => s.link === 'up')
  useEffect(() => { if (connected) onSend({ type: 'get_thinker_models' }) }, [onSend, connected])

  const providers = list?.available ? list.providers : []
  const listed = providers.some((p) => p.models.some((m) => pinValue(p.id, m.id) === current))
  const pick = (value: string) => {
    if (value === current) return
    const at = value.indexOf('::')
    onSave({ thinker: at === -1 ? { providerID: '', modelID: '' } : { providerID: value.slice(0, at), modelID: value.slice(at + 2) } })
  }

  return (
    <Section title="Her thinker" note="The opencode model she uses for deep thinking. Saved to config.json and applied at once.">
      {list === null ? (
        <div className="field">
          <label htmlFor="th-model">Model</label>
          <select id="th-model" disabled><option>{connected ? 'Asking opencode for its models…' : "Waiting for Yuri's daemon…"}</option></select>
        </div>
      ) : providers.length > 0 ? (
        <div className="field">
          <label htmlFor="th-model">Model</label>
          <SearchSelect
            id="th-model"
            value={current}
            onChange={pick}
            searchPlaceholder="Search models or providers…"
            groups={[
              {
                label: '',
                options: [
                  { value: '', label: 'opencode default', hint: 'no pin' },
                  ...(current && !listed
                    ? [{ value: current, label: `${settings.thinker.providerID}/${settings.thinker.modelID}`, hint: 'current — not offered by opencode' }]
                    : []),
                ],
              },
              ...providers.map((p) => ({
                label: p.name,
                options: p.models.map((m) => ({ value: pinValue(p.id, m.id), label: m.name, hint: m.name === m.id ? undefined : m.id })),
              })),
            ]}
          />
          <span className="fhint">
            From the providers Yuri&apos;s opencode offers.{' '}
            <button type="button" className="linkbtn" onClick={() => onSend({ type: 'get_thinker_models' })}>Refresh list</button>
          </span>
        </div>
      ) : (
        <>
          <p className="fhint">Couldn&apos;t read models from opencode{list.available ? ' (it listed none)' : ' — is it installed and running?'} Enter them by hand:</p>
          <div className="field">
            <label htmlFor="th-provider">Provider</label>
            <input id="th-provider" type="text" value={pin.providerID} onChange={(e) => setPin({ ...pin, providerID: e.target.value })} placeholder="e.g. anthropic" />
          </div>
          <div className="field">
            <label htmlFor="th-model">Model</label>
            <input id="th-model" type="text" value={pin.modelID} onChange={(e) => setPin({ ...pin, modelID: e.target.value })} placeholder="e.g. claude-sonnet-5-5" />
            <span className="fhint">As opencode names them — see `opencode models`.</span>
          </div>
          <div className="frow" style={{ marginTop: 0 }}>
            <button type="button" className="btn" disabled={!dirty} onClick={() => onSave({ thinker: pin })}>Save thinker</button>
            <button type="button" className="btn" onClick={() => onSend({ type: 'get_thinker_models' })}>Try again</button>
          </div>
        </>
      )}
      <SaveResult match={/provider|model id/i} />
    </Section>
  )
}

export function AdvancedSettings({ onSave, settings }: Props) {
  const [draft, setDraft, dirty] = useDraft({
    port: String(settings.server.port),
    host: settings.server.host,
    opencodePort: settings.opencode.port ? String(settings.opencode.port) : '',
  })
  const save = () => onSave({
    server: { port: Number(draft.port), host: draft.host },
    opencode: { port: draft.opencodePort.trim() ? draft.opencodePort.trim() : null },
  })
  return (
    <Section title="Advanced" note="Where Yuri listens. These take effect after a restart.">
      <div className="field">
        <label htmlFor="adv-port">Daemon port</label>
        <input id="adv-port" type="number" min={1024} max={65535} value={draft.port} onChange={(e) => setDraft({ ...draft, port: e.target.value })} />
        <span className="fhint">How the windows reach her daemon. Default 9600.</span>
      </div>
      <div className="field">
        <label htmlFor="adv-host">Daemon host</label>
        <input id="adv-host" type="text" value={draft.host} onChange={(e) => setDraft({ ...draft, host: e.target.value })} />
        <span className="fhint">Keep localhost — anything else exposes her daemon to your network.</span>
      </div>
      <div className="field">
        <label htmlFor="adv-oc">opencode port</label>
        <input id="adv-oc" type="number" min={1024} max={65535} value={draft.opencodePort} placeholder="automatic" onChange={(e) => setDraft({ ...draft, opencodePort: e.target.value })} />
        <span className="fhint">Empty picks a free port each start, so it never clashes with your own opencode server.</span>
      </div>
      <div className="frow" style={{ marginTop: 0 }}>
        <button type="button" className="btn" disabled={!dirty} onClick={save}>Save</button>
      </div>
      <SaveResult match={/port|host/i} />
    </Section>
  )
}

/** Where her memory lives: the app's own folder, or the user's Obsidian vault. */
export function MemoryVaultSettings({ onSend }: { onSend: (msg: Record<string, unknown>) => void }) {
  const s = useVaultStore((st) => st.settings)
  const [vaultPath, setVaultPath] = useState('')
  const [subfolder, setSubfolder] = useState('Yuri')
  const [confirm, setConfirm] = useState<null | { memoryVault: Record<string, unknown> }>(null)

  // Re-asked whenever the daemon link (re)opens: one sent while it is down is dropped.
  const linkUp = useConnectionStore((st) => st.link === 'up')
  useEffect(() => { if (linkUp) onSend({ type: 'get_vault_settings' }) }, [onSend, linkUp])
  useEffect(() => {
    if (s?.current.kind === 'obsidian') { setVaultPath(s.current.vaultPath); setSubfolder(s.current.subfolder) }
  }, [s])

  if (!s) return null
  const connected = s.current.kind === 'obsidian'
  const yuri = (window as any).yuri
  const pick = async () => { const p = await yuri?.pickFolder?.(); if (p) setVaultPath(p) }
  const apply = (memoryVault: Record<string, unknown>, moveExisting: boolean) => {
    onSend({ type: 'update_vault_settings', memoryVault, moveExisting })
    setConfirm(null)
  }

  return (
    <div className="vaultset">
      <p className="fhint" style={{ marginTop: 0 }}>
        {connected ? <>Connected to Obsidian — her notes are in <code>{s.roots.writeRoot}</code>, and she can read the rest of the vault.</>
          : <>Managed by Yuri in <code>{s.roots.writeRoot}</code>.</>}
      </p>
      {!s.writeAvailable && <p className="ferror">The vault folder is missing — reconnect it below.</p>}
      {s.detectedVaults.length > 0 && (
        <div className="field">
          <label htmlFor="vault-detected">Obsidian vaults on this Mac</label>
          <select id="vault-detected" value={vaultPath} onChange={(e) => setVaultPath(e.target.value)}>
            <option value="">Choose…</option>
            {s.detectedVaults.map((v) => <option key={v.path} value={v.path}>{v.name} — {v.path}</option>)}
          </select>
        </div>
      )}
      <div className="fgrid">
        <div className="field">
          <label htmlFor="vault-path">Vault folder</label>
          <input id="vault-path" type="text" value={vaultPath} onChange={(e) => setVaultPath(e.target.value)} placeholder="/Users/you/Documents/MyVault" />
        </div>
        <div className="field">
          <label htmlFor="vault-sub">Her folder inside it</label>
          <input id="vault-sub" type="text" value={subfolder} onChange={(e) => setSubfolder(e.target.value)} />
        </div>
      </div>
      <div className="frow">
        <button type="button" className="btn" onClick={pick}>Choose folder…</button>
        <button type="button" className="btn primary" disabled={!vaultPath.trim()}
          onClick={() => setConfirm({ memoryVault: { kind: 'obsidian', vaultPath: vaultPath.trim(), subfolder: subfolder.trim() || 'Yuri' } })}>
          {connected ? 'Update' : 'Connect Obsidian'}
        </button>
        {connected && (
          <>
            <button type="button" className="btn" onClick={() => yuri?.openExternalUri?.(`obsidian://open?path=${encodeURIComponent(s.roots.writeRoot)}`)}>Open in Obsidian</button>
            <button type="button" className="btn" onClick={() => setConfirm({ memoryVault: { kind: 'app' } })}>Disconnect</button>
          </>
        )}
      </div>
      {confirm && (
        <div>
          <p className="fhint">Move her existing notes to the new location? Files already there are never overwritten.</p>
          <div className="frow">
            <button type="button" className="btn primary" onClick={() => apply(confirm.memoryVault, true)}>Move notes</button>
            <button type="button" className="btn" onClick={() => apply(confirm.memoryVault, false)}>Start empty there</button>
            <button type="button" className="btn" onClick={() => setConfirm(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

interface NotchBridge {
  getNotchSettings?: () => Promise<{ enabled?: boolean; shortcut?: string } | null>
  setNotchSettings?: (patch: Record<string, unknown>) => Promise<unknown>
  onNotchSettings?: (cb: (s: { enabled?: boolean; shortcut?: string }) => void) => () => void
}

/**
 * The notch's master switch. The notch keeps its own settings file (~/.yuri/notch.json,
 * owned by main, not the daemon); its other options live in the notch itself.
 */
export function NotchSettingsSection() {
  const [state, setState] = useState<{ enabled: boolean; shortcut: string } | null>(null)
  useEffect(() => {
    const b = (window as unknown as { yuri?: NotchBridge }).yuri
    const take = (s: { enabled?: boolean; shortcut?: string } | null | undefined) =>
      setState({ enabled: s?.enabled === true, shortcut: s?.shortcut ?? 'Alt+Space' })
    void b?.getNotchSettings?.().then(take)
    return b?.onNotchSettings?.(take)
  }, [])

  const set = (enabled: boolean) => {
    const b = (window as unknown as { yuri?: NotchBridge }).yuri
    void b?.setNotchSettings?.({ enabled })
  }

  return (
    <Section title="Notch" note="Yuri lives in the notch instead of the menu bar. Turning it off brings the tray back.">
      <Switch
        id="settings-notch"
        title="Live in the notch"
        sub={state ? `Open it with ${state.shortcut.replace('Alt', '⌥').replace('Cmd', '⌘').replace('+', ' ')} or by hovering the notch. Its other options are in the notch.` : 'Reading…'}
        checked={state?.enabled ?? false}
        disabled={!state}
        onChange={set}
      />
    </Section>
  )
}
