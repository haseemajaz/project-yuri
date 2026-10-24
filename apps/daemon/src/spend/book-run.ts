import type { SpendRecord } from './ledger'
import type { Usage } from './usage'

/**
 * Runs an opencode job that does not go through the job manager (a project study) and books what
 * it cost once it settles, success or not. A run that never got a session spent nothing and is not
 * booked at all.
 */
export async function runBooked(
  run: (onSession: (sessionId: string) => void) => Promise<string>,
  deps: {
    label: string
    takeUsage: (sessionIds: string[]) => Usage | null
    record: (r: SpendRecord) => void
  },
): Promise<string> {
  let sid: string | null = null
  try {
    return await run((id) => { sid = id })
  } finally {
    if (sid) {
      try {
        deps.record({ source: 'job', agent: 'opencode', refId: sid, label: deps.label, usage: deps.takeUsage([sid]) })
      } catch (e) {
        console.error('[YURI:spend] booking a run failed:', e)
      }
    }
  }
}
