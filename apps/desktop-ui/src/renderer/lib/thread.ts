// The renderer's model of the one continuous conversation: day summaries
// plus the messages of the recent days, turned into the rows the Chat view draws.

export interface ThreadDay {
  day: string
  summary?: string
  messageCount: number
  archived: boolean
}

export interface ThreadMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  ts: number
  day: string
}

export type ThreadItem =
  | { kind: 'card'; day: string; label: string; summary?: string; messageCount: number }
  | { kind: 'divider'; day: string; label: 'Yesterday' | 'Today' }
  | { kind: 'message'; message: ThreadMessage }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Built from the key's own parts: a Date would re-read it in some zone and could shift the day. */
export function dayLabel(day: string): string {
  const [, m, d] = day.split('-').map(Number)
  return `${MONTHS[m - 1]} ${d}`
}

export function buildThreadItems(
  days: ThreadDay[],
  messages: ThreadMessage[],
  today: string,
  yesterday: string,
): ThreadItem[] {
  const items: ThreadItem[] = []
  for (const day of days) {
    if (day.day === today || day.day === yesterday) {
      const own = messages.filter((m) => m.day === day.day).sort((a, b) => a.ts - b.ts)
      if (own.length === 0) continue
      items.push({ kind: 'divider', day: day.day, label: day.day === today ? 'Today' : 'Yesterday' })
      for (const message of own) items.push({ kind: 'message', message })
    } else if (day.day < yesterday) {
      items.push({
        kind: 'card',
        day: day.day,
        label: dayLabel(day.day),
        summary: day.summary,
        messageCount: day.messageCount,
      })
    }
  }
  return items
}

interface ThreadSlice {
  days: ThreadDay[]
  messages: ThreadMessage[]
}

export function mergeThreadPage(prev: ThreadSlice, page: ThreadSlice, mode: 'replace' | 'prepend' | 'refresh'): ThreadSlice {
  if (mode === 'replace') {
    return {
      days: [...page.days].sort((a, b) => a.day.localeCompare(b.day)),
      messages: page.messages,
    }
  }
  const days = new Map<string, ThreadDay>()
  // A refresh page is fresher than what we hold; an older page never overlaps it.
  const ordered = mode === 'refresh' ? [...prev.days, ...page.days] : [...page.days, ...prev.days]
  for (const d of ordered) days.set(d.day, d)
  const seen = new Set<string>()
  const messages: ThreadMessage[] = []
  for (const msg of [...page.messages, ...prev.messages]) {
    if (seen.has(msg.id)) continue
    seen.add(msg.id)
    messages.push(msg)
  }
  return {
    days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    messages,
  }
}

/** Follow-along slack: a reader this close to the end is watching new turns, not reading back. */
const NEAR_BOTTOM_PX = 80

export function isNearBottom(el: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX
}
