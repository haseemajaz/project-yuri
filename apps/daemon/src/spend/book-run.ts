import type { SpendRecord } from './ledger'
import type { Usage } from './usage'

/**
 * Runs one of her own jobs that does not go through the job manager (a project study) and books
 * what it cost once it settles, success or not, on the brain that ran it (`onRoute`, as the router
 * reports it; opencode until then). A run that never got a session spent nothing and is not booked.
 */
export async function runBooked(
  run: (onSession: (sessionId: string) => void, onRoute: (r: { agent: string; label: string | null }) => void) => Promise<string>,
  deps: {
    label: string
    takeUsage: (sessionIds: string[]) => Usage | null
    record: (r: SpendRecord) => void
  },
): Promise<string> {
  let sid: string | null = null
  let agent = 'opencode'
  let route: string | null = null
  try {
    return await run((id) => { sid = id }, (r) => { agent = r.agent; route = r.label })
  } finally {
    if (sid) {
      try {
        // A study on one of her CLI brains is her own brain's job (R35); opencode's stays 'job'.
        deps.record({ source: agent === 'opencode' ? 'job' : 'brain-job', agent, refId: sid, label: deps.label + (route ? ` · ${route}` : ''), usage: deps.takeUsage([sid]) })
      } catch (e) {
        console.error('[YURI:spend] booking a run failed:', e)
      }
    }
  }
}
