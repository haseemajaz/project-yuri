import type { ActivityEvent } from '../stores/activity'

/** Whether an entry has anything worth expanding. */
export function hasDebug(e: ActivityEvent): boolean {
  const d = e.debug
  return !!d && !!(d.error || d.output || d.trace?.length || d.logFile || (d.facts && Object.keys(d.facts).length))
}

/**
 * One entry as plain text, for "Copy details": everything needed to report or
 * debug it in one paste, in a fixed order — what happened, why, the facts, what
 * was tried, what it printed, and where the full log is.
 */
export function debugText(e: ActivityEvent): string {
  const d = e.debug ?? {}
  const out: string[] = [
    `${e.title} — ${e.status}`,
    new Date(e.ts).toISOString(),
  ]
  if (e.detail) out.push(e.detail)
  if (d.error) out.push('', 'Error:', d.error)
  if (d.facts && Object.keys(d.facts).length) {
    out.push('', 'Facts:')
    for (const [k, v] of Object.entries(d.facts)) out.push(`  ${k}: ${v}`)
  }
  if (d.trace?.length) out.push('', 'Trace:', ...d.trace.map((l, i) => `  ${i + 1}. ${l}`))
  if (d.output) out.push('', 'Output (tail):', d.output)
  if (d.logFile) out.push('', `Log: ${d.logFile}`)
  return out.join('\n')
}
