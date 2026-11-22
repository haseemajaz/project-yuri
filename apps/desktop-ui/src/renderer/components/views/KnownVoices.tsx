import { useEffect } from 'react'
import { voiceProfileStatus, type VoiceTone } from '../../lib/voice-teach'
import { useConnectionStore } from '../../stores/connection'
import { useVoiceTeachStore } from '../../stores/voiceTeach'

const TONE_COLOR: Record<VoiceTone, string> = {
  good: 'var(--ok, var(--acc))',
  fair: 'var(--mut)',
  weak: 'var(--warn)',
  none: 'var(--warn)',
}

/**
 * Settings → Known voices: everyone she knows by voice or name, how their voice was
 * learned (trained here, picked up from conversation, or only an old model) and how
 * well their voiceprints agree. Train / Retrain opens Teach Yuri a voice for them.
 */
export default function KnownVoices({ onSend, onTrain }: {
  onSend: (msg: Record<string, unknown>) => void
  onTrain: (personId: string) => void
}) {
  const link = useConnectionStore((s) => s.link)
  const profiles = useVoiceTeachStore((s) => s.profiles)

  useEffect(() => {
    if (link === 'up') onSend({ type: 'get_voice_profiles' })
  }, [link, onSend])

  if (!profiles) return <p className="fhint" style={{ marginTop: 0 }}>Loading the voices she knows…</p>
  if (profiles.length === 0) {
    return <p className="fhint" style={{ marginTop: 0 }}>She doesn&apos;t know anyone by voice yet. Teach her yours below.</p>
  }

  // Named people first (owner on top), then unnamed voices.
  const sorted = [...profiles].sort((a, b) =>
    Number(b.isOwner) - Number(a.isOwner) || Number(!!b.displayName) - Number(!!a.displayName) || b.lastSeen - a.lastSeen)

  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
      {sorted.map((p) => {
        const s = voiceProfileStatus(p)
        return (
          <li key={p.id} style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <span
              aria-hidden="true"
              style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: TONE_COLOR[s.tone] }}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div>
                {p.displayName ?? 'Unnamed voice'}
                {p.isOwner && <span className="fhint" style={{ marginLeft: 6 }}>(you)</span>}
              </div>
              <span className="fhint" style={{ display: 'block' }}>{s.source}</span>
              {s.quality && <span className="fhint" style={{ display: 'block', color: TONE_COLOR[s.tone] }}>{s.quality}</span>}
              {!p.displayName && (
                <span className="fhint" style={{ display: 'block' }}>
                  Tell her who this is when she asks, and she will merge it into the right person.
                </span>
              )}
            </div>
            {p.displayName && (
              <button type="button" className={`btn${s.suggestTrain ? ' primary' : ''}`} style={{ flexShrink: 0 }} onClick={() => onTrain(p.id)}>
                {p.taught > 0 ? 'Retrain' : 'Train'}
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}
