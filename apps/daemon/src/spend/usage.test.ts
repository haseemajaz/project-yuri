import { describe, it, expect } from 'vitest'
import { fromOpencodeStep, fromClaudeResult, addUsage, ZERO_USAGE } from './usage'

describe('fromOpencodeStep', () => {
  it('reads cost, folds reasoning into out and cache read+write into cache', () => {
    expect(fromOpencodeStep({ cost: 0.0123, tokens: { input: 1000, output: 200, reasoning: 50, cache: { read: 300, write: 20 } } }))
      .toEqual({ costUsd: 0.0123, tokensIn: 1000, tokensOut: 250, tokensCache: 320 })
  })
  it('returns null without tokens', () => {
    expect(fromOpencodeStep({ cost: 1 })).toBeNull()
    expect(fromOpencodeStep(null)).toBeNull()
  })
})

describe('fromClaudeResult', () => {
  it('reads total_cost_usd and usage', () => {
    expect(fromClaudeResult({ type: 'result', total_cost_usd: 0.42, usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 5 } }))
      .toEqual({ costUsd: 0.42, tokensIn: 10, tokensOut: 20, tokensCache: 35 })
  })
  it('keeps tokens with a null cost when the CLI reports none', () => {
    expect(fromClaudeResult({ type: 'result', usage: { input_tokens: 1, output_tokens: 2 } }))
      .toEqual({ costUsd: null, tokensIn: 1, tokensOut: 2, tokensCache: 0 })
  })
  it('ignores other events', () => {
    expect(fromClaudeResult({ type: 'assistant' })).toBeNull()
  })
})

describe('addUsage', () => {
  it('a known cost wins over an unknown one', () => {
    expect(addUsage({ ...ZERO_USAGE, costUsd: null, tokensIn: 1 }, { ...ZERO_USAGE, costUsd: 0.5 }).costUsd).toBe(0.5)
    expect(addUsage({ ...ZERO_USAGE, costUsd: null }, { ...ZERO_USAGE, costUsd: null }).costUsd).toBeNull()
  })
})
