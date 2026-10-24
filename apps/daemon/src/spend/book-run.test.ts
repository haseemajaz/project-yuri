import { describe, expect, it, vi } from 'vitest'
import { runBooked } from './book-run'

const usage = { costUsd: 0.12, tokensIn: 100, tokensOut: 20, tokensCache: 0 }

describe('runBooked', () => {
  it('books a settled run under its session id with the taken usage', async () => {
    const record = vi.fn()
    const takeUsage = vi.fn(() => usage)
    const out = await runBooked(async (onSession) => { onSession('ses_1'); return 'notes' }, { label: 'Study yuri', takeUsage, record })
    expect(out).toBe('notes')
    expect(takeUsage).toHaveBeenCalledWith(['ses_1'])
    expect(record).toHaveBeenCalledWith({ source: 'job', agent: 'opencode', refId: 'ses_1', label: 'Study yuri', usage })
  })

  it('books a failed run too, and still throws', async () => {
    const record = vi.fn()
    await expect(runBooked(async (onSession) => { onSession('ses_2'); throw new Error('boom') }, { label: 'Study x', takeUsage: () => null, record }))
      .rejects.toThrow('boom')
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ refId: 'ses_2', usage: null }))
  })

  it('books nothing when the run never got a session', async () => {
    const record = vi.fn()
    await expect(runBooked(async () => { throw new Error('no server') }, { label: 'Study x', takeUsage: () => null, record }))
      .rejects.toThrow('no server')
    expect(record).not.toHaveBeenCalled()
  })
})
