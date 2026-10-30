import { describe, expect, it } from 'vitest'
import { filterGroups, indexOfValue, nextActive, type SelectGroup } from './search-select'

const groups: SelectGroup[] = [
  { label: 'Anthropic', options: [{ value: 'anthropic::claude-sonnet-5-5', label: 'Claude Sonnet 5.5', hint: 'claude-sonnet-5-5' }] },
  { label: 'OpenCode Zen', options: [
    { value: 'opencode::nemotron-3.5-lightning-free', label: 'Nemotron 3.5 Lightning Free', hint: 'nemotron-3.5-lightning-free' },
    { value: 'opencode::a-model', label: 'a-model' },
  ] },
]

describe('filterGroups', () => {
  it('returns everything for an empty query', () => {
    expect(filterGroups(groups, '  ')).toEqual(groups)
  })

  it('matches label, hint and group label, case-insensitively, keeping group order', () => {
    expect(filterGroups(groups, 'LIGHTNING').map((g) => g.options.map((o) => o.value)))
      .toEqual([['opencode::nemotron-3.5-lightning-free']])
    expect(filterGroups(groups, 'sonnet-5')[0].label).toBe('Anthropic')
    // A provider name match keeps all of that provider's models.
    expect(filterGroups(groups, 'zen')[0].options).toHaveLength(2)
  })

  it('matches hidden keywords (a model id) without showing them', () => {
    const g: SelectGroup[] = [{ label: 'console-nvidia', options: [{ value: 'console-nvidia/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', keywords: 'console-nvidia/deepseek-v4.1-flash' }] }]
    expect(filterGroups(g, 'v4.1-flash')[0].options).toHaveLength(1)
    expect(filterGroups(g, 'v4.1-flash')[0].options[0].hint).toBeUndefined()
  })

  it('matches every word in any order, and drops empty groups', () => {
    expect(filterGroups(groups, 'free nemotron')[0].options[0].label).toBe('Nemotron 3.5 Lightning Free')
    expect(filterGroups(groups, 'nothing-like-this')).toEqual([])
  })
})

describe('nextActive', () => {
  it('moves by delta within the list', () => {
    expect(nextActive(0, 1, 3)).toBe(1)
    expect(nextActive(2, -1, 3)).toBe(1)
  })

  it('stops at the ends instead of wrapping', () => {
    expect(nextActive(2, 1, 3)).toBe(2)
    expect(nextActive(0, -1, 3)).toBe(0)
  })

  it('stays at 0 on an empty list — never -1', () => {
    expect(nextActive(0, 1, 0)).toBe(0)
    expect(nextActive(0, -1, 0)).toBe(0)
  })

  it('pulls an out-of-range index back into the list (it shrank under a query)', () => {
    expect(nextActive(9, 0, 3)).toBe(2)
  })
})

describe('indexOfValue', () => {
  it('finds the current choice across groups, for the highlight on open', () => {
    expect(indexOfValue(groups, groups[groups.length - 1].options[0].value)).toBe(
      groups.flatMap((g) => g.options).length - groups[groups.length - 1].options.length,
    )
  })

  it('falls back to the first option when the value is not listed', () => {
    expect(indexOfValue(groups, 'nope::nope')).toBe(0)
  })
})
