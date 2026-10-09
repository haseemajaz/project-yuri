import { useEffect, useState } from 'react'
import { useSettingsStore, type SettingsConfig, type SettingsUpdate } from '../../stores/settings'
import { Icon, Section } from '../ui'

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
      <div className="rows">
        {VOICES.map((v) => (
          <button
            key={v.name}
            type="button"
            className="row"
            data-tone={voiceName === v.name ? 'acc' : undefined}
            aria-pressed={voiceName === v.name}
            onClick={() => voiceName !== v.name && onSave({ voice: { voiceName: v.name } })}
            style={{ textAlign: 'left', font: 'inherit', color: 'inherit', width: '100%' }}
          >
            <span className="row-main">
              <span className="row-title" style={{ color: voiceName === v.name ? 'var(--acc)' : undefined }}>{v.name}</span>
              <span className="row-sub">{v.desc}</span>
            </span>
            {voiceName === v.name && <Icon name="check" style={{ color: 'var(--acc)', flex: '0 0 auto' }} />}
          </button>
        ))}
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

export function ThinkerSettings({ onSave, settings }: Props) {
  const [pin, setPin, dirty] = useDraft({ providerID: settings.thinker.providerID ?? '', modelID: settings.thinker.modelID ?? '' })
  return (
    <Section title="Her thinker" note="The opencode provider and model she uses for deep thinking. Leave both empty for your opencode default.">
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
      </div>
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
