import { useEffect, useMemo, useState } from 'react'
import { useRoutinesStore } from '../../stores/routines'
import { post, subscribe } from '../../lib/bus'
import {
  DEFAULT_QUICK_ACTIONS, MAX_STORED_ACTIONS, addAction, isCustomAction, parseStoredActions, quickActions, removeAction,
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

  const save = (next: string[]) => {
    setStored(next)
    try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* not saved; still shown here */ }
    post('yuri-quick-actions', next)
  }

  const add = () => {
    const next = addAction(stored, draft)
    if (next) save(next)
    setDraft('')
    setAdding(false)
  }

  const remove = (text: string) => {
    const next = removeAction(stored, text)
    if (next) save(next)
  }

  return (
    <div className="hchips">
      {chips.map((c) => isCustomAction(stored, c) ? (
        // A chip the user added can be taken back out (the cap would otherwise keep a typo forever).
        <span className="hchip-wrap" key={c}>
          <button type="button" className="hchip" onClick={() => onSendText(c)}>{c}</button>
          <button type="button" className="hchip-x" aria-label={`Remove ${c}`} onClick={() => remove(c)}>×</button>
        </span>
      ) : (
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
