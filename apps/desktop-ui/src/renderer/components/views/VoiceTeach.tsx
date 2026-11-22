import { useEffect, useRef, useState } from 'react'
import { AudioStreamer } from '../../lib/audio'
import { joinChunks, teachSummary, TEACH_MIN_SAMPLES, TEACH_PROMPTS, TEACH_RECORD_SECONDS } from '../../lib/voice-teach'
import { useAgentWatchStore } from '../../stores/agent-watch'
import { useConnectionStore } from '../../stores/connection'
import { useVoiceTeachStore } from '../../stores/voiceTeach'

const NEW = '__new'

interface Take {
  sampleId?: string
  error?: string
  score?: number | null
  checking?: boolean
}

/**
 * Settings → Teach Yuri a voice. Each prompt records 5 s on the same mic pipeline the
 * live session uses (so the voiceprints match how she will hear you), the daemon checks
 * and embeds it, and Save turns the good takes into reference voiceprints.
 * Local only; see apps/daemon/src/voice-teach.ts.
 */
export default function VoiceTeach({ onSend, startFor }: {
  onSend: (msg: Record<string, unknown>) => void
  /** Open the panel for this person (Known voices → Train). `n` changes on every click. */
  startFor?: { id: string; n: number } | null
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const voice = useConnectionStore((s) => s.status)
  const link = useConnectionStore((s) => s.link)
  const owner = useAgentWatchStore((s) => s.owner)
  const sampleReplies = useVoiceTeachStore((s) => s.samples)
  const finishReplies = useVoiceTeachStore((s) => s.finish)

  const [target, setTarget] = useState<string>('')
  const [newName, setNewName] = useState('')
  const [takes, setTakes] = useState<Record<number, Take>>({})
  const [recording, setRecording] = useState<{ idx: number; left: number } | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const pending = useRef(new Map<string, number>())
  const streamer = useRef<AudioStreamer | null>(null)

  const people = owner?.people ?? []

  useEffect(() => {
    if (open && link === 'up') onSend({ type: 'voice_owner_get' })
  }, [open, link, onSend])

  // Default to the owner (else the first known person, else someone new) once known.
  useEffect(() => {
    if (target) return
    if (owner?.ownerId) setTarget(owner.ownerId)
    else if (people[0]) setTarget(people[0].id)
  }, [owner, people, target])

  // Replies for this panel's own takes.
  useEffect(() => {
    for (const [requestId, idx] of pending.current) {
      const r = sampleReplies[requestId]
      if (!r) continue
      pending.current.delete(requestId)
      setTakes((t) => ({ ...t, [idx]: r.ok ? { sampleId: r.sampleId, score: r.score } : { error: r.error ?? 'That take failed.' } }))
    }
  }, [sampleReplies])

  useEffect(() => {
    if (!saving) return
    const r = finishReplies[saving]
    if (!r) return
    setSaving(null)
    if (r.ok) {
      setMessage({ ok: true, text: teachSummary({ name: r.person?.displayName ?? null, saved: r.saved ?? 0, before: r.before ?? null, after: r.after ?? null }) })
      setTakes({})
      if (r.person) setTarget(r.person.id)
      setNewName('')
    } else {
      setMessage({ ok: false, text: r.error ?? 'Saving failed.' })
    }
  }, [finishReplies, saving])

  useEffect(() => () => streamer.current?.stop(), [])

  // A Train / Retrain click in Known voices. Ignored mid-recording or mid-save.
  useEffect(() => {
    if (!startFor || recording || saving) return
    setOpen(true)
    setTarget(startFor.id)
    setTakes({})
    setMessage(null)
    requestAnimationFrame(() => rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
    // Keyed on the click counter alone: only a new click should act.
  }, [startFor?.n])

  const blocked =
    link !== 'up' ? 'Waiting for Yuri to start…'
    : voice !== 'disconnected' ? 'Turn voice off first: she would hear the prompts and answer them.'
    : null
  const isNew = target === NEW || (!target && people.length === 0)
  const good = Object.values(takes).filter((t) => t.sampleId).length
  const canSave = !blocked && !recording && !saving && good >= TEACH_MIN_SAMPLES && (!isNew || newName.trim() !== '')

  const changeTarget = (id: string) => {
    setTarget(id)
    setTakes({})
    setMessage(null)
  }

  const record = async (idx: number) => {
    if (recording || blocked) return
    setMessage(null)
    const chunks: string[] = []
    const st = new AudioStreamer()
    streamer.current = st
    try {
      // Same filters as the live mic (useDaemonSocket), so these prints match how she hears you.
      await st.start((c) => chunks.push(c), { echoCancellation: true, noiseSuppression: true, autoGainControl: true })
    } catch {
      streamer.current = null
      setTakes((t) => ({ ...t, [idx]: { error: "Couldn't open the microphone." } }))
      return
    }
    setRecording({ idx, left: TEACH_RECORD_SECONDS })
    for (let left = TEACH_RECORD_SECONDS - 1; left >= 0; left--) {
      await new Promise((r) => setTimeout(r, 1000))
      setRecording({ idx, left })
    }
    st.stop()
    streamer.current = null
    setRecording(null)
    const requestId = crypto.randomUUID()
    pending.current.set(requestId, idx)
    setTakes((t) => ({ ...t, [idx]: { checking: true } }))
    onSend({ type: 'voice_teach_sample', requestId, data: joinChunks(chunks), personId: isNew ? undefined : target })
  }

  const save = () => {
    if (!canSave) return
    const requestId = crypto.randomUUID()
    setSaving(requestId)
    const sampleIds = Object.values(takes).map((t) => t.sampleId).filter(Boolean)
    onSend({ type: 'voice_teach_finish', requestId, sampleIds, ...(isNew ? { name: newName.trim() } : { personId: target }) })
  }

  if (!open) {
    return (
      <div className="field" style={{ marginBottom: 0 }} ref={rootRef}>
        <label>Teach Yuri a voice</label>
        <span className="fhint">
          Read {TEACH_PROMPTS.length} short lines so she knows a voice from different spots in the room. Helps most when she
          keeps meeting you as someone new. Takes about a minute; stays on this Mac.
        </span>
        <div><button type="button" className="btn" onClick={() => setOpen(true)}>Start…</button></div>
      </div>
    )
  }

  return (
    <div className="field voice-teach" style={{ marginBottom: 0 }} ref={rootRef}>
      <label htmlFor="teach-who">Teach Yuri a voice</label>
      {blocked && <span className="fhint" style={{ color: 'var(--warn)' }}>{blocked}</span>}

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <select id="teach-who" value={isNew ? NEW : target} onChange={(e) => changeTarget(e.target.value)} disabled={!!recording || !!saving}>
          {people.map((p) => (
            <option key={p.id} value={p.id}>{p.displayName}{p.id === owner?.ownerId ? ' (you)' : ''}</option>
          ))}
          <option value={NEW}>Someone new…</option>
        </select>
        {isNew && (
          <input
            type="text" placeholder="Their name" value={newName} maxLength={40}
            onChange={(e) => setNewName(e.target.value)} disabled={!!recording || !!saving}
          />
        )}
      </div>

      <ol style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, display: 'grid', gap: 8 }}>
        {TEACH_PROMPTS.map((p, i) => {
          const t = takes[i]
          const isRec = recording?.idx === i
          return (
            <li key={p.text} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div>“{p.text}”</div>
                <span className="fhint">
                  {p.how}
                  {t?.checking && ' · Checking…'}
                  {t?.sampleId && ` · ✓ Good${typeof t.score === 'number' ? ` (matches the current voiceprints ${Math.round(t.score * 100)}%)` : ''}`}
                  {t?.error && <span style={{ color: 'var(--warn)' }}> · {t.error}</span>}
                </span>
              </div>
              <button
                type="button" className="btn" style={{ flexShrink: 0 }}
                disabled={!!blocked || (!!recording && !isRec) || !!saving || t?.checking}
                onClick={() => void record(i)}
              >
                {isRec ? `Speak… ${recording!.left}s` : t?.sampleId ? 'Redo' : 'Record'}
              </button>
            </li>
          )
        })}
      </ol>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
        <button type="button" className="btn primary" disabled={!canSave} onClick={save}>
          {saving ? 'Saving…' : `Save ${good} recording${good === 1 ? '' : 's'}`}
        </button>
        <button type="button" className="btn" disabled={!!recording || !!saving} onClick={() => { setOpen(false); setTakes({}); setMessage(null) }}>
          Close
        </button>
        <span className="fhint" style={{ margin: 0 }}>
          {good < TEACH_MIN_SAMPLES ? `Record at least ${TEACH_MIN_SAMPLES}. ` : ''}Saving replaces the last set taught for this person.
        </span>
      </div>
      {message && <span className="fhint" style={{ color: message.ok ? 'var(--ok, var(--acc))' : 'var(--warn)' }}>{message.text}</span>}
    </div>
  )
}
