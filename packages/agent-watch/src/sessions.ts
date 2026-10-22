// Pure helpers over the session list: how it is grouped, what the folded notch counts,
// and which changes deserve a banner.
import type { NotchSession, SessionState } from './types.js'

export const YURI_GROUP_KEY = 'yuri'
export const BANNER_MS = 20_000

export interface SessionGroup { key: string; title: string; sessions: NotchSession[] }

function newestFirst(a: NotchSession, b: NotchSession): number {
  return b.updatedAt - a.updatedAt
}

/** Asking sessions first (they need the user), then the most recently active. */
function byAttention(a: NotchSession, b: NotchSession): number {
  const ask = Number(b.pending.length > 0) - Number(a.pending.length > 0)
  return ask || newestFirst(a, b)
}

export function groupSessions(sessions: NotchSession[]): SessionGroup[] {
  const yuri: NotchSession[] = []
  const user = new Map<string, NotchSession[]>()
  for (const s of sessions) {
    if (s.source === 'yuri') { yuri.push(s); continue }
    const key = `${s.where ?? 'Terminal'} › ${s.folder ?? '~'}`
    const list = user.get(key)
    if (list) list.push(s)
    else user.set(key, [s])
  }

  const groups: SessionGroup[] = [...user].map(([key, list]) => ({ key, title: key, sessions: list.sort(byAttention) }))
  const newest = (g: SessionGroup) => Math.max(...g.sessions.map((s) => s.updatedAt))
  groups.sort((a, b) => newest(b) - newest(a))

  if (yuri.length) groups.unshift({ key: YURI_GROUP_KEY, title: "Yuri's jobs", sessions: yuri.sort(byAttention) })
  return groups
}

export type CountKey = 'asks' | 'working' | 'idle' | 'done' | 'error'

const COUNTED: Record<SessionState, CountKey> = {
  asks: 'asks', working: 'working', waiting: 'idle', idle: 'idle',
  not_responding: 'idle', done: 'done', error: 'error',
}

export function stateCounts(sessions: NotchSession[]): Record<CountKey, number> {
  const counts: Record<CountKey, number> = { asks: 0, working: 0, idle: 0, done: 0, error: 0 }
  for (const s of sessions) counts[s.pending.length > 0 ? 'asks' : COUNTED[s.state]]++
  return counts
}

export interface BannerItem {
  key: string
  sessionId: string
  kind: 'asks' | 'done' | 'error'
  title: string
  line: string
}

/**
 * What changed between two snapshots that the user should hear about: every request
 * that newly appeared, and every session that just finished or failed. A session that
 * is already done when first seen is history, not news.
 */
export function bannerFor(prev: NotchSession[], next: NotchSession[]): BannerItem[] {
  const seenRequests = new Set(prev.flatMap((s) => s.pending.map((r) => r.id)))
  const prevState = new Map(prev.map((s) => [s.id, s.state]))
  const items: BannerItem[] = []

  for (const s of next) {
    for (const r of s.pending) {
      if (!seenRequests.has(r.id)) items.push({ key: r.id, sessionId: s.id, kind: 'asks', title: s.name, line: r.title })
    }
    const was = prevState.get(s.id)
    if ((s.state === 'done' || s.state === 'error') && was !== undefined && was !== s.state) {
      items.push({ key: `${s.id}:${s.state}`, sessionId: s.id, kind: s.state, title: s.name, line: s.activity ?? '' })
    }
  }
  return items
}
