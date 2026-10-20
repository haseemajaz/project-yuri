// The one shape every agent session takes in the notch, whoever started it: Yuri's own
// jobs and the user's terminal sessions alike, so the UI never branches on the source.

export type AgentKind = 'yuri' | 'opencode' | 'claude' | 'antigravity'

export type SessionState = 'working' | 'waiting' | 'asks' | 'idle' | 'done' | 'error' | 'not_responding'

export interface RequestChoice {
  id: string
  label: string
  /** The choice ↩ picks. */
  primary?: boolean
}

/** Something a session is waiting on the user for. */
export interface PendingRequest {
  id: string
  kind: 'approval' | 'question'
  title: string
  detail?: string
  choices: RequestChoice[]
  askedAt: number
}

export interface NotchSession {
  id: string
  agent: AgentKind
  source: 'yuri' | 'user'
  name: string
  folder?: string
  /** Where it runs, for grouping and the row ("iTerm"). */
  where?: string
  state: SessionState
  activity?: string
  model?: string
  effort?: string
  contextPct?: number
  pending: PendingRequest[]
  startedAt: number
  updatedAt: number
}
