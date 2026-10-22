import { describe, expect, it } from 'vitest'
import type { RecentSession, TranscriptEntry } from './host'
import { filesTouched, sessionHistory } from './session-files'

const edit = (file: string, at?: number): TranscriptEntry => ({ role: 'tool', text: 'edit', tool: 'Edit', diff: { file, after: 'x' }, ...(at !== undefined ? { at } : {}) })
const say = (text: string): TranscriptEntry => ({ role: 'assistant', text })

describe('filesTouched', () => {
  it('is empty with no diffs', () => {
    expect(filesTouched([say('hi')])).toEqual([])
  })
  it('dedupes files and counts every change', () => {
    const out = filesTouched([edit('/a.ts'), edit('/b.ts'), edit('/a.ts'), say('x'), edit('/a.ts')])
    expect(out.find((f) => f.file === '/a.ts')?.changes).toBe(3)
    expect(out.find((f) => f.file === '/b.ts')?.changes).toBe(1)
    expect(out).toHaveLength(2)
  })
  it('orders by last change, newest first, and reports lastAt', () => {
    const out = filesTouched([edit('/a.ts', 10), edit('/b.ts', 20), edit('/a.ts', 30), edit('/c.ts')])
    expect(out.map((f) => f.file)).toEqual(['/c.ts', '/a.ts', '/b.ts'])
    expect(out[1].lastAt).toBe(30)
    expect(out[0].lastAt).toBeUndefined()
  })
  it('caps at 100 files, keeping the most recently changed, with 500 edits', () => {
    const entries = Array.from({ length: 500 }, (_, i) => edit(`/f${i % 250}.ts`, i))
    const out = filesTouched(entries)
    expect(out).toHaveLength(100)
    expect(out[0].file).toBe('/f249.ts')
    expect(new Set(out.map((f) => f.file)).size).toBe(100)
  })
  it('honours a custom limit', () => {
    expect(filesTouched([edit('/a'), edit('/b'), edit('/c')], 2).map((f) => f.file)).toEqual(['/c', '/b'])
  })
})

const rs = (agent: RecentSession['agent'], sessionId: string, cwd: string | undefined, updatedAt: number): RecentSession => ({ agent, sessionId, title: sessionId, cwd, updatedAt })

describe('sessionHistory', () => {
  const recent = [rs('claude', 'a', '/p', 5), rs('opencode', 'b', '/p', 9), rs('claude', 'c', '/q', 7), rs('claude', 'd', undefined, 8), rs('claude', 'me', '/p', 10)]
  it('keeps the same folder, any agent, newest first, excluding the session itself', () => {
    expect(sessionHistory(recent, { cwd: '/p', agent: 'claude', sessionId: 'me' }).map((r) => r.sessionId)).toEqual(['b', 'a'])
  })
  it('does not exclude another agent that shares the id', () => {
    expect(sessionHistory(recent, { cwd: '/p', agent: 'opencode', sessionId: 'me' }).map((r) => r.sessionId)).toEqual(['me', 'b', 'a'])
  })
  it('is empty when the session has no folder', () => {
    expect(sessionHistory(recent, { agent: 'claude' })).toEqual([])
  })
})
