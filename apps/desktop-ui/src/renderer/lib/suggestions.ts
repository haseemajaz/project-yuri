// Proactive suggestion cards (daemon awareness/suggestion-service.ts): pure state, so the
// store and the card stay thin. A card arrives as `suggestion` (broadcast, replayed on join
// with the same id) and leaves on `suggestion_resolved`.

export interface SuggestionUI {
  id: string
  detector: string
  title: string
  detail: string
  /** The awareness line that triggered it — an agent's own text, shown quoted. */
  evidence: string
  /** The notch row the suggestion is about (`agent_focus` takes it); absent for focus churn. */
  sessionKey?: string
  ts: number
  /** helpful / not helpful was answered on this card (once). */
  rated: boolean
}

const str = (v: unknown): v is string => typeof v === 'string'

export function parseSuggestion(raw: unknown): SuggestionUI | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (!str(r.id) || !str(r.detector) || !str(r.title) || !str(r.detail) || typeof r.ts !== 'number') return null
  return {
    id: r.id, detector: r.detector, title: r.title, detail: r.detail,
    evidence: str(r.evidence) ? r.evidence : '', ...(str(r.sessionKey) ? { sessionKey: r.sessionKey } : {}),
    ts: r.ts, rated: false,
  }
}

/** A replayed card (join snapshot, a second window) keeps its place and its local state. */
export function addSuggestion(list: SuggestionUI[], s: SuggestionUI): SuggestionUI[] {
  return list.some((x) => x.id === s.id) ? list : [...list, s]
}

export function resolveSuggestion(list: SuggestionUI[], id: string): SuggestionUI[] {
  return list.some((x) => x.id === id) ? list.filter((x) => x.id !== id) : list
}

export function markRated(list: SuggestionUI[], id: string): SuggestionUI[] {
  return list.map((x) => (x.id === id ? { ...x, rated: true } : x))
}

/** Which buttons a card shows. "Do it" hands the offer to Yuri's voice session, so it needs one. */
export function cardActions(s: SuggestionUI, voiceOn: boolean): { show: boolean; doIt: boolean } {
  return { show: !!s.sessionKey, doIt: voiceOn }
}
