import { describe, expect, it } from 'vitest'
import { offerToPrefill } from './imports'
import type { SpecialistImportUI } from '../../stores/specialists'

const offer = (over: Partial<SpecialistImportUI> = {}): SpecialistImportUI => ({
  path: '/agents/reviewer.md', kind: 'claude-agent', name: 'Reviewer', description: 'Reviews code',
  body: 'Review carefully', sha256: 'abc', duplicateOf: [], ...over,
})

describe('offerToPrefill', () => {
  it('maps Claude offers to a read-only specialist and clips goodAt to 160 characters', () => {
    const result = offerToPrefill(offer({ description: 'x'.repeat(180) }))
    expect(result).toMatchObject({ agent: 'claude', name: 'Reviewer', goodAt: 'x'.repeat(160), instructions: 'Review carefully', permission: 'readonly' })
    expect(result.source).toEqual({ kind: 'claude-agent', path: '/agents/reviewer.md', sha256: 'abc' })
  })

  it('maps OpenCode agent offers and preserves an optional model', () => {
    expect(offerToPrefill(offer({ kind: 'opencode-agent', model: 'openai/gpt-4.1' })))
      .toMatchObject({ agent: 'opencode', model: 'openai/gpt-4.1', permission: 'readonly' })
  })

  it('uses ask when the imported agent cannot enforce read-only', () => {
    expect(offerToPrefill(offer({ kind: 'opencode-agent' }), false))
      .toMatchObject({ agent: 'opencode', permission: 'ask' })
  })
})
