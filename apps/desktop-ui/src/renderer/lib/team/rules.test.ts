import { describe, expect, it } from 'vitest'
import { kindLabel, scopeLabel, KIND_LABELS, KIND_PLACEHOLDERS, type RuleKind } from './rules'

describe('rules helper functions', () => {
  it('returns human-readable kind labels for all kinds', () => {
    expect(kindLabel('shell')).toBe('Command')
    expect(kindLabel('edit')).toBe('Edit folder')
    expect(kindLabel('read')).toBe('Read folder')
    expect(kindLabel('connector')).toBe('Connector tool')
    expect(kindLabel('other')).toBe('Other tool')
    expect(kindLabel('guidance')).toBe('Guidance')
    expect(kindLabel('unknown_kind')).toBe('unknown_kind')
  })

  it('has placeholders for all valid kinds', () => {
    const kinds: RuleKind[] = ['shell', 'edit', 'read', 'connector', 'other', 'guidance']
    for (const k of kinds) {
      expect(KIND_PLACEHOLDERS[k]).toBeDefined()
      expect(KIND_LABELS[k]).toBeDefined()
    }
  })

  it('formats scope labels correctly', () => {
    const specialists = [
      { id: 'spec-1', name: 'Code reviewer' },
      { id: 'spec-2', name: 'Researcher' },
    ]

    // Unscoped
    expect(scopeLabel(null, specialists)).toBe('All specialists')
    expect(scopeLabel(undefined, specialists)).toBe('All specialists')
    expect(scopeLabel('', specialists)).toBe('All specialists')

    // Scoped to existing specialist
    expect(scopeLabel('spec-1', specialists)).toBe('Code reviewer')
    expect(scopeLabel('spec-2', specialists)).toBe('Researcher')

    // Scoped to removed specialist
    expect(scopeLabel('spec-unknown', specialists)).toBe('a removed specialist')
  })
})
