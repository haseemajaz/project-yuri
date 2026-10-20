import { describe, expect, it } from 'vitest'
import { thinkerStatusMessage } from './thinker-status'
import type { SharedServerState } from './opencode-server'

const status = { state: 'ready', binary: '/usr/bin/opencode' } as const
const state: SharedServerState = {
  pid: 1, port: 4196, url: 'http://127.0.0.1:4196', version: '1.18.34', instanceId: 'x', startedAt: 1,
}

describe('thinkerStatusMessage', () => {
  it('carries the attach command when the shared server state exists', () => {
    expect(thinkerStatusMessage(status, state, '/home/u')).toEqual({
      type: 'thinker_status',
      status,
      // The password rides in opencode attach's env default, never in its argv.
      attach: 'OPENCODE_SERVER_PASSWORD="$(cat /home/u/.yuri/opencode-server.password)" opencode attach http://127.0.0.1:4196 --dir "$PWD"',
    })
  })
  it('omits the attach key without state', () => {
    const m = thinkerStatusMessage(status, null, '/home/u')
    expect(m).toEqual({ type: 'thinker_status', status })
    expect('attach' in m).toBe(false)
  })
})
