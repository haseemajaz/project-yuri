import { describe, it, expect, vi } from 'vitest'
import { saveMemoryFor, SCHEDULE_REFUSAL } from './save-memory'

const deps = () => ({
  embed: vi.fn(async () => [0.1]),
  add: vi.fn((key: string, content: string, type: string) => ({ id: 'm1', key, content, type })),
})

describe('saveMemoryFor', () => {
  it('embeds then stores', async () => {
    const d = deps()
    const r = await saveMemoryFor('likes tea', 'tea', 'preference', d)
    expect(r).toEqual({ ok: true, memory: { id: 'm1', key: 'tea', content: 'likes tea', type: 'preference' } })
    expect(d.embed).toHaveBeenCalledWith('likes tea')
    expect(d.add).toHaveBeenCalledWith('tea', 'likes tea', 'preference', undefined, [0.1])
  })
  it('refuses a scheduled request for preference/task, not for fact', async () => {
    const d = deps()
    const text = 'Every morning at 9 check my mail'
    expect(await saveMemoryFor(text, 'k', 'task', d)).toEqual({ ok: false, error: SCHEDULE_REFUSAL })
    expect(await saveMemoryFor(text, 'k', 'preference', d)).toEqual({ ok: false, error: SCHEDULE_REFUSAL })
    expect(d.add).not.toHaveBeenCalled()
    expect((await saveMemoryFor(text, 'k', 'fact', d)).ok).toBe(true)
  })
})
