import type { RecentSession, TranscriptEntry } from './host'

// Pure logic behind the session view's Files and History tabs.

export interface TouchedFile { file: string; changes: number; lastAt?: number }

/** Distinct files a session edited, most recently changed first, bounded so a huge session cannot flood the pane. */
export function filesTouched(entries: TranscriptEntry[], limit = 100): TouchedFile[] {
  const byFile = new Map<string, TouchedFile & { last: number }>()
  entries.forEach((e, i) => {
    if (!e.diff) return
    const prev = byFile.get(e.diff.file)
    byFile.set(e.diff.file, { file: e.diff.file, changes: (prev?.changes ?? 0) + 1, lastAt: e.at ?? prev?.lastAt, last: i })
  })
  return [...byFile.values()]
    .sort((a, b) => b.last - a.last)
    .slice(0, limit)
    .map(({ file, changes, lastAt }) => ({ file, changes, ...(lastAt !== undefined ? { lastAt } : {}) }))
}

/** Past sessions of any agent in this session's folder, newest first, without the session itself. */
export function sessionHistory(recent: RecentSession[], session: { cwd?: string; agent: string; sessionId?: string }): RecentSession[] {
  if (!session.cwd) return []
  return recent
    .filter((r) => r.cwd === session.cwd && !(r.agent === session.agent && r.sessionId === session.sessionId))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}
