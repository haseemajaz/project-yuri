import { beforeEach, describe, expect, it } from 'vitest'
import { parseAgyHookStatus, useAgentsStore } from './agents'

describe('agy hook status', () => {
  beforeEach(() => useAgentsStore.setState({ agyHook: null }))

  it('parses a status message with its plan summary', () => {
    expect(parseAgyHookStatus({ status: 'not_installed', plan: { summary: ['a', 'b'], alreadyInstalled: false } }))
      .toEqual({ status: 'not_installed', summary: ['a', 'b'] })
  })

  it('rejects junk and keeps the last good state', () => {
    expect(parseAgyHookStatus({ status: 'weird' })).toBeNull()
    const s = useAgentsStore.getState()
    s.setAgyHook({ status: 'installed', plan: { summary: ['x'] } })
    s.setAgyHook({ status: 42 })
    expect(useAgentsStore.getState().agyHook).toEqual({ status: 'installed', summary: ['x'] })
  })

  it('tolerates a missing plan', () => {
    useAgentsStore.getState().setAgyHook({ status: 'outdated' })
    expect(useAgentsStore.getState().agyHook).toEqual({ status: 'outdated', summary: [] })
  })
})
