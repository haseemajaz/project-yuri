import type { NotchSession } from '@yuri/agent-watch'

// Pure helpers behind the notch's Recent tab and usage strip.

/** A past session as the daemon's `agent_recent` lists it. */
export interface RecentRow {
  agent: 'claude' | 'opencode' | 'antigravity' | 'hermes'
  sessionId: string
  title: string
  cwd?: string
  updatedAt: number
}

export const AGENT_LABEL: Record<string, string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes' }

/** Plain case-insensitive substring over title, folder and agent label; never a regex, so `(` or `\` is just text. */
export function filterRecent<T extends Pick<RecentRow, 'agent' | 'title' | 'cwd'>>(list: T[], query: string): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return list
  return list.filter((r) => `${r.title}\n${r.cwd ?? ''}\n${AGENT_LABEL[r.agent] ?? r.agent}`.toLowerCase().includes(q))
}

export function relativeTime(at: number, now: number): string {
  const s = Math.floor((now - at) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86_400)}d ago`
}

export const CLAUDE_LIMITS_NOTE = "Claude limits aren't available"

/** The slice of the daemon's usage snapshot the strip reads. */
export interface UsageSnapshotLike {
  cooldownUntil: number
  models: Array<{ provider: string; model: string; role?: string; requests: number; limit: number | null }>
  geminiKeys?: Array<{ coolingModels: string[] }>
}

export interface UsageBucket { id: string; label: string; used: number; limit: number | null; coolingDown: boolean }
export interface UsageStripModel {
  gemini: UsageBucket[]
  claudeNote: string
  contexts: Array<{ id: string; name: string; tokens: number }>
}

/** 84_000 -> "84k"; under a thousand stays exact. */
export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

/**
 * Daemon roles (usage-meter): wake, classifier, memory, embeddings, voice. A cooldown applies per
 * (key, model): a bucket is cooling only when EVERY key is cooling that model, so the Live voice
 * model and the other buckets are never marked by a different model's 429.
 */
export function usageStripModel(snapshot: UsageSnapshotLike | null, sessions: NotchSession[], _now: number): UsageStripModel {
  const keys = snapshot?.geminiKeys ?? []
  const rows = (snapshot?.models ?? []).filter((m) => m.provider === 'gemini')
  const perRole = new Map<string, number>()
  for (const m of rows) if (m.role) perRole.set(m.role, (perRole.get(m.role) ?? 0) + 1)
  const gemini = rows.map((m) => ({
    id: `${m.provider}/${m.model}`,
    // Several models can share one role (the gate pool): say which one this chip is.
    label: !m.role ? m.model : (perRole.get(m.role) ?? 0) > 1 ? `${m.role} · ${m.model}` : m.role,
    used: m.requests,
    // The Live voice model has no 20/day cap, so its chip never shows a limit.
    limit: m.role === 'voice' ? null : m.limit,
    coolingDown: keys.length > 0 && keys.every((k) => k.coolingModels.includes(m.model)),
  }))
  const contexts = sessions
    .filter((s) => s.agent === 'claude' && s.contextTokens !== undefined)
    .map((s) => ({ id: s.id, name: s.name, tokens: s.contextTokens! }))
  return { gemini, claudeNote: CLAUDE_LIMITS_NOTE, contexts }
}
