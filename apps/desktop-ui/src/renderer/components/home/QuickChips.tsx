import { useEffect, useMemo, useState } from 'react'
import { useRoutinesStore } from '../../stores/routines'
import { post, subscribe } from '../../lib/bus'
import {
  DEFAULT_QUICK_ACTIONS, MAX_STORED_ACTIONS, addAction, parseStoredActions, quickActions,
} from '../../lib/home/quick-actions'

const KEY = 'yuri_quick_actions'

function readStored(): string[] | null {
  try {
    return parseStoredActions(localStorage.getItem(KEY))
  } catch {
    return null
  }
}

/** Things to ask her in one click. A chip sends its text exactly as the dock's composer would. */
export default function QuickChips({ onSendText }: { onSendText: (text: string) => void }) {
  const routines = useRoutinesStore((s) => s.routines)
  const [stored, setStored] = useState<string[] | null>(readStored)
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')

  // The other window added one: take its list (it has already saved it).
  useEffect(() => subscribe<unknown>('yuri-quick-actions', (list) => {
    if (Array.isArray(list) && list.every((x) => typeof x === 'string')) setStored(list)
  }), [])

  const chips = useMemo(() => quickActions(stored, routines), [stored, routines])
  const full = (stored ?? DEFAULT_QUICK_ACTIONS).length >= MAX_STORED_ACTIONS

  const add = () => {
    const next = addAction(stored, draft)
    if (next) {
      setStored(next)
      try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* not saved; still shown here */ }
      post('yuri-quick-actions', next)
    }
    setDraft('')
    setAdding(false)
  }

  return (
    <div className="hchips">
      {chips.map((c) => (
        <button type="button" className="hchip" key={c} onClick={() => onSendText(c)}>{c}</button>
      ))}
      {adding ? (
        <input
          className="hchip-input"
          autoFocus
          value={draft}
          maxLength={60}
          placeholder="Ask her…"
          aria-label="New quick action"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => { setDraft(''); setAdding(false) }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); add() }
            if (e.key === 'Escape') { e.stopPropagation(); setDraft(''); setAdding(false) }
          }}
        />
      ) : !full && (
        <button type="button" className="hchip add" aria-label="Add a quick action" onClick={() => setAdding(true)}>+</button>
      )}
    </div>
  )
}
