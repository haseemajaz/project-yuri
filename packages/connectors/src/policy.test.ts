import { describe, it, expect } from 'vitest'
import { classifyTool, globMatch } from './policy.js'

describe('globMatch', () => {
  it('supports * only', () => {
    expect(globMatch('get_*', 'get_issue')).toBe(true)
    expect(globMatch('get_*', 'set_issue')).toBe(false)
    expect(globMatch('a.b', 'axb')).toBe(false)
    expect(globMatch('*', 'anything')).toBe(true)
  })
})

describe('classifyTool', () => {
  it('override wins over everything', () => {
    expect(
      classifyTool({
        tool: 'delete_x',
        override: 'free',
        manifestPolicy: { ask: ['delete_*'] },
        annotations: { destructiveHint: true },
      }),
    ).toBe('free')
  })
  it('manifest ask beats readOnlyHint', () => {
    expect(
      classifyTool({ tool: 'read_secret', manifestPolicy: { ask: ['read_*'] }, annotations: { readOnlyHint: true } }),
    ).toBe('ask')
  })
  it('manifest free applies when no ask glob matches', () => {
    expect(classifyTool({ tool: 'list_x', manifestPolicy: { free: ['list_*'] } })).toBe('free')
  })
  it('readOnlyHint true -> free', () => {
    expect(classifyTool({ tool: 't', annotations: { readOnlyHint: true } })).toBe('free')
  })
  it('destructiveHint true -> ask', () => {
    expect(classifyTool({ tool: 't', annotations: { destructiveHint: true } })).toBe('ask')
  })
  it('no annotations -> ask', () => {
    expect(classifyTool({ tool: 't' })).toBe('ask')
  })
})
