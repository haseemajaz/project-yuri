/**
 * Shared by apps/desktop-ui/src/renderer/lib/approval-groups.test.ts AND apps/daemon/src/approval-burst.test.ts,
 * so the two approvalGroupKey copies cannot drift. Each case: the request fields the key reads, and the exact key.
 * Plain data, no imports, so the daemon's test can load it across the app boundary.
 */
export interface ApprovalKeyCase {
  name: string
  req: { id: string; sessionId: string; kind?: string; who?: string; job?: { id: string } }
  key: string
}

export const APPROVAL_KEY_CASES: ApprovalKeyCase[] = [
  { name: 'opencode think/job request: by session', req: {id: 'per_1', sessionId: 'ses_a', kind: 'bash'}, key: 'opencode|s:ses_a'},
  { name: 'opencode job request with its job: still by session', req: {id: 'per_2', sessionId: 'ses_a', kind: 'bash', job: {id: 'job_x'}}, key: 'opencode|s:ses_a'},
  { name: 'user’s Claude Code session (aw-)', req: {id: 'aw-1', sessionId: 's1', kind: 'agent', who: 'Claude Code'}, key: 'Claude Code|s:s1'},
  { name: 'user’s OpenCode session, same id as a Claude one', req: {id: 'aw-2', sessionId: 's1', kind: 'agent', who: 'OpenCode'}, key: 'OpenCode|s:s1'},
  { name: 'Claude Code job prompt card: by job', req: {id: 'yuri-conn-1', sessionId: '', kind: 'agent_shell', who: 'Claude Code', job: {id: 'job_1'}}, key: 'Claude Code|j:job_1'},
  { name: 'agy job card: by job', req: {id: 'yuri-conn-2', sessionId: '', kind: 'agent_shell', who: 'Antigravity', job: {id: 'job_2'}}, key: 'Antigravity|j:job_2'},
  { name: 'connector write from her opencode session: by that session', req: {id: 'yuri-conn-3', sessionId: 'ses_b', kind: 'connector_write', who: 'opencode'}, key: 'opencode|s:ses_b'},
  { name: 'connector write from a Claude Code job (hint): by job', req: {id: 'yuri-conn-4', sessionId: '', kind: 'connector_write', who: 'Claude Code', job: {id: 'job_1'}}, key: 'Claude Code|j:job_1'},
  { name: 'connector write by voice (consumer Yuri): never grouped', req: {id: 'yuri-conn-5', sessionId: '', kind: 'connector_write', who: 'Yuri'}, key: 'Yuri|id:yuri-conn-5'},
  { name: 'connector write by the user’s own agent (yours), no session: never grouped', req: {id: 'yuri-conn-6', sessionId: '', kind: 'connector_write', who: 'Claude Code (yours)'}, key: 'Claude Code (yours)|id:yuri-conn-6'},
  { name: 'Claude Code card with no known job: never grouped', req: {id: 'yuri-conn-7', sessionId: '', kind: 'agent_shell', who: 'Claude Code'}, key: 'Claude Code|id:yuri-conn-7'},
  { name: 'Yuri’s own direct-tool approval: all together', req: {id: 'yuri-1', sessionId: '', kind: 'write_outside_projects', who: 'Yuri'}, key: 'Yuri'},
  { name: 'turning on allow-changes needs a deliberate yes: alone', req: {id: 'yuri-2', sessionId: '', kind: 'routine_allow_changes', who: 'Yuri'}, key: 'Yuri|id:yuri-2'},
  { name: 'destructive shell needs a deliberate yes: alone', req: {id: 'yuri-3', sessionId: '', kind: 'destructive_shell', who: 'Yuri'}, key: 'Yuri|id:yuri-3'},
  { name: 'specialist rights need a deliberate yes: alone', req: {id: 'yuri-sr-1', sessionId: '', kind: 'specialist_rights', who: 'Yuri'}, key: 'Yuri|id:yuri-sr-1'},
  { name: 'starting work over the daily budget needs a deliberate yes: alone, even with a job', req: {id: 'yuri-4', sessionId: '', kind: 'over_budget', who: 'Yuri', job: {id: 'job_9'}}, key: 'Yuri|id:yuri-4'},
  { name: 'harness proposal needs a deliberate yes: alone', req: {id: 'yuri-5', sessionId: '', kind: 'harness_proposal', who: 'Yuri'}, key: 'Yuri|id:yuri-5'},
  { name: 'a rewrite of her own playbook needs a deliberate yes: alone', req: {id: 'yuri-sc-1', sessionId: '', kind: 'self_change', who: 'Yuri'}, key: 'Yuri|id:yuri-sc-1'},
]
