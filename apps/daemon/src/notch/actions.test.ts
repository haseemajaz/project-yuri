import { describe, it, expect, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NotchSession, NotchSettings } from '@yuri/agent-watch'
import type { TranscriptEntry } from '@yuri/agent-watch/node'
import { ActionBroker, type ActionBrokerDeps } from './actions'

const TASK = join(tmpdir(), 'yuri-handoff-x', 'task.txt') // launchCommand only accepts files under os.tmpdir()
const UUID = '11111111-2222-3333-4444-555555555555'
const IDLE_CLAUDE = ['some output', '', '╭────────────────╮', '│ >              │', '╰────────────────╯', '  ? for shortcuts'].join('\n')
const TYPING_CLAUDE = IDLE_CLAUDE.replace('│ >              │', '│ > half a thought │')
const AUTOMATION = 'Allow Yuri to control iTerm2 in System Settings › Privacy & Security › Automation.'

const sess = (o: Partial<NotchSession> = {}): NotchSession => ({
  id: 'claude:s1', agent: 'claude', source: 'user', name: 'api', folder: '~/api', state: 'idle', pending: [],
  startedAt: 0, updatedAt: 0, sessionId: 'sid-1', cwd: '/work/api', term: `w0t0p0:${UUID}`, ...o,
})
const settings = (typeIntoITerm = true) => ({ typeIntoITerm }) as NotchSettings

function setup(o: { sessions?: NotchSession[]; on?: boolean; entries?: TranscriptEntry[]; detected?: boolean; screen?: string } = {}) {
  let t = 1_000
  const sessions = { list: o.sessions ?? [sess()] }
  const flags = { on: o.on ?? true }
  const iterm = {
    contents: vi.fn(async () => ({ ok: true as const, text: o.screen ?? IDLE_CLAUDE }) as { ok: true; text: string } | { ok: false; reason: 'gone' | 'denied' }),
    writeText: vi.fn(async () => 'ok' as 'ok' | 'gone' | 'denied' | 'failed'),
    focus: vi.fn(async () => 'ok' as 'ok' | 'gone' | 'denied' | 'failed'),
    openTab: vi.fn(async () => 'ok' as 'ok' | 'denied' | 'failed'),
    permission: vi.fn(async () => 'granted' as const),
  }
  const events: Array<Record<string, unknown>> = []
  const resolved: string[] = []
  const deps = {
    iterm, sessions: () => sessions.list, settings: () => (flags.on ? settings(true) : settings(false)),
    promptServer: vi.fn(async () => true), transcript: vi.fn(() => o.entries ?? [{ role: 'assistant', text: 'Done: the fix.' } as TranscriptEntry]),
    exists: vi.fn(() => true), writeTaskFile: vi.fn(() => TASK), discardTaskFile: vi.fn(),
    detected: vi.fn(() => o.detected ?? true), onResolved: (id: string) => resolved.push(id),
    onAutomationDenied: vi.fn(),
    now: () => t, broadcast: (m: Record<string, unknown>) => events.push(m),
  } satisfies ActionBrokerDeps
  const broker = new ActionBroker(deps as unknown as ActionBrokerDeps)
  return { broker, deps, iterm, sessions, flags, events, resolved, tick: (ms: number) => (t += ms) }
}
const send = (text = 'hello', anyway?: boolean) => ({ type: 'send' as const, sessionKey: 'claude:s1', text, ...(anyway ? { anyway } : {}) })
const propose = (b: ActionBroker, a: Parameters<ActionBroker['propose']>[0]) => {
  const r = b.propose(a)
  if (!r.ok) throw new Error('propose refused: ' + r.message)
  return r.pending
}

describe('propose', () => {
  it('creates a pending action, broadcasts it, and expires in 60 s', () => {
    const s = setup()
    const p = propose(s.broker, send('hi'))
    expect(p.id).toMatch(/^act-/)
    expect(p.expiresAt - p.createdAt).toBe(60_000)
    expect(s.events[0]).toMatchObject({ type: 'agent_action_pending' })
    expect(s.broker.pending()).toHaveLength(1)
  })
  it('refuses when typeIntoITerm is off', () => {
    const s = setup({ on: false })
    expect(s.broker.propose(send())).toMatchObject({ ok: false, reason: 'disabled', message: "Turn on 'Type into iTerm2 sessions' in notch settings." })
  })
  it('refuses empty and multi-line sends (U3)', () => {
    const s = setup()
    expect(s.broker.propose(send('   '))).toMatchObject({ ok: false, reason: 'failed', message: 'Nothing to send.' })
    for (const nl of ['a\nb', 'a\rb', 'a b', 'a b', 'a\u0085b'])
      expect(s.broker.propose(send(nl))).toMatchObject({ ok: false, reason: 'failed', message: 'Send one line at a time.' })
  })
  it('trims the text', () => {
    const s = setup()
    expect(propose(s.broker, send('  hi  ')).text).toBe('hi')
  })
  it('unknown session -> gone', () => {
    const s = setup({ sessions: [] })
    expect(s.broker.propose(send())).toMatchObject({ ok: false, reason: 'gone' })
  })
  it('no usable send route -> not_supported', () => {
    const s = setup({ sessions: [sess({ term: undefined })] })
    expect(s.broker.propose(send())).toMatchObject({ ok: false, reason: 'not_supported' })
  })
  it('start/handoff to an agent that is not installed -> not_supported', () => {
    const s = setup({ detected: false })
    expect(s.broker.propose({ type: 'start', agent: 'opencode', cwd: '/work' })).toMatchObject({ ok: false, reason: 'not_supported', message: "OpenCode isn't installed" })
    expect(s.broker.propose({ type: 'handoff', fromKey: 'claude:s1', toAgent: 'antigravity' })).toMatchObject({ ok: false, reason: 'not_supported', message: "Antigravity isn't installed" })
  })
  it('hand-off TO Hermes is refused (it has no interactive first-prompt flag), even when installed', () => {
    const s = setup()
    expect(s.broker.propose({ type: 'handoff', fromKey: 'claude:s1', toAgent: 'hermes' })).toMatchObject({ ok: false, reason: 'not_supported', message: expect.stringContaining("Hermes can't take a hand-off") })
  })
  it('start/resume name Hermes', () => {
    const s = setup()
    expect(propose(s.broker, { type: 'start', agent: 'hermes', cwd: '/work' }).summary).toBe('Start Hermes in work')
    expect(propose(s.broker, { type: 'resume', past: { agent: 'hermes', sessionId: '20261021_1_ab', cwd: '/work' } } as never).summary).toBe('Resume Hermes session in work')
  })
  it('hand-off shows the composed text before confirm', () => {
    const s = setup()
    const p = propose(s.broker, { type: 'handoff', fromKey: 'claude:s1', toAgent: 'opencode' })
    expect(p.text).toBe('Handed off from Claude Code (api):\n\nDone: the fix.')
    expect(p.summary).toContain('Done: the fix.')
    expect(s.deps.writeTaskFile).not.toHaveBeenCalled() // written at confirm
  })
  it('hand-off with no reply -> failed', () => {
    const s = setup({ entries: [{ role: 'user', text: 'hi' }] })
    expect(s.broker.propose({ type: 'handoff', fromKey: 'claude:s1', toAgent: 'opencode' })).toMatchObject({ ok: false, reason: 'failed', message: 'That session has no reply to hand off yet.' })
  })
  it('refuses a folder that is not an absolute clean path', () => {
    const s = setup()
    expect(s.broker.propose({ type: 'start', agent: 'claude', cwd: 'rel' }).ok).toBe(false)
    expect(s.broker.propose({ type: 'start', agent: 'claude', cwd: '/a\nb' }).ok).toBe(false)
  })
})

describe('confirm: stale and duplicate (Review Focus 1)', () => {
  it('confirm at 60 001 ms -> expired, nothing sent; second -> still expired', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    s.tick(60_001)
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'expired', message: 'That one has expired.' })
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'expired' })
    expect(s.iterm.writeText).not.toHaveBeenCalled()
    expect(s.resolved).toEqual([p.id])
  })
  it('confirm at exactly 60 000 ms still works', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    s.tick(60_000)
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: true })
  })
  it('second confirm -> used; writeText called once', async () => {
    const s = setup()
    const p = propose(s.broker, send('go'))
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: true })
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'used', message: 'That one was already sent.' })
    expect(s.iterm.writeText).toHaveBeenCalledTimes(1)
    expect(s.iterm.writeText).toHaveBeenCalledWith(UUID, 'go')
  })
  it('concurrent confirms execute once', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    const [a, b] = await Promise.all([s.broker.confirm(p.id), s.broker.confirm(p.id)])
    expect([a.ok, b.ok].sort()).toEqual([false, true])
    expect(s.iterm.writeText).toHaveBeenCalledTimes(1)
  })
  it('unknown id -> unknown; tombstones are dropped after 10 min', async () => {
    const s = setup()
    expect(await s.broker.confirm('act-nope')).toMatchObject({ ok: false, reason: 'unknown' })
    const p = propose(s.broker, send())
    await s.broker.confirm(p.id)
    s.tick(10 * 60_000 + 1)
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'unknown' })
  })
  it('cancel removes it; confirm after cancel does not execute', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    expect(s.broker.cancel(p.id)).toBe(true)
    expect(s.broker.cancel(p.id)).toBe(false)
    expect((await s.broker.confirm(p.id)).ok).toBe(false)
    expect(s.iterm.writeText).not.toHaveBeenCalled()
    expect(s.resolved).toEqual([p.id])
  })
  it('broadcasts agent_action_resolved and fires onResolved', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    await s.broker.confirm(p.id)
    expect(s.events.at(-1)).toMatchObject({ type: 'agent_action_resolved', id: p.id, ok: true, result: { ok: true } })
    expect(s.resolved).toEqual([p.id])
  })
  it('sweep() expires old pending and reports it', () => {
    const s = setup()
    const p = propose(s.broker, send())
    s.tick(60_001)
    expect(s.broker.pending()).toEqual([])
    expect(s.resolved).toEqual([p.id])
    expect(s.events.at(-1)).toMatchObject({ type: 'agent_action_resolved', id: p.id, ok: false, reason: 'expired' })
  })
})

describe('confirm: gating order (R28)', () => {
  it('disabled after propose -> disabled, nothing sent', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    s.flags.on = false
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'disabled' })
    expect(s.iterm.contents).not.toHaveBeenCalled()
  })
  it('expired wins over disabled', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    s.flags.on = false
    s.tick(61_000)
    expect(await s.broker.confirm(p.id)).toMatchObject({ reason: 'expired' })
  })
  it('capability lost after propose -> not_supported', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    s.sessions.list = [sess({ term: undefined })]
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'not_supported' })
    expect(s.iterm.writeText).not.toHaveBeenCalled()
    expect(s.iterm.contents).not.toHaveBeenCalled()
  })
})

describe('send via iTerm', () => {
  it('tab gone between propose and confirm -> gone, never types (Review Focus 2)', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    s.iterm.contents.mockResolvedValue({ ok: false, reason: 'gone' })
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'gone', message: 'That iTerm tab is gone.' })
    expect(s.iterm.writeText).not.toHaveBeenCalled()
  })
  it('session vanished or moved to another tab -> gone, never types', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    s.sessions.list = [sess({ term: 'w0t1p0:99999999-2222-3333-4444-555555555555' })]
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'gone' })
    const q = propose(setupBroker(s), send())
    s.sessions.list = []
    expect(await s.broker.confirm(q.id)).toMatchObject({ ok: false, reason: 'gone' })
    expect(s.iterm.writeText).not.toHaveBeenCalled()
    expect(s.iterm.contents).not.toHaveBeenCalled()
  })
  it('mid-typing -> typing, consumes the id; Send anyway is a new propose that skips only that check', async () => {
    const s = setup({ screen: TYPING_CLAUDE })
    const p = propose(s.broker, send('hello'))
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'typing', message: "You seem to be typing in that tab — I didn't send it." })
    expect(await s.broker.confirm(p.id)).toMatchObject({ reason: 'refused', message: "That one didn't go through — ask again." })
    expect(s.iterm.writeText).not.toHaveBeenCalled()
    const q = propose(s.broker, send('hello', true))
    expect(await s.broker.confirm(q.id)).toMatchObject({ ok: true })
    expect(s.iterm.writeText).toHaveBeenCalledWith(UUID, 'hello')
  })
  it('anyway does not skip gone / disabled', async () => {
    const s = setup({ screen: TYPING_CLAUDE })
    const p = propose(s.broker, send('x', true))
    s.iterm.contents.mockResolvedValue({ ok: false, reason: 'gone' })
    expect(await s.broker.confirm(p.id)).toMatchObject({ reason: 'gone' })
    const q = propose(s.broker, send('x', true))
    s.flags.on = false
    expect(await s.broker.confirm(q.id)).toMatchObject({ reason: 'disabled' })
    expect(s.iterm.writeText).not.toHaveBeenCalled()
  })
  it('contents denied / writeText denied -> denied with the Automation sentence', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    s.iterm.contents.mockResolvedValue({ ok: false, reason: 'denied' })
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'denied', message: AUTOMATION })
    const q = propose(s.broker, send())
    s.iterm.writeText.mockResolvedValue('denied')
    expect(await s.broker.confirm(q.id)).toMatchObject({ reason: 'denied', message: AUTOMATION })
  })

  it('reports a denied iTerm write to the Automation notice hook', async () => {
    const s = setup()
    const p = propose(s.broker, send('hello'))
    s.iterm.writeText.mockResolvedValue('denied')
    await s.broker.confirm(p.id)
    expect(s.deps.onAutomationDenied).toHaveBeenCalledTimes(1)
    expect(s.deps.onAutomationDenied).toHaveBeenCalledWith('iTerm')
  })
  it('writeText failed is never retried and says so honestly', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    s.iterm.writeText.mockResolvedValue('failed')
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'failed', message: "I'm not sure it was sent — check the tab before trying again." })
    expect(s.iterm.writeText).toHaveBeenCalledTimes(1)
  })
  it('writeText gone -> gone', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    s.iterm.writeText.mockResolvedValue('gone')
    expect(await s.broker.confirm(p.id)).toMatchObject({ reason: 'gone' })
  })
  it('success message', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    expect(await s.broker.confirm(p.id)).toEqual({ ok: true, message: 'Sent.' })
  })
})

describe('send via the shared OpenCode server', () => {
  const oc = () => sess({ id: 'oc:1', agent: 'opencode', sessionId: 'ses_9', cwd: '/work/oc', viaServer: true, term: undefined })
  it('uses promptServer, never iTerm; still gated by typeIntoITerm', async () => {
    const s = setup({ sessions: [oc()] })
    const p = propose(s.broker, { type: 'send', sessionKey: 'oc:1', text: 'go' })
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: true })
    expect(s.deps.promptServer).toHaveBeenCalledWith('ses_9', 'go')
    expect(s.iterm.contents).not.toHaveBeenCalled()
    expect(s.iterm.writeText).not.toHaveBeenCalled()
    const off = setup({ sessions: [oc()], on: false })
    expect(off.broker.propose({ type: 'send', sessionKey: 'oc:1', text: 'go' })).toMatchObject({ reason: 'disabled' })
  })
  it('server refusing -> failed', async () => {
    const s = setup({ sessions: [oc()] })
    s.deps.promptServer.mockResolvedValue(false)
    const p = propose(s.broker, { type: 'send', sessionKey: 'oc:1', text: 'go' })
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'failed' })
  })
})

describe('start / resume / hand-off', () => {
  it('start opens a tab running the agent', async () => {
    const s = setup()
    const p = propose(s.broker, { type: 'start', agent: 'opencode', cwd: '/work/x' })
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: true })
    expect(s.iterm.openTab).toHaveBeenCalledWith('/work/x', 'opencode')
  })
  it('start in a missing folder -> gone', async () => {
    const s = setup()
    const p = propose(s.broker, { type: 'start', agent: 'claude', cwd: '/work/x' })
    s.deps.exists.mockReturnValue(false)
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'gone', message: 'That folder no longer exists.' })
    expect(s.iterm.openTab).not.toHaveBeenCalled()
  })
  it('start: agent uninstalled after propose -> not_supported', async () => {
    const s = setup()
    const p = propose(s.broker, { type: 'start', agent: 'claude', cwd: '/work/x' })
    s.deps.detected.mockReturnValue(false)
    expect(await s.broker.confirm(p.id)).toMatchObject({ reason: 'not_supported' })
  })
  it('resume reopens the session in its folder', async () => {
    const s = setup()
    const p = propose(s.broker, { type: 'resume', sessionKey: 'claude:s1' })
    await s.broker.confirm(p.id)
    expect(s.iterm.openTab).toHaveBeenCalledWith('/work/api', "claude --resume 'sid-1'")
  })
  it('resume of a session without an id -> not_supported', () => {
    const s = setup({ sessions: [sess({ sessionId: undefined })] })
    expect(s.broker.propose({ type: 'resume', sessionKey: 'claude:s1' })).toMatchObject({ ok: false, reason: 'not_supported' })
  })
  it('openTab denied -> denied; failed -> failed', async () => {
    const s = setup()
    s.iterm.openTab.mockResolvedValueOnce('denied')
    const p = propose(s.broker, { type: 'start', agent: 'claude', cwd: '/w' })
    expect(await s.broker.confirm(p.id)).toMatchObject({ reason: 'denied', message: AUTOMATION })
    s.iterm.openTab.mockResolvedValueOnce('failed')
    const q = propose(s.broker, { type: 'start', agent: 'claude', cwd: '/w' })
    expect(await s.broker.confirm(q.id)).toMatchObject({ reason: 'failed' })
  })
  it('hand-off writes the task file at confirm, opens the tab, keeps the file on success', async () => {
    const s = setup()
    const p = propose(s.broker, { type: 'handoff', fromKey: 'claude:s1', toAgent: 'opencode' })
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: true })
    expect(s.deps.writeTaskFile).toHaveBeenCalledWith('Handed off from Claude Code (api):\n\nDone: the fix.')
    const [cwd, cmd] = s.iterm.openTab.mock.calls[0]!
    expect(cwd).toBe('/work/api')
    expect(cmd).toContain(TASK)
    expect(s.deps.discardTaskFile).not.toHaveBeenCalled()
  })
  it('hand-off cwd override is used', async () => {
    const s = setup()
    const p = propose(s.broker, { type: 'handoff', fromKey: 'claude:s1', toAgent: 'opencode', cwd: '/work/other' })
    await s.broker.confirm(p.id)
    expect(s.iterm.openTab.mock.calls[0]![0]).toBe('/work/other')
  })
  it('hand-off discards the task file on any failure', async () => {
    for (const r of ['failed', 'denied'] as const) {
      const s = setup()
      s.iterm.openTab.mockResolvedValue(r)
      const p = propose(s.broker, { type: 'handoff', fromKey: 'claude:s1', toAgent: 'opencode' })
      await s.broker.confirm(p.id)
      expect(s.deps.discardTaskFile).toHaveBeenCalledWith(TASK)
    }
  })
  it('hand-off: writeTaskFile throwing -> failed, no tab', async () => {
    const s = setup()
    s.deps.writeTaskFile.mockImplementation(() => { throw new Error("Hand-off text can't start with '-'") })
    const p = propose(s.broker, { type: 'handoff', fromKey: 'claude:s1', toAgent: 'opencode' })
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'failed' })
    expect(s.iterm.openTab).not.toHaveBeenCalled()
  })
  it('hand-off folder gone -> gone, no task file written, no tab', async () => {
    const s = setup()
    const p = propose(s.broker, { type: 'handoff', fromKey: 'claude:s1', toAgent: 'opencode' })
    s.deps.exists.mockReturnValue(false)
    expect(await s.broker.confirm(p.id)).toMatchObject({ reason: 'gone' })
    expect(s.deps.writeTaskFile).not.toHaveBeenCalled()
    expect(s.iterm.openTab).not.toHaveBeenCalled()
  })
  it('hand-off target uninstalled after propose -> not_supported, no file', async () => {
    const s = setup()
    const p = propose(s.broker, { type: 'handoff', fromKey: 'claude:s1', toAgent: 'opencode' })
    s.deps.detected.mockReturnValue(false)
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'not_supported' })
    expect(s.deps.writeTaskFile).not.toHaveBeenCalled()
  })
  it('resume uses the values pinned at propose even if the session left the list; folder must exist', async () => {
    const s = setup()
    const p = propose(s.broker, { type: 'resume', sessionKey: 'claude:s1' })
    s.sessions.list = []
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: true })
    expect(s.iterm.openTab).toHaveBeenCalledWith('/work/api', "claude --resume 'sid-1'")
    const q = propose(setupBroker(s), { type: 'resume', sessionKey: 'claude:s1' })
    s.deps.exists.mockReturnValue(false)
    expect(await s.broker.confirm(q.id)).toMatchObject({ reason: 'gone' })
  })
  it('resume of a PAST session (not in the live list) builds the command from the pinned values', async () => {
    const s = setup({ sessions: [] })
    const p = propose(s.broker, { type: 'resume', past: { agent: 'claude', sessionId: 'old-1', cwd: '/work/old' } })
    expect(p.summary).toMatch(/Resume Claude Code/)
    expect(s.iterm.openTab).not.toHaveBeenCalled() // confirm first
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: true })
    expect(s.iterm.openTab).toHaveBeenCalledWith('/work/old', "claude --resume 'old-1'")
  })
  it('past resume: typeIntoITerm off -> disabled; agent not detected -> not_supported; folder gone -> gone', async () => {
    const past = { type: 'resume' as const, past: { agent: 'claude' as const, sessionId: 'old-1', cwd: '/work/old' } }
    expect(setup({ on: false }).broker.propose(past)).toMatchObject({ ok: false, reason: 'disabled' })
    expect(setup({ detected: false }).broker.propose(past)).toMatchObject({ ok: false, reason: 'not_supported' })
    const s = setup()
    s.deps.exists.mockReturnValue(false)
    expect(s.broker.propose(past)).toMatchObject({ ok: false, reason: 'gone', message: 'That folder no longer exists.' })
    const s2 = setup()
    const p = propose(s2.broker, past)
    s2.deps.exists.mockReturnValue(false)
    expect(await s2.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'gone' })
    expect(s2.iterm.openTab).not.toHaveBeenCalled()
  })
  it('past resume rejects unsafe ids, bad cwd and unknown agents', () => {
    const s = setup()
    for (const sessionId of ['', '..', '.', 'a/b', "x'; echo hi", 'a b', 'a\nb'])
      expect(s.broker.propose({ type: 'resume', past: { agent: 'claude', sessionId, cwd: '/work/old' } })).toMatchObject({ ok: false })
    expect(s.broker.propose({ type: 'resume', past: { agent: 'claude', sessionId: 'ok', cwd: 'relative' } })).toMatchObject({ ok: false })
    expect(s.broker.propose({ type: 'resume', past: { agent: 'yuri' as never, sessionId: 'ok', cwd: '/w' } })).toMatchObject({ ok: false })
  })
  it('past resume is single-use like any confirm', async () => {
    const s = setup()
    const p = propose(s.broker, { type: 'resume', past: { agent: 'opencode', sessionId: 'ses_1', cwd: '/work/old' } })
    await s.broker.confirm(p.id)
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'used' })
    expect(s.iterm.openTab).toHaveBeenCalledTimes(1)
  })
  it('never leaks error text (paths) in results or broadcasts', async () => {
    const s = setup()
    s.deps.writeTaskFile.mockImplementation(() => { throw new Error('EACCES /tmp/yuri-handoff-abc/task.txt') })
    const p = propose(s.broker, { type: 'handoff', fromKey: 'claude:s1', toAgent: 'opencode' })
    const r = await s.broker.confirm(p.id)
    expect(JSON.stringify([r, s.events])).not.toMatch(/\/tmp|yuri-handoff/)
    const s2 = setup()
    s2.iterm.contents.mockRejectedValue(new Error('boom /Users/x'))
    const q = propose(s2.broker, send())
    expect(JSON.stringify(await s2.broker.confirm(q.id))).not.toContain('/Users')
  })
})

describe('broken listeners', () => {
  it('a throwing broadcast/onResolved does not change a confirm result or stop sweep', async () => {
    const s = setup()
    const p = propose(s.broker, send())
    ;(s.deps as { broadcast: unknown }).broadcast = () => { throw new Error('x') }
    const b2 = new ActionBroker({ ...(s.deps as unknown as ActionBrokerDeps), broadcast: () => { throw new Error('x') }, onResolved: () => { throw new Error('y') } })
    const a = propose(b2, send())
    const c = propose(b2, send())
    s.tick(60_001)
    expect(b2.pending()).toEqual([])
    expect(await b2.confirm(a.id)).toMatchObject({ reason: 'expired' })
    expect(await b2.confirm(c.id)).toMatchObject({ reason: 'expired' })
    const d = propose(b2, send())
    expect(await b2.confirm(d.id)).toMatchObject({ ok: true })
    void p
  })
})

describe('focus', () => {
  it('focuses the exact tab without a confirm and even when typeIntoITerm is off (R27 overridden)', async () => {
    const s = setup({ on: false })
    expect(await s.broker.focus('claude:s1')).toMatchObject({ ok: true })
    expect(s.iterm.focus).toHaveBeenCalledWith(UUID)
  })
  it('no uuid / unknown session -> gone', async () => {
    const s = setup({ sessions: [sess({ term: undefined })] })
    expect(await s.broker.focus('claude:s1')).toMatchObject({ ok: false, reason: 'gone' })
    expect(await s.broker.focus('nope')).toMatchObject({ ok: false, reason: 'gone' })
    expect(s.iterm.focus).not.toHaveBeenCalled()
  })
  it('maps gone / denied / failed', async () => {
    const s = setup()
    s.iterm.focus.mockResolvedValueOnce('gone')
    expect(await s.broker.focus('claude:s1')).toMatchObject({ reason: 'gone', message: 'That iTerm tab is gone.' })
    s.iterm.focus.mockResolvedValueOnce('denied')
    expect(await s.broker.focus('claude:s1')).toMatchObject({ reason: 'denied', message: AUTOMATION })
    s.iterm.focus.mockResolvedValueOnce('failed')
    expect(await s.broker.focus('claude:s1')).toMatchObject({ reason: 'failed' })
  })
})

// helper: a second broker is not needed; reuse the same one via the closure above
function setupBroker(s: ReturnType<typeof setup>) {
  s.sessions.list = [sess()]
  return s.broker
}

describe('final-review fixes', () => {
  it('I1: origin defaults to notch, voice proposals say so, and both are broadcast', () => {
    const s = setup()
    expect(propose(s.broker, send('a')).origin).toBe('notch')
    const v = s.broker.propose(send('b'), 'voice')
    expect(v.ok && v.pending.origin).toBe('voice')
    expect(s.events.filter((e) => e.type === 'agent_action_pending').map((e) => (e.pending as { origin: string }).origin)).toEqual(['notch', 'voice'])
    expect(s.broker.pending().map((p) => p.origin)).toEqual(['notch', 'voice'])
  })
  it('I2a: a send to an ended session is refused at propose', () => {
    const s = setup({ sessions: [sess({ state: 'done' })] })
    expect(s.broker.propose(send())).toMatchObject({ ok: false, reason: 'gone', message: 'That session has ended.' })
  })
  it('I2a: a session that ended between propose and confirm is refused, never typed into', async () => {
    const s = setup()
    const p = propose(s.broker, send('hi'))
    s.sessions.list = [sess({ state: 'done' })]
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'gone', message: 'That session has ended.' })
    expect(s.iterm.writeText).not.toHaveBeenCalled()
  })
  it('I2b: a bare shell screen is refused even with Send anyway', async () => {
    const shell = ['Last login: Tue Oct 21 on ttys003', 'me@mac api % ls', 'README.md  src', 'me@mac api %'].join('\n')
    const s = setup({ screen: shell })
    const plain = propose(s.broker, send('hi'))
    expect(await s.broker.confirm(plain.id)).toMatchObject({ ok: false, reason: 'gone', message: "That tab isn't showing Claude Code anymore." })
    const anyway = propose(s.broker, send('hi', true))
    expect(await s.broker.confirm(anyway.id)).toMatchObject({ ok: false, reason: 'gone', message: "That tab isn't showing Claude Code anymore." })
    expect(s.iterm.writeText).not.toHaveBeenCalled()
  })
  it('I2b: the empty Claude box left above a shell prompt is not the agent, even with anyway', async () => {
    const s = setup({ screen: `${IDLE_CLAUDE}\nme@mac api % ` })
    const p = propose(s.broker, send('hi', true))
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: false, reason: 'gone' })
    expect(s.iterm.writeText).not.toHaveBeenCalled()
  })
  it('I2b: Send anyway still overrides a real mid-typing refusal', async () => {
    const s = setup({ screen: TYPING_CLAUDE })
    const p = propose(s.broker, send('hi', true))
    expect(await s.broker.confirm(p.id)).toMatchObject({ ok: true, message: 'Sent.' })
  })
})
