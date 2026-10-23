import { afterEach, describe, expect, it, vi } from 'vitest'
import { NO_VOICE_LAUNCH } from './voice-actions'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { NotchSession, NotchSettings } from '@yuri/agent-watch'
import { AgentPlugins, type AgentPluginsDeps } from './agent-plugins'

const UUID = '11111111-2222-3333-4444-555555555555'
const sess = (o: Partial<NotchSession> = {}): NotchSession => ({
  id: 'claude:s1', agent: 'claude', source: 'user', name: 'api', folder: '~/api', state: 'idle', pending: [],
  startedAt: 0, updatedAt: 0, sessionId: 'sid-1', cwd: '/work/api', term: `w0t0p0:${UUID}`, ...o,
})
const IDLE = ['out', '', '╭──────╮', '│ >    │', '╰──────╯', '  ? for shortcuts'].join('\n')
const STATUS = {
  claude: { installed: 'installed', detected: true, version: '1' },
  opencode: { installed: 'not_installed', detected: true },
  antigravity: { installed: 'not_installed', detected: false },
  hermes: { installed: 'not_installed', detected: true, version: '0.19.0' },
} as never

let nowMs = 1_000_000
const detect = { claude: true }
function setup(o: { recent?: unknown[]; sessions?: NotchSession[]; typeIn?: boolean; endpoint?: { url: string } | null; reach?: Record<string, unknown>; fresh?: boolean; home?: string; opencode?: AgentPluginsDeps['opencode']; noLister?: boolean } = {}) {
  const sent: Array<Record<string, any>> = []
  const records: Array<Record<string, any>> = []
  const spoken: string[] = []
  const tokens = new Map<string, boolean>()
  const iterm = {
    contents: vi.fn(async () => ({ ok: true as const, text: IDLE })),
    writeText: vi.fn(async () => 'ok' as const),
    focus: vi.fn(async () => 'ok' as const),
    openTab: vi.fn(async () => 'ok' as const),
    permission: vi.fn(async () => 'granted' as 'granted' | 'denied' | 'unknown'),
  }
  const claude = {
    installReach: vi.fn(async () => {}), removeReach: vi.fn(async () => {}),
    planReach: vi.fn((_h: unknown, url: string) => ({ file: 'f', add: [], alreadyInstalled: false, summary: [url] })),
    reachStatus: vi.fn(async () => 'installed' as 'installed' | 'outdated' | 'not_installed'),
    ...(o.reach ?? {}),
  }
  const cfg = { sessions: o.sessions ?? [sess()], typeIn: o.typeIn ?? true, endpoint: o.endpoint === undefined ? { url: 'http://127.0.0.1:4198/mcp' } : o.endpoint, voiceUp: false, responding: false, heard: Number.MAX_SAFE_INTEGER as number | null }
  const deps: AgentPluginsDeps = {
    broadcast: (m) => { sent.push(m) },
    record: ((e: any) => { records.push(e) }) as never,
    sessions: () => cfg.sessions,
    settings: () => ({ typeIntoITerm: cfg.typeIn, voiceApprovals: true }) as NotchSettings,
    watchStatus: async () => ({ ...(STATUS as object), claude: { installed: 'installed', detected: detect.claude } }) as never,
    now: () => nowMs,
    iterm: iterm as never,
    promptServer: vi.fn(async () => true),
    openDb: () => null,
    ...(o.noLister ? {} : { listRecent: vi.fn(() => (o.recent ?? []) as never) }),
    ...(o.opencode ? { opencode: o.opencode } : {}),
    home: o.home ?? '/tmp/none',
    exists: () => true,
    writeTaskFile: () => '/tmp/x',
    discardTaskFile: () => {},
    projectDirs: () => ['/Users/a/side-project'],
    voice: {
      voiceApprovals: () => true, ownerId: () => 'me', speakerAvailable: () => true, continuous: () => false,
      speakerFresh: () => o.fresh ?? true, currentPerson: () => ({ id: 'me', isNew: false }),
      lastOwnerUtteranceAt: () => cfg.heard,
    },
    asks: { voiceUp: () => cfg.voiceUp, isResponding: () => cfg.responding, speak: (t) => { spoken.push(t) } },
    reach: {
      adapters: { claude: claude as never },
      endpoint: () => cfg.endpoint,
      tokens: {
        mint: vi.fn((a: string) => { tokens.set(a, true); return 'tok-' + a }),
        revoke: vi.fn((a: string) => { tokens.set(a, false) }),
        has: (a: string) => tokens.get(a) === true,
        snapshot: () => undefined,
        restore: vi.fn(),
      } as never,
    },
  }
  const p = new AgentPlugins(deps)
  const replies: Array<Record<string, any>> = []
  const reply = (m: object) => { replies.push(m as Record<string, any>) }
  return { p, deps, sent, records, spoken, iterm, claude, cfg, tokens, replies, reply }
}

let live: AgentPlugins[] = []
afterEach(() => { for (const p of live) p.dispose(); live = []; vi.useRealTimers() })
const mk = (...a: Parameters<typeof setup>) => { const s = setup(...a); live.push(s.p); return s }

describe('actions over the socket', () => {
  it('propose: broadcasts pending, answers the asker with the pending action, and opens the voice floor', async () => {
    const s = mk()
    expect(s.p.handle({ type: 'agent_action_propose', action: { type: 'send', sessionKey: 'claude:s1', text: 'run tests' } }, s.reply)).toBe(true)
    expect(s.sent.find((m) => m.type === 'agent_action_pending')).toBeTruthy()
    const r = s.replies.find((m) => m.type === 'agent_action_result')!
    expect(r).toMatchObject({ ok: true, pending: { action: { type: 'send' } } })
    expect(s.p.floor.current()).toEqual({ kind: 'action', id: r.pending.id })
  })

  it('a refused propose answers ok:false with the reason and opens nothing', () => {
    const s = mk({ typeIn: false })
    s.p.handle({ type: 'agent_action_propose', action: { type: 'send', sessionKey: 'claude:s1', text: 'x' } }, s.reply)
    expect(s.replies[0]).toMatchObject({ type: 'agent_action_result', ok: false, reason: 'disabled' })
    expect(s.p.floor.current()).toBeNull()
  })

  it('a malformed action is refused without throwing', () => {
    const s = mk()
    expect(s.p.handle({ type: 'agent_action_propose', action: 'nope' }, s.reply)).toBe(true)
    expect(s.p.handle({ type: 'agent_action_propose', action: { type: 'rm -rf' } }, s.reply)).toBe(true)
    expect(s.replies.every((r) => r.type === 'agent_action_result' && r.ok === false)).toBe(true)
    expect(s.sent).toEqual([])
  })

  it('confirm executes exactly once, closes the floor, and answers the asker', async () => {
    const s = mk()
    s.p.handle({ type: 'agent_action_propose', action: { type: 'send', sessionKey: 'claude:s1', text: 'hi' } }, s.reply)
    const id = s.replies[0]!.pending.id
    s.p.handle({ type: 'agent_action_confirm', id }, s.reply)
    await vi.waitFor(() => expect(s.replies).toHaveLength(2))
    s.p.handle({ type: 'agent_action_confirm', id }, s.reply)
    await vi.waitFor(() => expect(s.replies).toHaveLength(3))
    expect(s.iterm.writeText).toHaveBeenCalledTimes(1)
    expect(s.replies[1]).toMatchObject({ id, ok: true })
    expect(s.replies[2]).toMatchObject({ id, ok: false, reason: 'used' })
    expect(s.sent.filter((m) => m.type === 'agent_action_resolved')).toHaveLength(1)
    expect(s.p.floor.current()).toBeNull()
  })

  it('cancel resolves it, closes the floor, and nothing is sent', () => {
    const s = mk()
    s.p.handle({ type: 'agent_action_propose', action: { type: 'send', sessionKey: 'claude:s1', text: 'hi' } }, s.reply)
    const id = s.replies[0]!.pending.id
    s.p.handle({ type: 'agent_action_cancel', id }, s.reply)
    expect(s.p.floor.current()).toBeNull()
    expect(s.iterm.writeText).not.toHaveBeenCalled()
    expect(s.sent.at(-1)).toMatchObject({ type: 'agent_action_resolved', id })
  })

  it('a notch proposal takes the floor over from an open agent question', async () => {
    const s = mk()
    s.cfg.voiceUp = true
    void s.p.queue.ask('Claude', 'Which db?')
    expect(s.p.floor.current()?.kind).toBe('question')
    s.p.handle({ type: 'agent_action_propose', action: { type: 'send', sessionKey: 'claude:s1', text: 'hi' } }, s.reply)
    expect(s.p.floor.current()?.kind).toBe('action')
  })

  it('agent_focus goes to the broker (not gated by typeIntoITerm) and answers the asker', async () => {
    const s = mk({ typeIn: false })
    s.p.handle({ type: 'agent_focus', sessionKey: 'claude:s1' }, s.reply)
    await vi.waitFor(() => expect(s.replies).toHaveLength(1))
    expect(s.iterm.focus).toHaveBeenCalledWith(UUID)
    expect(s.replies[0]).toMatchObject({ type: 'agent_action_result', ok: true })
  })

  it('ignores non-agent messages', () => {
    const s = mk()
    expect(s.p.handle({ type: 'utterance' }, s.reply)).toBe(false)
    expect(s.p.handle(null, s.reply)).toBe(false)
  })
})

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('transcript', () => {
  it('goes to the asker only, for the named session', async () => {
    const s = mk()
    s.p.handle({ type: 'agent_transcript_get', sessionKey: 'claude:s1', limit: 5 }, s.reply)
    await flush()
    expect(s.replies).toEqual([{ type: 'agent_transcript', sessionKey: 'claude:s1', entries: [] }])
    expect(s.sent).toEqual([])
  })
  it('an unknown session answers an empty transcript', async () => {
    const s = mk()
    s.p.handle({ type: 'agent_transcript_get', sessionKey: 'nope' }, s.reply)
    await flush()
    expect(s.replies[0]).toEqual({ type: 'agent_transcript', sessionKey: 'nope', entries: [] })
  })
})

describe('past transcript', () => {
  const mkHome = () => {
    const home = mkdtempSync(path.join(tmpdir(), 'yuri-past-'))
    const dir = path.join(home, '.claude', 'projects', '-work-old')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'old-1.jsonl'), JSON.stringify({ type: 'user', message: { content: 'hello past' } }) + '\n')
    return home
  }
  it('serves a session that is not in the live list, keyed agent:sessionId', async () => {
    const home = mkHome()
    const s = mk({ home })
    s.p.handle({ type: 'agent_transcript_get', past: { agent: 'claude', sessionId: 'old-1', cwd: '/work/old' } }, s.reply)
    await flush()
    expect(s.replies).toEqual([{ type: 'agent_transcript', sessionKey: 'claude:old-1', entries: [expect.objectContaining({ role: 'user', text: 'hello past' })] }])
    rmSync(home, { recursive: true, force: true })
  })
  it('refuses an unsafe id, an unknown agent or a bad folder with an empty transcript', async () => {
    const home = mkHome()
    const s = mk({ home })
    for (const past of [
      { agent: 'claude', sessionId: '../old-1', cwd: '/work/old' },
      { agent: 'claude', sessionId: '..', cwd: '/work/old' },
      { agent: 'yuri', sessionId: 'old-1', cwd: '/work/old' },
      { agent: 'claude', sessionId: 'old-1', cwd: 'relative' },
      { agent: 'claude', sessionId: 'old-1', cwd: '/work/old\n' },
    ]) s.p.handle({ type: 'agent_transcript_get', past }, s.reply)
    await flush()
    expect(s.replies.every((r) => r.type === 'agent_transcript' && r.entries.length === 0)).toBe(true)
    expect(s.replies).toHaveLength(5)
    rmSync(home, { recursive: true, force: true })
  })
})

describe('join snapshot', () => {
  it('lists pending actions and open asks', () => {
    const s = mk()
    s.p.handle({ type: 'agent_action_propose', action: { type: 'send', sessionKey: 'claude:s1', text: 'hi' } }, s.reply)
    void s.p.queue.ask('Claude', 'Which db?')
    const j = s.p.join()
    expect(j.filter((m) => m.type === 'agent_action_pending')).toHaveLength(1)
    expect(j.filter((m) => m.type === 'agent_ask')).toEqual([expect.objectContaining({ agent: 'Claude', question: 'Which db?' })])
  })
  it('is empty when nothing is open', () => {
    expect(mk().p.join()).toEqual([])
  })
})

describe('asks', () => {
  it('agent_ask_reply answers the ask, and a no-voice ask went to the notch as a card', async () => {
    const s = mk()
    const got = s.p.queue.ask('Claude', 'Which db?')
    const card = s.sent.find((m) => m.type === 'agent_ask')!
    s.p.handle({ type: 'agent_ask_reply', id: card.id, text: 'postgres' }, s.reply)
    await expect(got).resolves.toBe('postgres')
    expect(s.sent.at(-1)).toMatchObject({ type: 'agent_ask_resolved', id: card.id })
  })
  it('a malformed reply is ignored', () => {
    const s = mk()
    void s.p.queue.ask('Claude', 'q')
    expect(s.p.handle({ type: 'agent_ask_reply', id: 5, text: {} }, s.reply)).toBe(true)
    expect(s.p.queue.open()).toHaveLength(1)
  })
  it('dispose resolves open asks with no answer', async () => {
    const s = mk()
    const got = s.p.queue.ask('Claude', 'q')
    s.p.dispose()
    await expect(got).resolves.toBeNull()
  })
})

describe('voice tools', () => {
  it('agentAction proposes a send and the floor holds it; a voice start is refused', async () => {
    const s = mk()
    await s.p.statusMessage() // detection
    expect(await s.p.agentAction({ action: 'start', agent: 'claude', folder: 'side-project' })).toBe(NO_VOICE_LAUNCH)
    expect(s.p.floor.current()).toBeNull()
    expect(await s.p.agentAction({ action: 'send', session: 'api', message: 'hello' })).toMatch(/okay\?/i)
    expect(s.p.floor.current()?.kind).toBe('action')
  })
  it('a spoken yes confirms through the same broker (owner voice)', async () => {
    const s = mk()
    await s.p.agentAction({ action: 'send', session: 'api', message: 'hello' })
    const say = await s.p.confirmAgentAction('yes')
    expect(say).toMatch(/sent|Sent/i)
    expect(s.iterm.writeText).toHaveBeenCalledTimes(1)
  })
  it('a yes from a stale voice is refused and sends nothing', async () => {
    const s = mk({ fresh: false })
    await s.p.agentAction({ action: 'send', session: 'api', message: 'hello' })
    await s.p.confirmAgentAction('yes')
    expect(s.iterm.writeText).not.toHaveBeenCalled()
  })
  it('answerAgentQuestion answers only the question on the floor', () => {
    const s = mk()
    s.cfg.voiceUp = true
    expect(s.p.answerAgentQuestion('x')).toBe('There is no question waiting for an answer.')
    void s.p.queue.ask('Claude', 'Which db?')
    expect(s.spoken).toHaveLength(1)
    expect(s.p.answerAgentQuestion('postgres')).toBe('Passed your answer on to the agent.')
  })
})

describe('sweep timer', () => {
  it('expires overdue actions every 5 s and stops on dispose', () => {
    vi.useFakeTimers()
    const s = mk()
    s.p.start()
    s.p.handle({ type: 'agent_action_propose', action: { type: 'send', sessionKey: 'claude:s1', text: 'hi' } }, s.reply)
    nowMs += 66_000
    vi.advanceTimersByTime(66_000)
    expect(s.sent.some((m) => m.type === 'agent_action_resolved' && m.reason === 'expired')).toBe(true)
    expect(s.p.floor.current()).toBeNull()
    s.p.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('status', () => {
  it('every agent can send in principle (the per-session check is the broker\'s)', async () => {
    const st = (await mk().p.statusMessage()).status as any
    for (const a of ['claude', 'opencode', 'antigravity', 'hermes']) expect(st[a].capabilities.send).toBeTruthy()
  })

  it('adds per-agent capabilities and reachYuri, and iterm permission when typing is on', async () => {
    const s = mk()
    const m = await s.p.statusMessage()
    expect(m.type).toBe('agent_watch_status')
    expect(m.iterm).toBe('granted')
    const st = m.status as any
    expect(st.claude.capabilities).toMatchObject({ reachYuri: true })
    expect(st.antigravity.capabilities.reachYuri).toBe(false)
    expect(st.antigravity.reachYuri).toBeUndefined()
    expect(st.claude.installed).toBe('installed')
    expect(st.hermes.capabilities).toEqual({ watch: true, approve: false, send: 'iterm', launch: true, reachYuri: false })
    expect(st.hermes.reachYuri).toBeUndefined()
    expect(st.hermes.detected).toBe(true)
  })
  it('reads iterm permission only when typeIntoITerm is on (R6)', async () => {
    const s = mk({ typeIn: false })
    const m = await s.p.statusMessage()
    expect(m.iterm).toBe('unknown')
    expect(s.iterm.permission).not.toHaveBeenCalled()
  })
  it('reachYuri is outdated when the config says installed but the token is missing', async () => {
    const s = mk()
    expect(((await s.p.statusMessage()).status as any).claude.reachYuri).toBe('outdated')
    s.tokens.set('claude', true)
    expect(((await s.p.statusMessage()).status as any).claude.reachYuri).toBe('installed')
  })
  it('a not installed config stays not_installed whatever the token', async () => {
    const s = mk({ reach: { reachStatus: vi.fn(async () => 'not_installed') } })
    s.tokens.set('claude', true)
    expect(((await s.p.statusMessage()).status as any).claude.reachYuri).toBe('not_installed')
  })
  it('a notch start proposal refreshes detection too', async () => {
    detect.claude = false
    const s = mk()
    await s.p.statusMessage()
    detect.claude = true
    nowMs += 11_000
    s.p.handle({ type: 'agent_action_propose', action: { type: 'start', agent: 'claude', cwd: '/work/x' } }, s.reply)
    await vi.waitFor(() => expect(s.replies).toHaveLength(1))
    expect(s.replies[0]).toMatchObject({ ok: true })
  })
  it('a permission failure reads as unknown', async () => {
    const s = mk()
    s.iterm.permission.mockRejectedValueOnce(new Error('x'))
    expect((await s.p.statusMessage()).iterm).toBe('unknown')
  })
})

describe('reach', () => {
  it('plan answers the asker; with no endpoint it says so', () => {
    const s = mk()
    s.p.handle({ type: 'agent_reach_plan', agent: 'claude' }, s.reply)
    expect(s.replies[0]).toMatchObject({ type: 'agent_reach_plan', agent: 'claude', plan: { summary: ['http://127.0.0.1:4198/mcp'] } })
    const n = mk({ endpoint: null })
    n.p.handle({ type: 'agent_reach_plan', agent: 'claude' }, n.reply)
    expect(n.replies[0]).toMatchObject({ type: 'agent_reach_plan', agent: 'claude', plan: null })
  })
  it('install mints a token, registers url + token, and reports ok', async () => {
    const s = mk()
    s.p.handle({ type: 'agent_reach_install', agent: 'claude' }, s.reply)
    await vi.waitFor(() => expect(s.replies.some((r) => r.type === 'agent_reach_result')).toBe(true))
    expect(s.claude.installReach).toHaveBeenCalledWith('/tmp/none', { url: 'http://127.0.0.1:4198/mcp', token: 'tok-claude' })
    expect(s.replies.find((r) => r.type === 'agent_reach_result')).toMatchObject({ agent: 'claude', action: 'install', ok: true })
    expect(s.sent.at(-1)).toMatchObject({ type: 'agent_watch_status' })
  })
  it('install is refused with no endpoint (R12): no token minted', async () => {
    const s = mk({ endpoint: null })
    s.p.handle({ type: 'agent_reach_install', agent: 'claude' }, s.reply)
    await vi.waitFor(() => expect(s.replies).toHaveLength(1))
    expect(s.replies[0]).toMatchObject({ type: 'agent_reach_result', ok: false })
    expect(s.deps.reach.tokens.mint).not.toHaveBeenCalled()
    expect(s.claude.installReach).not.toHaveBeenCalled()
  })
  it('a failing first install drops the fresh token, records an error and never reports installed', async () => {
    const s = mk({ reach: { installReach: vi.fn(async () => { throw new Error('claude mcp add failed') }) } })
    s.p.handle({ type: 'agent_reach_install', agent: 'claude' }, s.reply)
    await vi.waitFor(() => expect(s.replies.some((r) => r.type === 'agent_reach_result')).toBe(true))
    expect(s.deps.reach.tokens.restore).toHaveBeenCalledWith('claude', undefined) // no prior install: back to none
    const r = s.replies.find((x) => x.type === 'agent_reach_result')!
    expect(r.ok).toBe(false)
    expect(s.records.at(-1)).toMatchObject({ kind: 'error', status: 'failed' })
  })
  it('remove unregisters then revokes the token; a failed remove keeps the token', async () => {
    const s = mk()
    s.p.handle({ type: 'agent_reach_remove', agent: 'claude' }, s.reply)
    await vi.waitFor(() => expect(s.replies.some((r) => r.type === 'agent_reach_result')).toBe(true))
    expect(s.claude.removeReach).toHaveBeenCalled()
    expect(s.deps.reach.tokens.revoke).toHaveBeenCalledWith('claude')
    const f = mk({ reach: { removeReach: vi.fn(async () => { throw new Error('boom') }) } })
    f.p.handle({ type: 'agent_reach_remove', agent: 'claude' }, f.reply)
    await vi.waitFor(() => expect(f.replies.some((r) => r.type === 'agent_reach_result')).toBe(true))
    expect(f.deps.reach.tokens.revoke).not.toHaveBeenCalled()
    expect(f.replies.find((r) => r.type === 'agent_reach_result')).toMatchObject({ ok: false })
  })
  it('a failed reinstall leaves the previous working token valid', async () => {
    const s = mk({ reach: { installReach: vi.fn(async () => { throw new Error('nope') }) } })
    ;(s.deps.reach.tokens as any).snapshot = vi.fn(() => 'prev-hash')
    ;(s.deps.reach.tokens as any).restore = vi.fn()
    s.p.handle({ type: 'agent_reach_install', agent: 'claude' }, s.reply)
    await vi.waitFor(() => expect(s.replies.some((r) => r.type === 'agent_reach_result')).toBe(true))
    expect((s.deps.reach.tokens as any).restore).toHaveBeenCalledWith('claude', 'prev-hash')
    expect(s.deps.reach.tokens.revoke).not.toHaveBeenCalled()
  })
  it('hermes has no reach in this slice', async () => {
    const s = mk()
    s.p.handle({ type: 'agent_reach_install', agent: 'hermes' }, s.reply)
    await vi.waitFor(() => expect(s.replies).toHaveLength(1))
    expect(s.replies[0]).toMatchObject({ type: 'agent_reach_result', ok: false, message: "Hermes can't reach Yuri." })
    expect(s.deps.reach.tokens.mint).not.toHaveBeenCalled()
  })
  it('antigravity has no reach', async () => {
    const s = mk()
    s.p.handle({ type: 'agent_reach_install', agent: 'antigravity' }, s.reply)
    await vi.waitFor(() => expect(s.replies).toHaveLength(1))
    expect(s.replies[0]).toMatchObject({ type: 'agent_reach_result', ok: false })
    expect(s.deps.reach.tokens.mint).not.toHaveBeenCalled()
  })
})

describe("OpenCode history (the user's v2 service)", () => {
  const oc = sess({ id: 'opencode:ses_u', agent: 'opencode', sessionId: 'ses_u', cwd: '/work/oc', term: undefined, viaServer: true })
  const history = () => ({
    listSessions: vi.fn(async () => [{ id: 'ses_old', title: 'old work', directory: '/work/oc', updated: nowMs - 1000 }]),
    messages: vi.fn(async () => [{ role: 'user' as const, text: 'go' }, { role: 'assistant' as const, text: 'Done: the fix.' }]),
  })

  it('a live OpenCode transcript and Recent come from the injected history', async () => {
    const opencode = history()
    const s = mk({ sessions: [oc], opencode, noLister: true })
    s.p.handle({ type: 'agent_transcript_get', sessionKey: 'opencode:ses_u', limit: 5 }, s.reply)
    s.p.handle({ type: 'agent_recent_get' }, s.reply)
    await vi.waitFor(() => expect(s.replies).toHaveLength(2))
    expect(opencode.messages).toHaveBeenCalledWith('ses_u', 5)
    expect(s.replies).toContainEqual({ type: 'agent_transcript', sessionKey: 'opencode:ses_u', entries: [{ role: 'user', text: 'go' }, { role: 'assistant', text: 'Done: the fix.' }] })
    expect(s.replies).toContainEqual({ type: 'agent_recent', sessions: [expect.objectContaining({ agent: 'opencode', sessionId: 'ses_old', title: 'old work' })] })
  })

  it('a hand-off from an OpenCode session reads its transcript first, so the propose has the reply', async () => {
    const opencode = history()
    const s = mk({ sessions: [oc], opencode })
    s.p.handle({ type: 'agent_action_propose', action: { type: 'handoff', fromKey: 'opencode:ses_u', toAgent: 'claude' } }, s.reply)
    await vi.waitFor(() => expect(s.replies).toHaveLength(1))
    expect(s.replies[0]).toMatchObject({ ok: true })
    expect(s.replies[0].pending.summary).toContain('Done: the fix.')
  })

  it('a send to an OpenCode session goes through promptServer (OpencodeWatch.prompt)', async () => {
    const s = mk({ sessions: [oc] })
    s.p.handle({ type: 'agent_action_propose', action: { type: 'send', sessionKey: 'opencode:ses_u', text: 'run the tests' } }, s.reply)
    const id = s.replies[0].pending.id
    s.p.handle({ type: 'agent_action_confirm', id }, s.reply)
    await vi.waitFor(() => expect(s.replies).toHaveLength(2))
    expect(s.replies[1]).toMatchObject({ ok: true, message: 'Sent.' })
    expect(s.deps.promptServer).toHaveBeenCalledWith('ses_u', 'run the tests')
    expect(s.iterm.writeText).not.toHaveBeenCalled()
  })
})

describe('agent_recent_get', () => {
  const R = [{ agent: 'claude', sessionId: 'a', title: 'one', cwd: '/w', updatedAt: 5 }, { agent: 'opencode', sessionId: 'b', title: 'two', updatedAt: 4 }]
  it('answers the asker only, with all rows', async () => {
    const s = mk({ recent: R })
    expect(s.p.handle({ type: 'agent_recent_get', query: 'x' }, s.reply)).toBe(true)
    await flush()
    expect(s.replies).toEqual([{ type: 'agent_recent', sessions: R }])
    expect(s.sent).toEqual([])
  })
  it('caches for 30 s then refreshes', async () => {
    const s = mk({ recent: R })
    s.p.handle({ type: 'agent_recent_get' }, s.reply)
    await flush()
    nowMs += 29_000
    s.p.handle({ type: 'agent_recent_get' }, s.reply)
    await flush()
    expect(s.deps.listRecent).toHaveBeenCalledTimes(1)
    nowMs += 2_000
    s.p.handle({ type: 'agent_recent_get' }, s.reply)
    await flush()
    expect(s.deps.listRecent).toHaveBeenCalledTimes(2)
  })
  it('a throwing lister answers an empty list', async () => {
    const s = mk()
    ;(s.deps.listRecent as any).mockImplementation(() => { throw new Error('x') })
    s.p.handle({ type: 'agent_recent_get' }, s.reply)
    await flush()
    expect(s.replies).toEqual([{ type: 'agent_recent', sessions: [] }])
  })
})

describe('resume a past session over the socket', () => {
  it('propose with past pins it and confirm opens the tab', async () => {
    const s = mk({ sessions: [] })
    s.p.handle({ type: 'agent_action_propose', action: { type: 'resume', past: { agent: 'claude', sessionId: 'old-1', cwd: '/work/old' } } }, s.reply)
    await vi.waitFor(() => expect(s.replies[0]).toMatchObject({ ok: true }))
    s.p.handle({ type: 'agent_action_confirm', id: s.replies[0]!.pending.id }, s.reply)
    await vi.waitFor(() => expect(s.iterm.openTab).toHaveBeenCalledWith('/work/old', "claude --resume 'old-1'"))
  })
})

describe('final-review fixes', () => {
  it('C1: a yes in the same turn as the proposal is refused; one spoken after the readback sends', async () => {
    const s = mk()
    s.cfg.heard = nowMs - 500 // the request that made Yuri propose
    expect(await s.p.agentAction({ action: 'send', session: 'api', message: 'hello' })).toMatch(/okay\?$/i)
    expect(await s.p.confirmAgentAction('yes')).toBe('Say yes after I read it back.')
    expect(s.iterm.writeText).not.toHaveBeenCalled()
    nowMs += 2_000
    s.cfg.heard = nowMs - 100
    expect(await s.p.confirmAgentAction('yes')).toMatch(/sent/i)
    expect(s.iterm.writeText).toHaveBeenCalledTimes(1)
  })
  it('C1: an agent question can only be answered by an owner utterance made after it was put to Yuri', () => {
    const s = mk()
    s.cfg.voiceUp = true
    s.cfg.heard = nowMs - 10
    void s.p.queue.ask('Claude', 'Which db?')
    expect(s.p.answerAgentQuestion('postgres')).toBe('Answer after I have asked the question.')
    nowMs += 3_000
    s.cfg.heard = nowMs
    expect(s.p.answerAgentQuestion('postgres')).toBe('Passed your answer on to the agent.')
  })
  it('I1: a voice proposal is broadcast with origin voice; a notch one with origin notch', async () => {
    const s = mk()
    await s.p.agentAction({ action: 'send', session: 'api', message: 'hello' })
    s.p.handle({ type: 'agent_action_cancel', id: s.p.broker.pending()[0]!.id }, s.reply)
    s.p.handle({ type: 'agent_action_propose', action: { type: 'send', sessionKey: 'claude:s1', text: 'x' } }, s.reply)
    expect(s.sent.filter((m) => m.type === 'agent_action_pending').map((m) => m.pending.origin)).toEqual(['voice', 'notch'])
  })
  it('the iTerm permission probe is cached for 30 s (R6)', async () => {
    const s = mk()
    await s.p.statusMessage()
    nowMs += 10_000
    await s.p.statusMessage()
    expect(s.iterm.permission).toHaveBeenCalledTimes(1)
    nowMs += 21_000
    await s.p.statusMessage()
    expect(s.iterm.permission).toHaveBeenCalledTimes(2)
  })
  it('a throw while answering a propose never becomes an unhandled rejection', async () => {
    const s = mk()
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      let calls = 0
      s.p.handle({ type: 'agent_action_propose', action: { type: 'start', agent: 'claude', cwd: '/work/x' } }, () => { if (++calls === 1) throw new Error('socket gone') })
      await new Promise((r) => setTimeout(r, 20))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})
