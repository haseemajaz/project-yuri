const SENSITIVE = /token|secret|password|auth/i

/**
 * The argument keys shown on the approval card, recipient-ish first. A key that looks
 * like a credential is dropped here, at definition time, so it can never be shown even
 * if someone adds it to the list.
 */
export function summaryKeys(candidates: readonly string[]): string[] {
  return candidates.filter((k) => !SENSITIVE.test(k))
}

export const SUMMARY_KEYS: readonly string[] = summaryKeys([
  'to', 'cc', 'channel', 'channel_id', 'recipient', 'user', 'email', 'subject', 'title', 'repo', 'owner',
  'calendar', 'summary', 'start', 'message', 'text', 'body',
])
const QUOTED = new Set(['subject', 'title', 'summary', 'message', 'text', 'body'])
const MAX_VALUE = 60
const MAX_TOTAL = 160
const MAX_PARTS = 3

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** One-line, bounded description of a tool call for the approval card. */
export function describeAction(
  connectorName: string,
  tool: string,
  args: Record<string, unknown>,
): string {
  const parts: string[] = []
  for (const key of SUMMARY_KEYS) {
    if (parts.length >= MAX_PARTS) break
    const v = args?.[key]
    if (v === undefined || v === null || v === '') continue
    const raw = typeof v === 'string' ? v : JSON.stringify(v)
    const val = clip(raw.replace(/\s+/g, ' ').trim(), MAX_VALUE)
    parts.push(`${key} ${QUOTED.has(key) ? `"${val}"` : val}`)
  }
  const head = `${connectorName}: ${tool}`
  return clip(parts.length ? `${head} — ${parts.join(', ')}` : head, MAX_TOTAL)
}
