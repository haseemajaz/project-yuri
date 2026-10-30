/** One choice in a SearchSelect. `hint` is secondary text (e.g. a model id) that is
 *  also searched. */
/** `keywords` is matched by the search but never shown (e.g. a model's full id under a provider group). */
export interface SelectOption { value: string; label: string; hint?: string; keywords?: string }
/** A labelled group of options (e.g. one opencode provider). */
export interface SelectGroup { label: string; options: SelectOption[] }

const words = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean)

/** The groups/options matching a free-text query. Every word must appear somewhere
 *  in the option's label, hint or its group's label — so "free nemotron" and
 *  "zen lightning" both work. A group with no matches is dropped. */
export function filterGroups(groups: SelectGroup[], query: string): SelectGroup[] {
  const want = words(query)
  if (want.length === 0) return groups
  return groups
    .map((g) => ({
      ...g,
      options: g.options.filter((o) => {
        const hay = `${o.label} ${o.hint ?? ''} ${o.keywords ?? ''} ${g.label}`.toLowerCase()
        return want.every((w) => hay.includes(w))
      }),
    }))
    .filter((g) => g.options.length > 0)
}

/** The highlighted index after moving by `delta` (↑/↓), kept inside a list of
 *  `length` options. Stops at the ends, and an empty list stays at 0 — never -1,
 *  which would point aria-activedescendant at nothing. */
export function nextActive(active: number, delta: number, length: number): number {
  if (length <= 0) return 0
  return Math.max(0, Math.min(length - 1, active + delta))
}

/** Flat index of `value` across all groups, or 0 if it is not listed — where the
 *  highlight starts when the list opens. */
export function indexOfValue(groups: SelectGroup[], value: string): number {
  const i = groups.flatMap((g) => g.options).findIndex((o) => o.value === value)
  return i < 0 ? 0 : i
}
