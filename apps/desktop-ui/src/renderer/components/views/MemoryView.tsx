import { useState } from 'react'
import { useMemoryStore } from '../../stores/memory'
import { Icon, Section } from '../ui'

/**
 * What Yuri has learned and kept. She writes here herself as you talk; this
 * view is for reading it back, seeding a fact by hand, and forgetting one.
 */
export default function MemoryView() {
  const memories = useMemoryStore((s) => s.memories)
  const addMemory = useMemoryStore((s) => s.addMemory)
  const deleteMemory = useMemoryStore((s) => s.deleteMemory)
  const purgeMemories = useMemoryStore((s) => s.purgeMemories)

  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [confirmWipe, setConfirmWipe] = useState(false)

  // Newest first — the store keeps insertion (oldest-first) order.
  const ordered = [...memories].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
  )

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!key.trim() || !value.trim()) return
    addMemory({ key: key.trim(), value: value.trim(), timestamp: new Date().toISOString() })
    setKey('')
    setValue('')
    setMsg('Saved.')
    setTimeout(() => setMsg(null), 2500)
  }

  return (
    <>
      <h2 className="viewtitle">Memory</h2>
      <p className="viewsub">
        Facts she keeps across conversations. She saves these herself as you talk — you can also
        seed one, or make her forget.
      </p>

      <Section title="Seed a fact">
        <form onSubmit={submit}>
          <div className="fgrid">
            <div className="field">
              <label htmlFor="mem-key">Key</label>
              <input
                id="mem-key" type="text" value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder="e.g. nickname"
              />
            </div>
            <div className="field">
              <label htmlFor="mem-val">What to remember</label>
              <input
                id="mem-val" type="text" value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="e.g. Ankur"
              />
            </div>
          </div>
          <div className="frow">
            <button type="submit" className="btn primary" disabled={!key.trim() || !value.trim()}>
              <Icon name="plus" /> Remember this
            </button>
          </div>
          {msg && <p className="fok">{msg}</p>}
        </form>
      </Section>

      <Section title="What she knows" count={`${memories.length} kept`}>
        {ordered.length === 0 ? (
          <div className="empty">
            <b>Nothing learned yet</b>
            Just talk to her — she decides what is worth keeping.
          </div>
        ) : (
          <>
            <div className="rows">
              {ordered.map((m) => (
                <div key={m.key} className="row tight">
                  <div className="row-main">
                    <span className="memkey">{m.key}</span>
                    <div className="row-title" style={{ marginTop: 5, fontWeight: 400 }}>{m.value}</div>
                  </div>
                  <div className="row-actions">
                    <span className="row-time">
                      {new Date(m.timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                    </span>
                    <button
                      type="button" className="iconbtn danger"
                      onClick={() => deleteMemory(m.key)}
                      aria-label={`Forget ${m.key}`} title="Forget this"
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Two steps, deliberately: this is not recoverable, and a single
                misplaced click should not be able to wipe everything she knows. */}
            <div className="frow">
              {confirmWipe ? (
                <>
                  <span className="dim-line" style={{ color: 'var(--danger)' }}>
                    Forget all {memories.length}? This cannot be undone.
                  </span>
                  <button
                    type="button" className="btn danger"
                    onClick={() => { purgeMemories(); setConfirmWipe(false) }}
                  >
                    Yes, forget everything
                  </button>
                  <button type="button" className="btn" onClick={() => setConfirmWipe(false)}>Keep</button>
                </>
              ) : (
                <button type="button" className="btn danger" onClick={() => setConfirmWipe(true)}>
                  <Icon name="trash" /> Forget everything
                </button>
              )}
            </div>
          </>
        )}
      </Section>
    </>
  )
}
