import { describe, expect, it } from 'vitest'
import { DEFAULT_NOTCH_SETTINGS, type AgentCapabilities, type NotchSession, type NotchSettings } from '@yuri/agent-watch'
import type { WatchAgentId, WatchAgentStatus } from './host'
type AgentWatchStatus = Record<WatchAgentId, WatchAgentStatus>
import { agentCapabilities } from '@yuri/agent-watch/node'
import { installConfirmModel, confirmStripText, sendTextProblem, refusalModel, sessionPanelModel, sessionWhere } from './session-panel'

const caps = (over: Partial<AgentCapabilities> = {}): AgentCapabilities => ({ watch: true, approve: true, send: 'iterm', launch: true, reachYuri: true, ...over })
const status = (over: Partial<AgentWatchStatus> = {}): AgentWatchStatus => ({
  claude: { installed: 'installed', detected: true, capabilities: caps() },
  opencode: { installed: 'installed', detected: true, capabilities: caps({ send: 'server' }) },
  antigravity: { installed: 'installed', detected: true, capabilities: caps({ send: 'iterm', reachYuri: false }) },
  hermes: { installed: 'installed', detected: true, capabilities: caps({ approve: false, reachYuri: false }) },
  ...over,
})
const on: NotchSettings = { ...DEFAULT_NOTCH_SETTINGS, typeIntoITerm: true }
const off: NotchSettings = { ...DEFAULT_NOTCH_SETTINGS, typeIntoITerm: false }
const sess = (over: Partial<NotchSession> = {}): NotchSession => ({
  id: 'claude:s1', agent: 'claude', source: 'user', name: 'api', state: 'idle', pending: [], startedAt: 1, updatedAt: 1, term: 'w0t0p0:UUID', ...over,
})

describe('installConfirmModel', () => {
  it('a blocked plan keeps its lines but cannot be installed', () => {
    const m = installConfirmModel({ summary: ['hooks:', '  on_session_end:'], alreadyInstalled: false, blocked: true, blockedReason: 'add these yourself' })
    expect(m).toEqual({ heading: 'add these yourself', canInstall: false, lines: ['hooks:', '  on_session_end:'] })
  })
  it('a normal plan can be installed; none yet cannot', () => {
    expect(installConfirmModel({ summary: ['a'], alreadyInstalled: false })).toMatchObject({ canInstall: true, heading: 'This will change:' })
    expect(installConfirmModel({ summary: ['a'], alreadyInstalled: true }).heading).toMatch(/re-apply/)
    expect(installConfirmModel(null).canInstall).toBe(false)
  })
})

describe('sessionPanelModel consent hint', () => {
  it('shows when the agent cannot send but hand-off would be possible with typing on', () => {
    const st = status({ claude: { installed: 'installed', detected: true, capabilities: caps({ send: false }) } })
    const m = sessionPanelModel(sess(), st, off)
    expect(m.composer).toBe(false)
    expect(m.consentNeeded).toBe(true)
    expect(sessionPanelModel(sess(), st, on).consentNeeded).toBe(false)
  })
})

describe('sessionPanelModel', () => {
  it('shows the composer only when the agent can send AND typing into iTerm is on', () => {
    expect(sessionPanelModel(sess(), status(), on).composer).toBe(true)
    const m = sessionPanelModel(sess(), status(), off)
    expect(m.composer).toBe(false)
    expect(m.consentNeeded).toBe(true)
    expect(sessionPanelModel(sess(), status({ claude: { installed: 'installed', detected: true, capabilities: caps({ send: false }) } }), on).composer).toBe(false)
  })

  it('a live OpenCode iTerm session shows the composer with the per-agent status capabilities', () => {
    const st = status({ opencode: { installed: 'installed', detected: true, capabilities: agentCapabilities('opencode') } })
    expect(sessionPanelModel(sess({ agent: 'opencode', id: 'opencode:o1', state: 'idle', term: 'w0t0p0:UUID' }), st, on).composer).toBe(true)
  })

  it('needs a place to send: a tab, or Yuri\'s server', () => {
    expect(sessionPanelModel(sess({ term: undefined }), status(), on).composer).toBe(false)
    expect(sessionPanelModel(sess({ agent: 'opencode', term: undefined, viaServer: true }), status(), on).composer).toBe(true)
  })

  it('shows focus whenever the session has a tab, regardless of the typing switch (R27)', () => {
    expect(sessionPanelModel(sess(), status(), off).focus).toBe(true)
    expect(sessionPanelModel(sess({ term: undefined }), status(), on).focus).toBe(false)
  })

  it('offers hand-off to other agents that can launch and are installed, only with typing on', () => {
    const st = status({ antigravity: { installed: 'not_installed', detected: false, capabilities: caps() } })
    expect(sessionPanelModel(sess(), st, on).handoffAgents).toEqual(['opencode']) // never hermes: it cannot take a hand-off
    expect(sessionPanelModel(sess(), st, off).handoffAgents).toEqual([])
    const noLaunch = status({ opencode: { installed: 'installed', detected: true, capabilities: caps({ launch: false }) } })
    expect(sessionPanelModel(sess(), noLaunch, on).handoffAgents).toEqual(['antigravity'])
  })

  it('a Hermes row can send, focus and resume, and may hand off to the others', () => {
    const h = sess({ id: 'hermes:h1', agent: 'hermes', sessionId: 'h1', cwd: '/w' })
    const m = sessionPanelModel(h, status(), on)
    expect(m).toMatchObject({ kind: 'user', composer: true, focus: true, resume: true })
    expect(m.handoffAgents).toEqual(['claude', 'opencode', 'antigravity'])
    // And Hermes is never offered as a hand-off target from another agent's row.
    expect(sessionPanelModel(sess(), status(), on).handoffAgents).toEqual(['opencode', 'antigravity'])
  })

  it('shows nothing for Yuri job rows, and nothing extra before status is known', () => {
    const job = sess({ source: 'yuri', agent: 'yuri', term: undefined })
    expect(sessionPanelModel(job, status(), on)).toMatchObject({ kind: 'yuri', composer: false, focus: false, handoffAgents: [], consentNeeded: false })
    const m = sessionPanelModel(sess(), null, on)
    expect(m).toMatchObject({ kind: 'user', composer: false, handoffAgents: [], focus: true })
  })
})

describe('confirmStripText', () => {
  const pend = (action: never, summary = '', text?: string) => ({ id: 'a1', action, summary, text, createdAt: 1, expiresAt: 2 })
  it('send: names the agent and session, shows the exact text, can be edited', () => {
    const p = pend({ type: 'send', sessionKey: 'claude:s1', text: 'run the tests' } as never, 'Send to Claude Code (api): run the tests', 'run the tests')
    expect(confirmStripText(p, [sess()])).toEqual({ title: 'Send this to Claude Code · api?', body: 'run the tests', confirmLabel: 'Send', canEdit: true })
  })
  it('send: falls back to the daemon summary when the session is not in the list', () => {
    const p = pend({ type: 'send', sessionKey: 'gone', text: 'hi' } as never, 'Send to OpenCode (web): hi', 'hi')
    expect(confirmStripText(p, []).title).toBe('Send this to OpenCode · web?')
  })
  it('start, resume and hand-off', () => {
    expect(confirmStripText(pend({ type: 'start', agent: 'claude', cwd: '/a/b' } as never, 'Start Claude Code in b'), [])).toMatchObject({ title: 'Start Claude Code in b?', confirmLabel: 'Start', canEdit: false })
    expect(confirmStripText(pend({ type: 'resume', sessionKey: 'claude:s1' } as never, 'Resume Claude Code session "api"'), [])).toMatchObject({ title: 'Resume Claude Code session "api"?', confirmLabel: 'Resume' })
    const h = confirmStripText(pend({ type: 'handoff', fromKey: 'k', toAgent: 'opencode' } as never, 'Hand off Claude Code "api" to OpenCode:\nthe task'), [])
    expect(h).toMatchObject({ title: 'Hand off Claude Code "api" to OpenCode?', body: 'the task', confirmLabel: 'Hand off' })
  })
})

describe('refusalModel', () => {
  it('is null for a success', () => {
    expect(refusalModel({ ok: true, message: 'sent' })).toBeNull()
    expect(refusalModel(null)).toBeNull()
  })
  it('offers Send anyway only for typing', () => {
    expect(refusalModel({ ok: false, reason: 'typing', message: 'You seem to be typing' })).toEqual({ message: 'You seem to be typing', sendAnyway: true })
    for (const reason of ['gone', 'denied', 'disabled', 'expired', 'used', 'failed'] as const) {
      expect(refusalModel({ ok: false, reason, message: 'm' })?.sendAnyway).toBe(false)
    }
  })
})

describe('sessionWhere', () => {
  it('says what a session is attached to', () => {
    expect(sessionWhere(sess({ agent: 'opencode', viaServer: true, term: undefined }))).toBe("attached to Yuri's server")
    expect(sessionWhere(sess({ where: 'iTerm' }))).toBe('iTerm')
    expect(sessionWhere(sess({ where: undefined, term: 'w0t0p0:U' }))).toBe('iTerm')
    expect(sessionWhere(sess({ where: undefined, term: undefined }))).toBe('Terminal')
  })
})

describe('sendTextProblem', () => {
  it('refuses blank and multi-line text before asking the daemon (one line per send)', () => {
    expect(sendTextProblem('run the tests')).toBeNull()
    expect(sendTextProblem('   ')).toBe('Type something to send.')
    expect(sendTextProblem('a\nb')).toBe('Send one line at a time.')
    expect(sendTextProblem('a\r\nb')).toBe('Send one line at a time.')
    expect(sendTextProblem('trailing\n')).toBeNull()
  })
})

describe('confirm strip for a past session', () => {
  it('reads like a live resume', () => {
    const p = { id: 'a', action: { type: 'resume', past: { agent: 'claude', sessionId: 'o', cwd: '/w/api' } }, summary: 'Resume Claude Code session in api', createdAt: 1, expiresAt: 2 }
    expect(confirmStripText(p as never, [])).toMatchObject({ title: 'Resume Claude Code session in api?', confirmLabel: 'Resume', canEdit: false })
  })
})

describe('final-review fixes', () => {
  it('I2: no composer for an ended session (its tab is a plain shell now)', () => {
    expect(sessionPanelModel(sess({ state: 'done' }), status(), on).composer).toBe(false)
  })
  it('I4: Resume for a listed row with an id and a folder, when its agent can launch, is installed and typing is on', () => {
    const row = sess({ state: 'done', sessionId: 'sid-1', cwd: '/work/api' })
    expect(sessionPanelModel(row, status(), on).resume).toBe(true)
    expect(sessionPanelModel({ ...row, state: 'idle' }, status(), on).resume).toBe(true)
    expect(sessionPanelModel(row, status(), off).resume).toBe(false)
    expect(sessionPanelModel({ ...row, sessionId: undefined }, status(), on).resume).toBe(false)
    expect(sessionPanelModel({ ...row, cwd: undefined }, status(), on).resume).toBe(false)
    expect(sessionPanelModel(row, status({ claude: { installed: 'installed', detected: true, capabilities: caps({ launch: false }) } }), on).resume).toBe(false)
    expect(sessionPanelModel(row, status({ claude: { installed: 'not_installed', detected: false, capabilities: caps() } }), on).resume).toBe(false)
    expect(sessionPanelModel(row, null, on).resume).toBe(false)
    expect(sessionPanelModel({ ...row, source: 'yuri' }, status(), on).resume).toBe(false)
  })
  it('I1: a voice send strip shows the full text and offers no Edit (there is no composer to edit it in)', () => {
    const text = 'x'.repeat(600)
    const t = confirmStripText({ id: 'v', action: { type: 'send', sessionKey: 'claude:s1', text }, summary: `Send to Claude Code (api): ${text}`, text, origin: 'voice', createdAt: 1, expiresAt: 2 }, [sess()])
    expect(t.body).toBe(text)
    expect(t.canEdit).toBe(false)
    expect(t.title).toMatch(/by voice/)
  })
})
