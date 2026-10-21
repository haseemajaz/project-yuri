import { describe, expect, it } from 'vitest'
import type { NotchSession } from '@yuri/agent-watch'
import type { ActionResult, PendingAction, WatchAgentId, WatchAgentStatus } from './host'
import {
  changeEntries, diffLines, itermStatusText, knownFolders, newSessionAgents, observePending, observeResult, ownedPending, proposeOwned,
  actionTarget, reachLine, stripsFor, visibleResult, voicePending, type Ownership,
  transcriptPollPlan, activityLine, nearBottom, sendConfirmed,
} from './session-view'

const pa = (id: string): PendingAction => ({ id, action: { type: 'start', agent: 'claude', cwd: '/x' }, summary: 's', createdAt: 1, expiresAt: 2 })
const none: Ownership = { mine: [], claimed: [], expectResult: false }

describe('diffLines', () => {
  it('renders before as - lines and after as + lines', () => {
    expect(diffLines({ file: 'a', before: 'x\ny', after: 'z' })).toEqual([
      { sign: '-', text: 'x' }, { sign: '-', text: 'y' }, { sign: '+', text: 'z' },
    ])
  })
  it('handles one-sided diffs and empties', () => {
    expect(diffLines({ file: 'a', after: 'new' })).toEqual([{ sign: '+', text: 'new' }])
    expect(diffLines({ file: 'a', before: '' , after: '' })).toEqual([])
  })
  it('caps very long diffs with a note', () => {
    const big = Array.from({ length: 500 }, (_, i) => `l${i}`).join('\n')
    const out = diffLines({ file: 'a', after: big })
    expect(out.length).toBe(201)
    expect(out[200].text).toMatch(/300 more/)
  })
})

describe('changeEntries', () => {
  it('keeps only entries with a diff', () => {
    const r = changeEntries([{ role: 'user', text: 'hi' }, { role: 'tool', text: 'edit', diff: { file: 'f', after: 'q' } }])
    expect(r).toHaveLength(1)
    expect(r[0].file).toBe('f')
    expect(r[0].lines).toEqual([{ sign: '+', text: 'q' }])
  })
})

describe('ownership: exactly the pending ids returned to this window', () => {
  const ok = (id: string): ActionResult => ({ ok: true, id, message: 'Waiting for your yes.' })
  it('claims the pending id its own proposal returned', () => {
    let o = proposeOwned(none)
    o = observeResult(o, ok('p1'))
    expect(o.mine).toEqual(['p1'])
    expect(ownedPending(o, [pa('p1'), pa('other')]).map((p) => p.id)).toEqual(['p1'])
  })
  it('never claims another window\'s pending, however it arrives', () => {
    let o = proposeOwned(none)
    o = observePending(o, [pa('theirs')])
    expect(o.mine).toEqual([])
    expect(ownedPending(o, [pa('theirs')])).toEqual([])
  })
  it('a refusal does not leak ownership to the next pending', () => {
    let o = proposeOwned(none)
    o = observeResult(o, { ok: false, reason: 'typing', message: 'm' })
    o = observePending(o, [pa('later')])
    expect(o.mine).toEqual([])
  })
  it('a window that never proposed claims nothing from a result', () => {
    expect(observeResult(none, ok('p1')).mine).toEqual([])
  })
  it('forgets ids that are no longer pending but keeps matching their late result', () => {
    let o = observeResult(proposeOwned(none), ok('a'))
    o = observePending(o, [])
    expect(o.mine).toEqual([])
    expect(o.claimed).toEqual(['a'])
  })
  it('shows a result only for an id this window owns, or an id-less one it is waiting on', () => {
    const fail: ActionResult = { ok: false, reason: 'typing', message: 'm', action: { type: 'send', sessionKey: 'k', text: 't' } }
    expect(visibleResult(none, fail, 'k')).toBeNull()
    expect(visibleResult({ ...none, expectResult: true }, fail, 'k')).toBe(fail)
    expect(visibleResult({ ...none, claimed: ['a'] }, { ...fail, id: 'a' }, 'k')).not.toBeNull()
    expect(visibleResult({ ...none, claimed: ['a'] }, { ...fail, id: 'b' }, 'k')).toBeNull()
    expect(visibleResult({ ...none, expectResult: true }, { ok: false, id: 'zzz', message: 'm' }, null)).toBeNull()
  })
  it('shows a refusal only in the pane of the targeted session', () => {
    const o = { ...none, expectResult: true }
    const fail: ActionResult = { ok: false, message: 'm', action: { type: 'send', sessionKey: 'k1', text: 't' } }
    expect(visibleResult(o, fail, 'k1')).toBe(fail)
    expect(visibleResult(o, fail, 'k2')).toBeNull()
    expect(visibleResult(o, fail, null)).toBeNull()
    const start: ActionResult = { ok: false, message: 'm', action: { type: 'start', agent: 'claude', cwd: '/x' } }
    expect(visibleResult(o, start, null)).toBe(start)
    expect(visibleResult(o, start, 'k1')).toBeNull()
  })
})

const st = (over: Partial<Record<WatchAgentId, WatchAgentStatus>> = {}): Record<WatchAgentId, WatchAgentStatus> => ({
  claude: { installed: 'installed', detected: true, capabilities: { watch: true, approve: true, send: 'iterm', launch: true, reachYuri: true } },
  opencode: { installed: 'installed', detected: false, capabilities: { watch: true, approve: true, send: 'server', launch: true, reachYuri: true } },
  antigravity: { installed: 'installed', detected: true, capabilities: { watch: true, approve: true, send: 'iterm', launch: false, reachYuri: false } },
  hermes: { installed: 'installed', detected: true, capabilities: { watch: true, approve: false, send: 'iterm', launch: true, reachYuri: false } },
  ...over,
})

describe('new session options', () => {
  it('lists detected agents that can launch', () => {
    expect(newSessionAgents(st())).toEqual(['claude', 'hermes'])
    expect(newSessionAgents(st({ hermes: { installed: 'not_installed', detected: false } }))).toEqual(['claude'])
    expect(newSessionAgents(null)).toEqual([])
  })
  it('collects distinct session folders, newest first', () => {
    const mk = (id: string, cwd: string | undefined, updatedAt: number): NotchSession =>
      ({ id, agent: 'claude', source: 'user', name: id, state: 'idle', pending: [], startedAt: 1, updatedAt, cwd })
    expect(knownFolders([mk('a', '/a', 1), mk('b', '/b', 5), mk('c', '/a', 9), mk('d', undefined, 10), { ...mk('e', '/y', 11), source: 'yuri' }]))
      .toEqual(['/a', '/b'])
  })
})

describe('settings text', () => {
  it('explains a denied Automation permission', () => {
    expect(itermStatusText('denied')).toContain('System Settings › Privacy & Security › Automation')
    expect(itermStatusText('granted')).toMatch(/allowed/i)
  })
  it('reach line combines status and the last result for that agent', () => {
    expect(reachLine('claude', 'not_installed', null)).toBe('Not set up')
    expect(reachLine('claude', 'installed', { agent: 'claude', action: 'install', ok: true, message: 'Done.' })).toBe('Set up · Done.')
    expect(reachLine('claude', 'installed', { agent: 'opencode', action: 'install', ok: false, message: 'x' })).toBe('Set up')
  })
})

describe('stripsFor', () => {
  const send = (id: string, key: string): PendingAction => ({ ...pa(id), action: { type: 'send', sessionKey: key, text: 't' } })
  const hand = (id: string, key: string): PendingAction => ({ ...pa(id), action: { type: 'handoff', fromKey: key, toAgent: 'opencode' } })
  it('shows a send or hand-off only on its own session, a start only in the new-session view', () => {
    const all = [send('a', 'k1'), send('b', 'k2'), hand('c', 'k1'), pa('d')]
    expect(stripsFor(all, 'k1').map((p) => p.id)).toEqual(['a', 'c'])
    expect(stripsFor(all, null).map((p) => p.id)).toEqual(['d'])
  })
})

describe('resuming a past session', () => {
  const past = { type: 'resume', past: { agent: 'claude', sessionId: 'old-1', cwd: '/w' } } as const
  it('targets the Recent row `agent:sessionId`, so its strip shows beside that transcript only', () => {
    expect(actionTarget(past)).toBe('claude:old-1')
    const p: PendingAction = { id: 'p', action: past, summary: 's', createdAt: 1, expiresAt: 2 }
    expect(stripsFor([p], 'claude:old-1')).toEqual([p])
    expect(stripsFor([p], 'claude:other')).toEqual([])
    expect(stripsFor([p], null)).toEqual([])
  })
})

describe('voicePending (I1: voice proposals are drawn in every window)', () => {
  it('keeps only voice-origin pendings, oldest first, and never makes them owned', () => {
    const v1: PendingAction = { ...pa('v1'), origin: 'voice', createdAt: 5 }
    const v0: PendingAction = { ...pa('v0'), origin: 'voice', createdAt: 3 }
    const n1: PendingAction = { ...pa('n1'), origin: 'notch' }
    const legacy = pa('l1') // no origin (older daemon): treated as a notch proposal
    expect(voicePending([v1, n1, legacy, v0]).map((p) => p.id)).toEqual(['v0', 'v1'])
    expect(ownedPending(none, [v1, n1])).toEqual([])
  })
})

describe('transcriptPollPlan', () => {
  it('polls while working or asking', () => {
    expect(transcriptPollPlan('idle', 'working')).toEqual({ poll: true, refreshNow: false })
    expect(transcriptPollPlan('working', 'working')).toEqual({ poll: true, refreshNow: false })
    expect(transcriptPollPlan(undefined, 'asks')).toEqual({ poll: true, refreshNow: false })
  })
  it('refreshes once when work ends, then stops polling', () => {
    for (const s of ['idle', 'waiting', 'done'] as const) {
      expect(transcriptPollPlan('working', s)).toEqual({ poll: false, refreshNow: true })
    }
    expect(transcriptPollPlan('asks', 'idle')).toEqual({ poll: false, refreshNow: true })
  })
  it('does nothing when idle stays idle', () => {
    expect(transcriptPollPlan('idle', 'idle')).toEqual({ poll: false, refreshNow: false })
    expect(transcriptPollPlan(undefined, 'idle')).toEqual({ poll: false, refreshNow: false })
  })
})

describe('activityLine', () => {
  const s = (state: NotchSession['state'], agent: NotchSession['agent'] = 'claude') => ({ state, agent }) as NotchSession
  it('shows working', () => {
    expect(activityLine(s('working'), undefined, 1000)).toEqual({ text: 'Claude Code is working…', busy: true })
  })
  it('shows sent-waiting within 30s while not yet working', () => {
    expect(activityLine(s('idle', 'opencode'), 1000, 20_000)).toEqual({ text: 'Sent — waiting for OpenCode…', busy: true })
    expect(activityLine(s('idle'), 1000, 31_001)).toBeNull()
  })
  it('working wins over a recent send', () => {
    expect(activityLine(s('working'), 1000, 2000)?.text).toBe('Claude Code is working…')
  })
  it('shows asks as not busy', () => {
    expect(activityLine(s('asks'), undefined, 1)).toEqual({ text: 'Claude Code is waiting for you', busy: false })
  })
  it('is null otherwise', () => {
    expect(activityLine(s('done'), undefined, 1)).toBeNull()
  })
})

describe('nearBottom', () => {
  it('is true within the threshold', () => {
    expect(nearBottom({ scrollHeight: 1000, scrollTop: 560, clientHeight: 400 })).toBe(true)
    expect(nearBottom({ scrollHeight: 1000, scrollTop: 300, clientHeight: 400 })).toBe(false)
  })
})

describe('sendConfirmed', () => {
  const ok = (id?: string): ActionResult => ({ ok: true, id, message: 'm', action: { type: 'send', sessionKey: 'k', text: 't' } })
  it('is true once the send is no longer pending', () => { expect(sendConfirmed(ok('a'), [])).toBe(true) })
  it('is false while the confirmation is still pending, on refusals, and on other actions', () => {
    expect(sendConfirmed(ok('a'), ['a'])).toBe(false)
    expect(sendConfirmed({ ...ok('a'), ok: false }, [])).toBe(false)
    expect(sendConfirmed({ ok: true, message: 'm', action: { type: 'start', agent: 'claude', cwd: '/x' } }, [])).toBe(false)
    expect(sendConfirmed(null, [])).toBe(false)
  })
})
