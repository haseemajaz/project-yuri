import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react'
import { filterGroups, indexOfValue, nextActive, type SelectGroup } from '../../lib/search-select'

/**
 * A select you can type into — for long lists like opencode's ~700 models, where
 * a native <select> means scrolling. Closed, it looks like the other fields;
 * open, a search box filters grouped options (↑/↓ to move, Enter to pick, Esc to
 * close, Tab moves on). The focused search box is the combobox and the list its
 * listbox (ARIA 1.2 pattern), so screen readers follow the highlight.
 */
export default function SearchSelect({ id, value, groups, onChange, placeholder = 'Select…', searchPlaceholder = 'Search…', disabled, wide }: {
  id: string
  value: string
  groups: SelectGroup[]
  onChange: (value: string) => void
  placeholder?: string
  searchPlaceholder?: string
  disabled?: boolean
  /** The list may grow wider than the field (to fit long names), opening leftward from its right edge. */
  wide?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const listId = `${id}-list`

  const shown = useMemo(() => filterGroups(groups, query), [groups, query])
  const flat = useMemo(() => shown.flatMap((g) => g.options), [shown])
  const selected = useMemo(() => groups.flatMap((g) => g.options).find((o) => o.value === value), [groups, value])

  // Opening starts on the current choice, so it is highlighted and in view. The
  // query is already empty — it is cleared on close, not here, or this would
  // compute the index against a list still filtered by the last search.
  useEffect(() => {
    if (open) setActive(indexOfValue(groups, value))
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  // A new search highlights its first match. Skipped while closed: closing
  // clears the query, and that must not undo the open effect's highlight.
  useEffect(() => { if (open) setActive(0) }, [query]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Close and forget the search. `refocus` hands focus back to the trigger
   *  (after a pick or Esc); Tab and focus moving elsewhere leave it where it went. */
  const close = useCallback((refocus: boolean) => {
    setOpen(false)
    setQuery('')
    if (refocus) trigger.current?.focus()
  }, [])

  // Click outside closes (blur covers most of it; this covers a click on
  // something that does not take focus).
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) close(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, close])

  // Keep the highlighted option visible while arrowing.
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  const pick = (v: string) => { close(true); if (v !== value) onChange(v) }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => nextActive(a, 1, flat.length)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => nextActive(a, -1, flat.length)) }
    else if (e.key === 'Enter') { e.preventDefault(); if (flat[active]) pick(flat[active].value) }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true) }
    // Not prevented: focus moves on as usual, and the list must not stay open behind it.
    else if (e.key === 'Tab') close(false)
  }

  // Focus left the component entirely (not just input → trigger).
  const onBlur = (e: FocusEvent) => {
    if (open && !root.current?.contains(e.relatedTarget as Node | null)) close(false)
  }

  let index = -1
  return (
    <div className="ssel" data-wide={wide || undefined} ref={root} onBlur={onBlur}>
      <button
        type="button" id={id} ref={trigger} className="ssel-trigger" disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open && flat.length > 0 ? listId : undefined}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setOpen(true) } }}
      >
        <span className={selected ? 'ssel-value' : 'ssel-placeholder'}>{selected?.label ?? placeholder}</span>
        {selected?.hint && <span className="ssel-hint">{selected.hint}</span>}
        <svg className="ssel-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open && (
        // Clicks inside the pop (group headers, the empty row) must not take
        // focus off the search box, or its blur would close the list under them.
        <div className="ssel-pop" onMouseDown={(e) => { if (e.target !== input.current) e.preventDefault() }}>
          {/* The search box holds focus, so IT is the combobox; the trigger only opens it. */}
          <input
            type="search" className="ssel-search" autoFocus ref={input} value={query} placeholder={searchPlaceholder}
            role="combobox" aria-label={searchPlaceholder} aria-autocomplete="list" aria-expanded={flat.length > 0}
            aria-controls={flat.length > 0 ? listId : undefined}
            aria-activedescendant={flat[active] ? `${id}-opt-${active}` : undefined}
            onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey}
          />
          {flat.length === 0 ? (
            // Outside any listbox: it is a message, not an option.
            <p className="ssel-empty" role="status">No matches for “{query}”</p>
          ) : (
            <ul className="ssel-list" id={listId} role="listbox" ref={list}>
              {shown.map((g, gi) => (
                // By index too: two providers can share a display name.
                <li key={`${gi}:${g.label}`} role="presentation">
                  {g.label && <div className="ssel-group" role="presentation">{g.label}</div>}
                  <ul role="group" aria-label={g.label || undefined}>
                    {g.options.map((o) => {
                      index++
                      const i = index
                      return (
                        <li
                          key={o.value} id={`${id}-opt-${i}`} data-index={i} role="option"
                          aria-selected={o.value === value} data-active={i === active}
                          className="ssel-option"
                          // Move, not enter: a list scrolling under a still cursor
                          // fires mouseenter and would steal the arrow keys' highlight.
                          onMouseMove={() => { if (i !== active) setActive(i) }}
                          onClick={() => pick(o.value)}
                        >
                          <span className="ssel-option-label">{o.label}</span>
                          {o.hint && <span className="ssel-hint">{o.hint}</span>}
                          {o.value === value && <svg className="ssel-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
                        </li>
                      )
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
