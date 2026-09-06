import { beforeEach, describe, expect, it } from 'vitest'
import { useConversationStore } from './conversation'

const reset = () => useConversationStore.getState().clearMessages()
const s = () => useConversationStore.getState()

describe('conversation thread', () => {
  beforeEach(reset)

  it('accumulates deltas from the live session into one line', () => {
    s().pushUserText('what')
    s().pushUserText('time is it')
    expect(s().userTranscript).toBe('what time is it')
    expect(s().messages).toHaveLength(0)
  })

  it('commits the previous turn when the other speaker starts', () => {
    // The speaker flipping is the ONLY signal the live session gives us that a
    // turn has ended — it never says "that was the end of it".
    s().pushUserText('what time is it')
    s().pushYuriText('half past four')
    expect(s().messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'what time is it' }),
    ])
    expect(s().userTranscript).toBe('')
    expect(s().yuriTranscript).toBe('half past four')
  })

  it('keeps a whole exchange in order', () => {
    s().pushUserText('hello')
    s().pushYuriText('hi')
    s().pushUserText('what is the time')
    s().pushYuriText('four')
    expect(s().messages.map((m) => [m.role, m.content])).toEqual([
      ['user', 'hello'],
      ['assistant', 'hi'],
      ['user', 'what is the time'],
    ])
    // The last thing said is still in flight, not yet committed.
    expect(s().yuriTranscript).toBe('four')
  })

  it('replaces rather than appends for a typed message', () => {
    // A typed message arrives whole and has already been echoed locally by the
    // sending window; appending would double it.
    s().pushUserText('draft one', true)
    s().pushUserText('draft one', true)
    expect(s().userTranscript).toBe('draft one')
  })

  it('never commits an empty or whitespace-only turn', () => {
    s().pushYuriText('   ')
    s().pushUserText('hello')
    expect(s().messages).toHaveLength(0)
  })

  it('trims committed content', () => {
    s().pushUserText('  spaced  ')
    s().pushYuriText('ok')
    expect(s().messages[0].content).toBe('spaced')
  })

  it('caps the thread so a long session cannot grow without bound', () => {
    for (let i = 0; i < 400; i++) {
      s().pushUserText(`u${i}`, true)
      s().pushYuriText(`y${i}`)
    }
    expect(s().messages.length).toBeLessThanOrEqual(120)
    // The cap drops the OLDEST, so the newest exchange must survive.
    expect(s().messages.at(-1)?.content).toBe('u399')
  })

  it('gives every committed turn a distinct id', () => {
    s().pushUserText('a')
    s().pushYuriText('b')
    s().pushUserText('c')
    const ids = s().messages.map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('clears everything on clearMessages', () => {
    s().pushUserText('a')
    s().pushYuriText('b')
    s().setEngagement('engaged')
    reset()
    expect(s().messages).toHaveLength(0)
    expect(s().userTranscript).toBe('')
    expect(s().yuriTranscript).toBe('')
    expect(s().engagement).toBe('passive')
  })
})
