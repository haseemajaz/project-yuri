import { describe, expect, it } from 'vitest'
import { addSuggestion, cardActions, markRated, parseSuggestion, resolveSuggestion, type SuggestionUI } from './suggestions'

const s = (id: string, over: Partial<SuggestionUI> = {}): SuggestionUI => ({
  id, detector: 'repeated-failure', title: 'Claude Code keeps failing', detail: 'It errored 3 times.',
  evidence: 'Claude Code hit an error: build failed', sessionKey: 'claude:s1', ts: 1, rated: false, ...over,
})

describe('suggestion card state', () => {
  it('adds by id, keeping a replayed card where it is (no remount, no duplicate)', () => {
    const one = addSuggestion([], s('a'))
    const two = addSuggestion(one, s('b'))
    expect(addSuggestion(two, s('a', { title: 'changed' })).map((x) => [x.id, x.title])).toEqual([['a', 'Claude Code keeps failing'], ['b', 'Claude Code keeps failing']])
  })

  it('resolving removes the card; an unknown id changes nothing', () => {
    const list = [s('a'), s('b')]
    expect(resolveSuggestion(list, 'a').map((x) => x.id)).toEqual(['b'])
    expect(resolveSuggestion(list, 'zzz')).toBe(list)
  })

  it('rating once hides the helpful/not-helpful row but keeps the card', () => {
    expect(markRated([s('a')], 'a')).toEqual([s('a', { rated: true })])
  })

  it('Show me only for a card about an agent session; Do it needs voice on', () => {
    expect(cardActions(s('a'), true)).toEqual({ show: true, doIt: true })
    expect(cardActions(s('a', { sessionKey: undefined }), false)).toEqual({ show: false, doIt: false })
  })

  it('parses only well-formed daemon payloads', () => {
    expect(parseSuggestion({ id: 'sug_1', detector: 'long-stall', title: 't', detail: 'd', evidence: 'e', ts: 5 })).toMatchObject({ id: 'sug_1', rated: false })
    expect(parseSuggestion({ id: 3 })).toBeNull()
    expect(parseSuggestion(null)).toBeNull()
  })
})
