import { describe, expect, it } from 'vitest'
import { capabilitiesFor } from './capabilities.js'

const TERM = 'w0t0p0:A22C4630-1111-2222-3333-444455556666'

describe('capabilitiesFor', () => {
  it('claude: send iterm only with a usable term', () => {
    expect(capabilitiesFor('claude', { term: TERM })).toEqual({ watch: true, approve: true, send: 'iterm', launch: true, reachYuri: true })
    expect(capabilitiesFor('claude', {}).send).toBe(false)
    expect(capabilitiesFor('claude').send).toBe(false)
    expect(capabilitiesFor('claude', { term: 'junk' }).send).toBe(false)
  })
  it('opencode: server when viaServer, else iterm by term', () => {
    expect(capabilitiesFor('opencode', { viaServer: true }).send).toBe('server')
    expect(capabilitiesFor('opencode', { viaServer: true, term: TERM }).send).toBe('server')
    expect(capabilitiesFor('opencode', { term: TERM }).send).toBe('iterm')
    expect(capabilitiesFor('opencode', {}).send).toBe(false)
    expect(capabilitiesFor('opencode', { term: TERM })).toMatchObject({ launch: true, reachYuri: true })
  })
  it('hermes: watch only (no approvals), iterm by term, no reachYuri', () => {
    expect(capabilitiesFor('hermes', { term: TERM })).toEqual({ watch: true, approve: false, send: 'iterm', launch: true, reachYuri: false })
    expect(capabilitiesFor('hermes', {})).toEqual({ watch: true, approve: false, send: false, launch: true, reachYuri: false })
    expect(capabilitiesFor('hermes', { viaServer: true, term: TERM }).send).toBe('iterm')
  })
  it('antigravity: iterm, no reachYuri', () => {
    expect(capabilitiesFor('antigravity', { term: TERM })).toEqual({ watch: true, approve: true, send: 'iterm', launch: true, reachYuri: false })
    expect(capabilitiesFor('antigravity', {}).send).toBe(false)
  })
})
