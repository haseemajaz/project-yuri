import { describe, expect, test } from 'vitest'
import { profileRules } from './permission-profiles'
import { YURI_MCP_ALLOW } from './brain-config'

describe('profileRules', () => {
  const ro = (E: 'deny' | 'ask') => [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'edit', resource: '*', effect: E },
    { action: 'write', resource: '*', effect: E },
    { action: 'subagent', resource: '*', effect: E },
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'external_directory', resource: '*', effect: 'ask' },
    { action: 'read', resource: '*.env*', effect: 'ask' },
    ...YURI_MCP_ALLOW,
  ]
  test('readonly profile', () => {
    expect(profileRules('readonly')).toEqual(ro('deny'))
  })
  test('default profile', () => {
    expect(profileRules('default')).toEqual([
      { action: 'external_directory', resource: '*', effect: 'ask' },
      { action: 'read', resource: '*.env*', effect: 'ask' },
      ...YURI_MCP_ALLOW,
    ])
  })
  test('routine-allow is readonly with edit/write/subagent asking, no deny', () => {
    const r = profileRules('routine-allow')
    expect(r).toEqual(ro('ask'))
    expect(r.filter((x) => x.effect === 'deny')).toEqual([])
  })
  test('summary profile denies every action', () => {
    // A roll-up reads only the text it is given: no tool, no MCP, so no card can ever ask.
    expect(profileRules('summary')).toEqual([{ action: '*', resource: '*', effect: 'deny' }])
  })
})
