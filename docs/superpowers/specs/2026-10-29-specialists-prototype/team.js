/* Yuri — Team / Specialists prototype. Throwaway: fake data, timers, no daemon.
   Uses the real CSS (/files/yuri.css) and the real orb (/files/orb.js → window.YuriOrb). */
(() => {
  'use strict'
  const $ = (s, el = document) => el.querySelector(s)
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const now = () => Date.now()
  const S = 1000, M = 60 * S

  /* ---------------- data ---------------- */
  const AGENTS = {
    claude: { name: 'Claude Code', ini: 'C', ver: '2.1.310', status: 'ready', approvals: 'cards', readonly: true, cost: 'cost', models: ['haiku', 'sonnet', 'opus'], hint: 'npm install -g @anthropic-ai/claude-code' },
    opencode: { name: 'opencode', ini: 'O', ver: '2.1.2 (Yuri’s pinned copy)', status: 'ready', approvals: 'cards', readonly: true, cost: 'cost', models: ['big-pickle (free)', 'claude-sonnet-4-5', 'gpt-5.1-codex'], hint: 'Yuri fetches her own pinned opencode — nothing to install.' },
    agy: { name: 'Antigravity', ini: 'A', ver: '1.4.9', status: 'ready', approvals: 'shell-only', readonly: false, cost: 'tokens', models: ['gemini-3.8-flash-low', 'gemini-3.8-flash-high', 'claude-opus-4-6-thinking'], hint: 'Install Antigravity, then run agy once to sign in.' },
    codex: { name: 'Codex', ini: 'X', ver: null, status: 'not_installed', approvals: 'unknown', readonly: null, cost: 'unknown', models: ['gpt-5.1-codex'], hint: 'npm install -g @openai/codex\ncodex login' },
  }
  const AGENT_STATUS = {
    ready: { label: 'Ready', tone: 'good' },
    not_signed_in: { label: 'Not signed in', tone: 'warn' },
    not_installed: { label: 'Not installed', tone: 'warn' },
    checking: { label: 'Checking', tone: 'acc' },
  }
  const PERM = {
    readonly: { label: 'Read-only', hint: 'Reads and searches; changes nothing. Needs an agent that can enforce it.' },
    ask: { label: 'Asks first', hint: 'Every edit, command or connector write asks you on screen.' },
    edits: { label: 'Edits its folders', hint: 'Can change files in its folders without asking. Shell commands, sub-agents and anything outside still ask.' },
  }
  const CONNECTORS = ['GitHub', 'Gmail', 'Google Calendar', 'Google Drive', 'Slack', 'Linear', 'Notion']
  const SKILLS = ['code-review', 'superpowers', 'web search', 'exa (MCP)', 'context7 (MCP)', 'playwright (MCP)', 'figma (MCP)']
  const FOLDERS = ['~/Projects/project-yuri', '~/Projects/meesho-orders', '~/Documents/notes', '~/Projects/yuri-code']

  let specialists = [
    { id: 'cr', name: 'Code reviewer', ini: 'CR', agent: 'claude', model: 'sonnet', effort: 'default',
      goodAt: 'Reviewing diffs and pull requests — bugs, risky changes, missing tests.',
      instructions: 'Review like a senior engineer on this repo. Lead with anything blocking, then nits. Cite file:line. Never edit files.',
      perm: 'readonly', folders: ['~/Projects/project-yuri', '~/Projects/meesho-orders'], connectors: ['GitHub'], skills: ['code-review', 'superpowers'] },
    { id: 'rs', name: 'Researcher', ini: 'RS', agent: 'opencode', model: 'big-pickle (free)', effort: 'default',
      goodAt: 'Finding things out on the web and in docs, then writing a short brief with sources.',
      instructions: 'Search widely, prefer primary sources, keep the brief under 300 words, and link everything.',
      perm: 'ask', folders: [], connectors: ['Gmail', 'Google Drive'], skills: ['web search', 'exa (MCP)'] },
    { id: 'im', name: 'Implementer', ini: 'IM', agent: 'agy', model: 'gemini-3.8-flash-high', effort: 'default',
      goodAt: 'Small, well-scoped code changes — then running typecheck and tests.',
      instructions: 'Keep diffs small and match the surrounding code. Run typecheck and tests before you say done.',
      perm: 'edits', folders: ['~/Projects/project-yuri'], connectors: ['GitHub'], skills: ['context7 (MCP)'] },
  ]
  const WORKERS = {
    brain: { name: 'Thinking', ini: 'Y', agent: 'opencode', model: 'big-pickle (free)', kind: 'brain', label: 'Yuri’s brain' },
    job: { name: 'Claude Code job', ini: 'CC', agent: 'claude', model: 'sonnet', kind: 'job', label: 'Plain job · not a specialist' },
  }
  const OWN = [
    { id: 'u1', own: true, name: 'Your Claude Code', ini: 'YC', agent: 'claude', where: 'iTerm · meesho-orders', stage: 'Editing OrderService.java', startedAt: now() - 14 * M },
    { id: 'u2', own: true, name: 'Your OpenCode', ini: 'YO', agent: 'opencode', where: 'project-yuri', stage: 'Idle', startedAt: now() - 41 * M },
  ]

  const whoOf = (run) => specialists.find((s) => s.id === run.who) || WORKERS[run.who]
  const isSpec = (run) => !!specialists.find((s) => s.id === run.who)

  /* ---------------- the run engine ---------------- */
  const allRuns = new Map()
  let runs = []
  let seq = 0
  const pingAt = {}
  let history = []

  function mkRun({ who, task, ago, past = [], cur, script, agent, model }) {
    const w = specialists.find((s) => s.id === who) || WORKERS[who]
    const t0 = now() - ago
    const run = { id: `r${++seq}`, who, task, agent: agent || w.agent, model: model || w.model, startedAt: t0,
      steps: [], log: [], script: script.slice(), status: 'running', pending: null, endedAt: null, cost: 0, tokens: 0, nextLogAt: now() + 1200, archived: false }
    let t = t0
    for (const [label, dur, lines] of past) {
      run.steps.push({ label, start: t, end: t + dur })
      run.log.push({ at: t, text: `→ ${label}` })
      ;(lines || []).forEach((l, i) => run.log.push({ at: t + (i + 1) * dur / ((lines.length || 1) + 1), text: l }))
      t += dur
    }
    if (cur) {
      run.steps.push({ label: cur.label, start: t, end: null, endAt: now() + cur.remain, lines: cur.lines.slice() })
      run.log.push({ at: t, text: `→ ${cur.label}` })
    }
    bill(run, run.log.length)
    allRuns.set(run.id, run)
    runs.push(run)
    return run
  }

  function bill(run, n) {
    const a = AGENTS[run.agent]
    run.tokens += n * (900 + Math.round(Math.random() * 700))
    if (a.cost === 'cost' && run.agent === 'claude') run.cost += n * 0.0042
  }

  function curStep(run) { const s = run.steps[run.steps.length - 1]; return s && s.end == null ? s : null }
  function log(run, text) { run.log.push({ at: now(), text }); pingAt[run.id] = performance.now(); bill(run, 1) }

  function advance(run) {
    const c = curStep(run)
    if (c) c.end = now()
    const next = run.script.shift()
    if (!next) return finish(run, 'done', run.doneText || 'Finished.')
    if (next.end) return finish(run, next.end, next.text)
    if (next.pending) {
      run.status = 'waiting'
      run.pending = { ...next.pending, at: now() }
      run.steps.push({ label: next.pending.kind === 'approval' ? 'Waiting for your OK' : 'Waiting for your answer', start: now(), end: null, wait: true })
      log(run, next.pending.kind === 'approval' ? `asks to run: ${next.pending.cmd}` : `asks: “${next.pending.text}”`)
      announceNeed(run)
      render()
      return
    }
    run.steps.push({ label: next.label, start: now(), end: null, endAt: now() + next.dur, lines: (next.lines || []).slice() })
    log(run, `→ ${next.label}`)
    run.nextLogAt = now() + 900
    render()
  }

  function finish(run, status, text) {
    const c = curStep(run)
    if (c) c.end = now()
    run.status = status
    run.pending = null
    run.endedAt = now()
    run.outcomeText = text
    log(run, status === 'done' ? `✓ ${text}` : status === 'cancelled' ? '■ Stopped.' : `✕ ${text}`)
    setTimeout(() => archive(run), 8000)
    render()
  }

  function archive(run) {
    if (run.archived) return
    run.archived = true
    runs = runs.filter((r) => r !== run)
    const w = whoOf(run)
    history.unshift({ who: run.who, name: w.name, task: run.task, outcome: run.status, dur: run.endedAt - run.startedAt,
      agent: run.agent, model: run.model, cost: run.cost, tokens: run.tokens, when: run.endedAt, fresh: true })
    render()
  }

  function engineTick() {
    const t = now()
    for (const run of runs) {
      if (run.endedAt) continue
      if (run.status === 'waiting') {
        const p = run.pending
        if (p && p.kind === 'question' && p.autoAfter && t - p.at > p.autoAfter) {
          log(run, `No answer yet — ${p.autoText}`)
          resume(run)
        }
        continue
      }
      const c = curStep(run)
      if (!c) { advance(run); continue }
      if (t >= c.endAt) { advance(run); continue }
      if (t >= run.nextLogAt && c.lines && c.lines.length) {
        log(run, c.lines.shift())
        run.nextLogAt = t + 1400 + Math.random() * 1800
      }
    }
  }

  function resume(run) {
    run.pending = null
    run.status = 'running'
    advance(run)
  }

  const act = {
    allow(id) { const r = allRuns.get(id); if (!r || !r.pending) return; log(r, 'You allowed it once.'); resume(r) },
    reject(id) { const r = allRuns.get(id); if (!r || !r.pending) return; finish(r, 'declined', 'You declined, so I stopped.') },
    answer(id, text) { const r = allRuns.get(id); if (!r || !r.pending) return; log(r, `You: ${text || '(blank)'}`); resume(r) },
    stop(id) { const r = allRuns.get(id); if (!r || r.endedAt) return; finish(r, 'cancelled', 'Stopped by you.') },
  }

  /* ---------------- seed ---------------- */
  function seed() {
    runs = []; allRuns.clear(); seq = 0
    mkRun({ who: 'cr', task: 'Review PR #18 — feat/brain-harness', ago: 2 * M + 10 * S,
      past: [['Starting', 6 * S], ['Reading the diff', 64 * S, ['gh pr diff 18 (41 files)', 'read apps/daemon/src/brain/brain-router.ts', 'read apps/daemon/src/brain/tiers.ts']]],
      cur: { label: 'Reading changed files', remain: 9 * S, lines: ['read apps/daemon/src/brain/cli-brains.ts', 'grep "capMs" apps/daemon/src/brain'] },
      script: [
        { pending: { kind: 'approval', cmd: 'pnpm --filter @yuri/daemon test -- brain', why: 'to check the new tier tests pass' } },
        { label: 'Running tests', dur: 12 * S, lines: ['vitest: 412 passed, 0 failed', 'coverage on brain/: 81%'] },
        { label: 'Writing the review', dur: 11 * S, lines: ['drafting: 1 blocking, 2 nits', 'blocking: think deadline ignores capMs on retry'] },
      ] }).doneText = 'Review ready — 1 blocking issue, 2 nits.'

    mkRun({ who: 'rs', task: 'Compare Gemini Live vs OpenAI Realtime pricing', ago: 4 * M + 30 * S,
      past: [['Searching the web', 48 * S, ['search "gemini live api pricing"', 'search "openai realtime api pricing per minute"']],
        ['Reading ai.google.dev/pricing', 70 * S, ['fetch ai.google.dev/gemini-api/docs/pricing']],
        ['Reading openai.com/api/pricing', 95 * S, ['fetch openai.com/api/pricing', 'note: audio in/out priced per 1M tokens']]],
      cur: { label: 'Comparing tiers', remain: 16 * S, lines: ['normalising both to $/hour of talk', 'free tier: 20 req/day vs none'] },
      script: [
        { pending: { kind: 'question', text: 'Should I include committed-use / enterprise pricing, or only pay-as-you-go?', autoAfter: 50 * S, autoText: 'going with pay-as-you-go only.' } },
        { label: 'Writing the brief', dur: 12 * S, lines: ['writing: 4 bullets + table', 'adding 5 source links'] },
      ] }).doneText = 'Brief ready — Gemini Live is ~3× cheaper per hour.'

    mkRun({ who: 'brain', task: 'Planning your afternoon from calendar + inbox', ago: 20 * S,
      past: [['Thinking', 12 * S]],
      cur: { label: 'Using yuri_recall', remain: 6 * S, lines: ['recall: "afternoon", "standup"'] },
      script: [{ label: 'Checking your calendar', dur: 7 * S, lines: ['google-calendar get_events today'] }, { label: 'Writing it up', dur: 5 * S, lines: [] }] }).doneText = 'Answered in the conversation.'

    mkRun({ who: 'job', task: 'Fix the flaky audio-route test', ago: 6 * M,
      past: [['Starting', 8 * S], ['Reading audio.test.ts', 80 * S, ['read src/renderer/lib/audio.test.ts', 'read src/renderer/lib/audio.ts']],
        ['Editing audio.ts', 150 * S, ['edit audio.ts: await route change before assert', 'edit audio.test.ts: fake timers']]],
      cur: { label: 'Running vitest', remain: 22 * S, lines: ['vitest run lib/audio.test.ts', 'retry 1/3…'] },
      script: [{ label: 'Re-running the suite', dur: 26 * S, lines: ['2 tests still failing on CI timing', 'giving up after 3 tries'] },
        { end: 'failed', text: '2 tests still fail — timing on CI.' }] })

    history = [
      { who: 'cr', task: 'Review PR #16 — Mac permissions screen', outcome: 'done', dur: 3 * M + 12 * S, agent: 'claude', model: 'sonnet', cost: 0.21, tokens: 48200, when: now() - 26 * 60 * M },
      { who: 'rs', task: 'How do other assistants show background agents?', outcome: 'done', dur: 5 * M + 40 * S, agent: 'opencode', model: 'big-pickle (free)', cost: 0, tokens: 61000, when: now() - 30 * 60 * M },
      { who: 'im', task: 'Bump to 1.9.1 in all three package.json files', outcome: 'done', dur: 1 * M + 50 * S, agent: 'agy', model: 'gemini-3.8-flash-high', cost: null, tokens: 22400, when: now() - 31 * 60 * M },
      { who: 'job', task: 'Tidy the activity log copy', outcome: 'failed', dur: 2 * M + 5 * S, agent: 'claude', model: 'sonnet', cost: 0.07, tokens: 15100, when: now() - 47 * 60 * M },
      { who: 'im', task: 'Widen Settings to the free stage', outcome: 'declined', dur: 48 * S, agent: 'agy', model: 'gemini-3.8-flash-high', cost: null, tokens: 6900, when: now() - 49 * 60 * M },
      { who: 'cr', task: 'Review the opencode v2 migration', outcome: 'done', dur: 6 * M + 2 * S, agent: 'claude', model: 'sonnet', cost: 0.38, tokens: 91300, when: now() - 5 * 24 * 60 * M },
      { who: 'rs', task: 'Find a pinned uvx for workspace-mcp', outcome: 'done', dur: 2 * M + 30 * S, agent: 'opencode', model: 'big-pickle (free)', cost: 0, tokens: 30200, when: now() - 6 * 24 * 60 * M },
    ].map((h) => ({ ...h, name: (specialists.find((s) => s.id === h.who) || WORKERS[h.who]).name }))
  }

  const SIM = [
    { who: 'im', task: 'Add the Team icon to the rail', say: 'Add the Team icon to the rail, after Routines.', reply: 'Handing that to the Implementer — it’s good at small code changes.',
      script: [{ label: 'Reading Rail.tsx', dur: 8 * S, lines: ['read components/shell/Rail.tsx', 'read styles/shell.css'] },
        { label: 'Editing Rail.tsx', dur: 10 * S, lines: ['edit Rail.tsx: add team route after routines', 'edit stores/ui.ts: ViewId += "team"'] },
        { label: 'Running typecheck', dur: 9 * S, lines: ['pnpm --filter @yuri/desktop-ui typecheck', 'tsc: 0 errors'] }], doneText: 'Done — 2 files changed, typecheck clean.' },
    { who: 'cr', task: 'Review the Implementer’s rail change', say: 'Have the Code reviewer look at that change.', reply: 'Code reviewer’s on it.',
      script: [{ label: 'Reading the diff', dur: 9 * S, lines: ['git diff HEAD~1 -- apps/desktop-ui'] }, { label: 'Writing the review', dur: 8 * S, lines: ['no blocking issues'] }], doneText: 'Looks good — no blocking issues.' },
    { who: 'rs', task: 'What does Raycast show while extensions run?', say: 'How does Raycast show running extensions?', reply: 'I’ll have the Researcher find out.',
      script: [{ label: 'Searching the web', dur: 10 * S, lines: ['search "raycast background extension indicator"'] }, { label: 'Writing the brief', dur: 8 * S, lines: ['3 bullets + 2 links'] }], doneText: 'Brief ready.' },
  ]
  let simIdx = 0
  function simulate() {
    const busy = new Set(runs.filter((r) => !r.endedAt).map((r) => r.who))
    let pick = null
    for (let i = 0; i < SIM.length; i++) { const c = SIM[(simIdx + i) % SIM.length]; if (!busy.has(c.who)) { pick = c; simIdx = (simIdx + i + 1) % SIM.length; break } }
    if (!pick) pick = { who: 'job', task: 'Rename brainTasks → brainProgress in the renderer', say: 'Rename brainTasks to brainProgress.', reply: 'Starting a Claude Code job for that.',
      script: [{ label: 'Searching usages', dur: 8 * S, lines: ['grep -rn brainTasks src/renderer'] }, { label: 'Editing 6 files', dur: 10 * S, lines: ['edit stores/brainTasks.ts'] }] }
    if (busy.has(pick.who)) return
    const r = mkRun({ who: pick.who, task: pick.task, ago: 0, cur: { label: 'Starting', remain: 3 * S, lines: [] }, script: pick.script })
    r.doneText = pick.doneText || 'Done.'
    pingAt[r.id] = performance.now()
    state.flash = { text: `Handing off to ${whoOf(r).name}`, until: now() + 3500 }
    dockTurns.push({ who: 'You', text: pick.say }, { who: 'Yuri', text: pick.reply })
    render()
  }

  /* ---------------- ui state ---------------- */
  const state = {
    view: 'home', tab: 'live', live: 'A', orbV: 'A', own: false, sel: null, open: new Set(), filter: 'all', hint: {}, flash: null,
  }
  const dockTurns = [
    { who: 'You', text: 'Can someone review the brain-harness PR and check the tests?' },
    { who: 'Yuri', text: 'On it — the Code reviewer has it. I’ll tell you if it needs anything.' },
    { who: 'You', text: 'And look up Gemini Live versus Realtime pricing.' },
    { who: 'Yuri', text: 'The Researcher’s on that one.' },
  ]

  /* ---------------- helpers ---------------- */
  function fmtEl(ms) {
    const s = Math.max(0, Math.round(ms / 1000))
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
  }
  function ago(t) {
    const d = now() - t
    if (d < M) return 'just now'
    if (d < 60 * M) return `${Math.round(d / M)}m ago`
    if (d < 24 * 60 * M) return `${Math.round(d / (60 * M))}h ago`
    const days = Math.round(d / (24 * 60 * M))
    return days === 1 ? 'yesterday' : `${days} days ago`
  }
  function stageOf(run) {
    if (run.status === 'waiting') return run.pending?.kind === 'approval' ? 'Waiting for your OK' : 'Waiting for your answer'
    if (run.status === 'done') return 'Done'
    if (run.status === 'failed') return 'Failed'
    if (run.status === 'declined') return 'Declined'
    if (run.status === 'cancelled') return 'Cancelled'
    return curStep(run)?.label || 'Starting'
  }
  const stageKey = (run) => run.status === 'waiting' ? (run.pending?.kind === 'approval' ? 'waiting_approval' : 'waiting_answer') : run.status === 'failed' ? 'failed' : 'thinking'
  const tone = (run) => run.status === 'waiting' ? 'waiting' : run.endedAt ? (run.status === 'failed' ? 'failed' : 'done') : 'running'
  const lastLine = (run) => run.log[run.log.length - 1]?.text || ''
  const costText = (run) => {
    const a = AGENTS[run.agent]
    const tk = `${(run.tokens / 1000).toFixed(1)}k tokens`
    if (a.cost === 'tokens') return `${tk} · agy reports no cost`
    if (run.agent === 'opencode' && run.model.includes('free')) return `$0.00 (free model) · ${tk}`
    return `$${run.cost.toFixed(2)} · ${tk}`
  }
  const modelText = (run) => run.agent === 'agy' ? run.model : `${run.model}`
  const active = () => runs.filter((r) => !r.endedAt)
  const busyCount = () => active().length
  const needs = () => runs.filter((r) => r.status === 'waiting' && r.pending)
  /** Everything "around Yuri": her runs (live + lingering finished), plus the user's own when shown. */
  function orbitItems() {
    const list = runs.filter((r) => !r.endedAt).map((r) => ({ id: r.id, ini: whoOf(r).ini, name: whoOf(r).name, stage: stageOf(r), tone: tone(r), run: r }))
    if (state.own) OWN.forEach((o) => list.push({ id: o.id, ini: o.ini, name: o.name, stage: o.stage, tone: 'own', own: o }))
    return list
  }
  function setHTML(el, html) { if (el && el._sig !== html) { el._sig = html; el.innerHTML = html; return true } return false }

  /* ---------------- rail ---------------- */
  const ROUTES = [
    ['chat', 'Conversation', '<rect x="3" y="5" width="18" height="13" rx="2.6"/><path d="M8 21l4-3"/><path d="M7.5 10h9M7.5 13.5h5.5"/>'],
    ['memory', 'Memory', '<path d="M9.5 4A3.5 3.5 0 0 0 6 7.5v1a3 3 0 0 0-1 5.7v1.3A3.5 3.5 0 0 0 8.5 19H10a2 2 0 0 0 2 2"/><path d="M14.5 4A3.5 3.5 0 0 1 18 7.5v1a3 3 0 0 1 1 5.7v1.3a3.5 3.5 0 0 1-3.5 3.5H14a2 2 0 0 1-2 2"/><path d="M12 3v18"/><path d="M8 8.5h1a3 3 0 0 1 3 3"/><path d="M16 8.5h-1a3 3 0 0 0-3 3"/><path d="M7 14h2a3 3 0 0 1 3 3"/><path d="M17 14h-2a3 3 0 0 0-3 3"/>'],
    ['tools', 'Tools & servers', '<circle cx="6" cy="6" r="2.4"/><circle cx="18" cy="12" r="2.4"/><circle cx="6" cy="18" r="2.4"/><path d="M8.2 7.1l7.6 3.8M8.2 16.9l7.6-3.8"/>'],
    ['integrations', 'Integrations', '<path d="M9 3.5v4.5M15 3.5v4.5"/><path d="M6.5 8h11v3a5.5 5.5 0 0 1-11 0z"/><path d="M12 16.5v4"/>'],
    ['routines', 'Routines', '<path d="M20.5 12a8.5 8.5 0 1 1-2.5-6"/><path d="M20.5 3.5V8H16"/><path d="M12 7.5V12l3 2"/>'],
    // NEW: Team — a constellation: Yuri in the middle, three specialists tethered to her.
    ['team', 'Team', '<circle cx="12" cy="13" r="2.7"/><circle cx="4.8" cy="6" r="1.9"/><circle cx="19.2" cy="6" r="1.9"/><circle cx="12" cy="21" r="1.4"/><path d="M6.3 7.4l3.6 3.6M17.7 7.4l-3.6 3.6M12 15.7v3.9"/>'],
    ['activity', 'Activity', '<path d="M3 13h3.6l2-5.5 3 11L17 6.5l1.7 6.5H21"/>'],
    ['usage', 'Usage & quota', '<path d="M4.5 18.5a8.5 8.5 0 1 1 15 0"/><path d="M12 14.5l3.6-3.8"/><circle cx="12" cy="15.5" r="1.3"/>'],
    ['harness', 'Harness', '<path d="M12 2l7 4v6c0 5-3.5 9.5-7 11-3.5-1.5-7-6-7-11V6l7-4z"/><path d="M9 12l2 2 4-4"/>'],
    ['models', 'Models & keys', '<rect x="8" y="8" width="8" height="8" rx="2"/><path d="M10 4.5v3.5M14 4.5v3.5M10 16v3.5M14 16v3.5M4.5 10H8M4.5 14H8M16 10h3.5M16 14h3.5"/>'],
    ['settings', 'Settings', '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>'],
  ]
  function renderRail() {
    const n = needs().length
    setHTML($('#rail-routes'), ROUTES.map(([id, label, svg]) => {
      const badge = id === 'team' && n > 0 ? `<span class="ric-badge" aria-hidden="true">${n}</span>` : ''
      return `<button type="button" class="ric${id === 'team' ? ' tm-new' : ''}" title="${label}" aria-label="${label}${id === 'team' && n ? ` (${n})` : ''}" data-act="route" data-id="${id}"${state.view === id ? ' aria-current="true"' : ''}><svg viewBox="0 0 24 24">${svg}</svg>${badge}</button>`
    }).join(''))
  }

  /* ---------------- home ---------------- */
  function renderClock() {
    const d = new Date()
    let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12
    const mm = String(d.getMinutes()).padStart(2, '0'), ss = String(d.getSeconds()).padStart(2, '0')
    $('#hclock-t').textContent = `${h}:${mm}:${ss} ${ap}`
    $('#hclock-d').innerHTML = `${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.getDay()]} ${d.getDate()} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()]}<br>${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}`
  }

  function renderNeeds() {
    const items = needs().map((r) => ({ r, kind: r.pending.kind }))
    const html = `<div class="ghead"><b>Needs you</b>${items.length + 1 > 0 ? `<span class="count">${items.length + 1}</span>` : ''}</div>
      <ul class="asks">${items.map(({ r, kind }) => `<li class="ask"><span class="pip" data-tone="${kind === 'approval' ? 'warn' : 'plan'}"></span><div>
        <div class="who">${esc(whoOf(r).name)} · ${esc(AGENTS[r.agent].name)}</div>
        <div class="txt">${kind === 'approval' ? `Wants to run <code>${esc(r.pending.cmd)}</code>` : `“${esc(r.pending.text)}”`}</div>
        <div class="acts">${kind === 'approval'
          ? `<button type="button" class="hbtn hbtn-pri" data-act="allow" data-id="${r.id}">Allow once</button><button type="button" class="hbtn" data-act="reject" data-id="${r.id}">Reject</button>`
          : `<button type="button" class="hbtn hbtn-pri" data-act="open-run" data-id="${r.id}">Answer</button>`}</div></div></li>`).join('')}
        <li class="ask"><span class="pip" data-tone="acc"></span><div><div class="who">Morning inbox sweep</div><div class="txt">Ready</div><div class="acts"><button type="button" class="hbtn">Open</button></div></div></li>
      </ul>`
    setHTML($('#needs'), html)
  }

  const TAG = { running: ['Running', 'tag run'], waiting: ['Waiting on you', 'tag attn'], done: ['Done', 'tag'], failed: ['Failed', 'tag bad'] }
  function renderMotion() {
    const rs = runs.slice().sort((a, b) => (b.status === 'waiting') - (a.status === 'waiting') || b.startedAt - a.startedAt)
    const own = state.own ? OWN : []
    const count = rs.length + own.length
    const rows = rs.map((r) => {
      const w = whoOf(r), tg = tone(r), [lab, cls] = TAG[tg] || TAG.done, open = state.open.has(r.id)
      const fin = !!r.endedAt
      return `<li class="mrow brain${fin ? ' fin' : ''}" data-stage="${stageKey(r)}">
        <span class="av" data-tone="${tg}">${esc(w.ini)}</span>
        <div><button type="button" class="mmain" aria-expanded="${open}" data-act="toggle-log" data-id="${r.id}">
          <span class="name">${esc(w.name)}${isSpec(r) ? '' : ` <span class="tm-kind">${esc(w.label)}</span>`}</span>
          <span class="sub"><span class="stg">${esc(stageOf(r))}</span> · ${fmtEl((r.endedAt || now()) - r.startedAt)} · ${esc(r.model)}</span>
          ${!open ? `<span class="sub last">${esc(lastLine(r))}</span>` : ''}
        </button>${open ? `<pre class="mlog" role="log" aria-label="Live log">${esc(r.log.map((l) => l.text).join('\n'))}</pre>` : ''}</div>
        <span class="mside"><span class="${cls}">${r.status === 'declined' ? 'Declined' : r.status === 'cancelled' ? 'Cancelled' : lab}</span>${!fin ? `<button type="button" class="mcancel" data-act="stop" data-id="${r.id}" aria-label="Cancel ${esc(w.name)}">Cancel</button>` : ''}</span>
      </li>`
    }).join('') + own.map((o) => `<li class="mrow tm-own"><span class="av">${o.ini}</span><div><div class="name">${esc(o.name)}</div><div class="sub">${esc(o.where)} · ${esc(o.stage)}</div></div><span class="tag">Yours</span></li>`).join('')
    const html = `<div class="ghead"><b>In motion</b>${count ? `<span>· ${count}</span>` : ''}<button type="button" class="more" data-act="route" data-id="team">Team</button></div>
      ${count ? `<ul class="motion">${rows}</ul>` : '<div class="gempty">Nothing running right now.</div>'}`
    if (setHTML($('#motion'), html)) $('#motion').querySelectorAll('.mlog').forEach((p) => { p.scrollTop = p.scrollHeight })
  }

  function renderDoing() {
    const brain = runs.find((r) => r.who === 'brain' && !r.endedAt)
    const pills = []
    if (state.flash && state.flash.until > now()) pills.push(`<span class="pill acc">${SPIN} ${esc(state.flash.text)}…</span>`)
    if (brain) pills.push(`<span class="pill acc">${SPIN} Thinking — ${esc(stageOf(brain).charAt(0).toLowerCase() + stageOf(brain).slice(1))}…</span>`)
    setHTML($('#doing'), pills.length ? `<span class="doing-lead">Yuri is</span>${pills.join('')}` : '')
    $('#doing').style.display = pills.length ? '' : 'none'
  }
  const SPIN = '<svg class="spin" width="12" height="12" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>'

  function renderDock() {
    const b = busyCount(), n = needs().length
    $('#dock-doing').textContent = b ? `Doing (${b})` : 'Doing'
    setHTML($('#dstatus'), n ? `<b>${n === 1 ? 'One thing needs you' : `${n} things need you`}</b> — see Needs you` : b ? `<b>Working</b> ${b} ${b === 1 ? 'task' : 'tasks'} in the background` : '<b>Listening</b> say the word')
    $('#dstatus').className = `dstatus ${n ? 'attn' : b ? 'working' : ''}`
    if (setHTML($('#dthread'), dockTurns.map((t) => `<div class="turn ${t.who === 'Yuri' ? 'her' : 'mine'}"><span class="turn-who">${t.who}</span><span class="turn-text">${esc(t.text)}</span></div>`).join(''))) {
      const el = $('#dthread'); el.scrollTop = el.scrollHeight
    }
  }

  function renderHaloChips() {
    const items = orbitItems()
    const chip = (it) => `<button type="button" class="tm-hchip" data-tone="${it.tone}" data-act="open-item" data-id="${it.id}"><i></i>${esc(it.name)}<span>${esc(it.stage.toLowerCase())}</span></button>`
    const html = state.orbV === 'B' ? items.map(chip).join('') : ''
    setHTML($('#halochips'), html)
    setHTML($('#cornerchips'), html)
  }

  /* ---------------- team view ---------------- */
  function renderView() {
    const panel = $('#vpanel')
    panel.dataset.open = String(state.view !== 'home')
    panel.setAttribute('aria-hidden', String(state.view === 'home'))
    panel.dataset.view = state.view
    const isTeam = state.view === 'team'
    $('#team').hidden = !isTeam
    $('#stub').hidden = isTeam || state.view === 'home'
    if (!isTeam && state.view !== 'home') {
      const r = ROUTES.find((x) => x[0] === state.view)
      setHTML($('#stub'), `<header class="viewhead"><h2 class="viewtitle">${esc(r ? r[1] : '')}</h2><p class="viewsub">Not part of this prototype.</p></header><div class="empty"><b>Prototype</b>Only Home and Team are built. Open Team from the rail.</div>`)
    }
    const away = state.view !== 'home'
    document.querySelectorAll('.glance,.naming').forEach((el) => { el.dataset.away = String(away); el.toggleAttribute('inert', away) })
    $('#orbhome').dataset.shown = String(away)
    if (!isTeam) { closeSideIfHidden(); return }

    document.querySelectorAll('#team .ptabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.id === state.tab)))
    ;['live', 'specs', 'agents', 'history'].forEach((t) => { $(`#tab-${t}`).hidden = state.tab !== t })
    const n = needs().length, b = busyCount()
    $('#tab-count-live').textContent = b ? ` (${b})` : ''
    if (state.tab === 'live') renderLive()
    if (state.tab === 'specs') renderSpecs()
    if (state.tab === 'agents') renderAgents()
    if (state.tab === 'history') renderHistory()
    renderSide()
    void n
  }

  function renderLive() {
    const b = busyCount(), n = needs().length
    setHTML($('#live-sum'), `<span class="tm-sum"><b>${b}</b> working for Yuri${n ? ` · <b class="warn">${n}</b> need${n === 1 ? 's' : ''} you` : ''}${state.own ? ` · <b class="dim">${OWN.length}</b> of yours (watched)` : ''}</span>`)
    $('#live-a').hidden = state.live !== 'A'
    $('#live-b').hidden = state.live !== 'B'
    const idle = specialists.filter((s) => !runs.some((r) => r.who === s.id && !r.endedAt))
    setHTML($('#roster'), `<span class="flabel">Idle</span>${idle.length ? idle.map((s) => `<button type="button" class="chip tm-idle" data-act="edit-spec" data-id="${s.id}" title="${esc(s.goodAt)}"><span class="tm-mini">${s.ini}</span>${esc(s.name)} <span class="dim">· ${esc(AGENTS[s.agent].name)}</span></button>`).join('') : '<span class="tm-dim">Everyone’s busy.</span>'}`
      + (state.own ? `<span class="tm-rsep"></span><span class="flabel">Yours</span>${OWN.map((o) => `<button type="button" class="chip tm-ownchip" data-act="select" data-id="${o.id}" data-on="${state.sel === o.id}"><span class="tm-mini">${o.ini}</span>${esc(o.name)} <span class="dim">· ${esc(o.stage.toLowerCase())}</span></button>`).join('')}` : ''))
    if (state.live === 'A') ensureCore(); else stopCore()
    if (state.live === 'B') renderLanes()
  }

  /* Constellation (variant A): keyed SVG nodes, lerped every frame. */
  const cons = { nodes: new Map(), w: 0, h: 0 }
  function consTargets() {
    const el = $('#live-a'), side = $('#side')
    const full = el.clientWidth, h = el.clientHeight - 46
    // With the run panel open the constellation re-centres in what is left of the view —
    // unless that would leave too little, and then the panel simply covers its right side.
    const covered = side.dataset.open === 'true' ? Math.max(0, el.getBoundingClientRect().right - side.getBoundingClientRect().left) : 0
    const w = full - covered >= 400 ? full - covered : full
    cons.w = full; cons.h = h
    const cx = w / 2, cy = h * 0.47
    const yours = runs.filter((r) => !r.endedAt || r.endedAt > now() - 8000)
    // Two arcs either side of her (labels sit under each node), so nothing lands on the core
    // and a wide view is used sideways rather than stacked into a tall ring.
    const Rx = Math.max(130, Math.min(w * 0.32, 250))
    const cols = [[], []]
    yours.forEach((r, i) => cols[(i + 1) % 2].push(r))
    const out = []
    cols.forEach((col, side_) => {
      const k = col.length
      const gap = Math.min(118, (h - 70) / Math.max(1, k))
      col.forEach((r, i) => {
        const y = cy - 18 + (i - (k - 1) / 2) * gap
        const dn = (y - cy) / (h / 2)
        const x = cx + (side_ ? 1 : -1) * Rx * (1 - 0.22 * dn * dn)
        out.push({ id: r.id, x: Math.max(110, Math.min(w - 110, x)), y, run: r })
      })
    })
    return { cx, cy, list: out }
  }
  const SVGNS = 'http://www.w3.org/2000/svg'
  const mk = (tag, attrs = {}, parent) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e }
  function consFrame() {
    if (state.view !== 'team' || state.tab !== 'live' || state.live !== 'A') return
    const svg = $('#cons'), { cx, cy, list } = consTargets()
    svg.setAttribute('viewBox', `0 0 ${cons.w} ${cons.h}`)
    const core = $('#core'); core.style.left = `${cx - 80}px`; core.style.top = `${cy - 80}px`
    $('#core-name').style.left = `${cx}px`; $('#core-name').style.top = `${cy + 58}px`
    const seen = new Set()
    const pnow = performance.now()
    for (const it of list) {
      seen.add(it.id)
      let n = cons.nodes.get(it.id)
      if (!n) {
        const g = mk('g', { class: 'tm-node', 'data-id': it.id, tabindex: '0', role: 'button' }, $('#cons-nodes'))
        const teth = mk('line', { class: 'tm-teth' }, $('#cons-teth'))
        const flow = mk('line', { class: 'tm-flow' }, $('#cons-teth'))
        mk('rect', { class: 'tm-sel', x: -27, y: -27, width: 54, height: 54, rx: 15 }, g)
        mk('rect', { class: 'tm-box', x: -21, y: -21, width: 42, height: 42, rx: 11 }, g)
        const ini = mk('text', { class: 'tm-ini', 'text-anchor': 'middle', y: 5 }, g)
        const nm = mk('text', { class: 'tm-nname', 'text-anchor': 'middle', y: 40 }, g)
        const st = mk('text', { class: 'tm-nstage', 'text-anchor': 'middle', y: 55 }, g)
        const ag = mk('text', { class: 'tm-nagent', 'text-anchor': 'middle', y: 69 }, g)
        n = { g, teth, flow, ini, nm, st, ag, x: cx, y: cy }
        if (reduced) { n.x = it.x; n.y = it.y }
        cons.nodes.set(it.id, n)
      }
      n.x += (it.x - n.x) * (reduced ? 1 : 0.12); n.y += (it.y - n.y) * (reduced ? 1 : 0.12)
      n.g.setAttribute('transform', `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`)
      const r = it.run, o = it.own
      const tn = o ? 'own' : tone(r)
      n.g.dataset.tone = tn
      n.g.dataset.sel = String(state.sel === it.id)
      n.g.dataset.kind = o ? 'own' : isSpec(r) ? 'spec' : 'worker'
      n.ini.textContent = o ? o.ini : whoOf(r).ini
      n.nm.textContent = o ? o.name : whoOf(r).name
      n.st.textContent = o ? o.stage : stageOf(r)
      n.ag.textContent = o ? `yours · ${o.where}` : `${AGENTS[r.agent].name} · ${r.model}`
      if (o) { n.teth.style.display = 'none'; n.flow.style.display = 'none'; continue }
      const dx = n.x - cx, dy = n.y - cy, L = Math.hypot(dx, dy) || 1
      const x1 = cx + dx / L * 62, y1 = cy + dy / L * 62, x2 = n.x - dx / L * 26, y2 = n.y - dy / L * 26
      for (const l of [n.teth, n.flow]) { l.setAttribute('x1', x2.toFixed(1)); l.setAttribute('y1', y2.toFixed(1)); l.setAttribute('x2', x1.toFixed(1)); l.setAttribute('y2', y1.toFixed(1)); l.style.display = '' }
      n.flow.dataset.tone = tn
      n.teth.dataset.ping = String(pnow - (pingAt[r.id] || 0) < 700)
    }
    for (const [id, n] of cons.nodes) if (!seen.has(id)) { n.g.remove(); n.teth.remove(); n.flow.remove(); cons.nodes.delete(id) }
  }

  let core = null
  function ensureCore() {
    if (core) return
    core = window.YuriOrb ? window.YuriOrb.mountOrb($('#core'), { mode: 'mini', points: reduced ? 600 : 1500, inputs: () => ({ engaged: false, busy: busyCount() }) }) : null
  }
  function stopCore() { if (core) { core.stop(); core = null } }

  /* Lanes (variant B) */
  const WIN = 10 * M
  function renderLanes() {
    const t = now(), from = t - WIN
    const pct = (x) => Math.max(0, Math.min(100, (x - from) / WIN * 100))
    setHTML($('#lanes-axis'), `<span></span><div class="tm-ticks">${[10, 8, 6, 4, 2].map((m) => `<i style="left:${100 - m * 10}%">−${m}m</i>`).join('')}<i class="now" style="left:100%">now</i></div>`)
    const host = $('#lanes-rows')
    const items = runs.map((r) => ({ id: r.id, r })).concat(state.own ? OWN.map((o) => ({ id: o.id, o })) : [])
    const seen = new Set()
    items.forEach((it, idx) => {
      seen.add(it.id)
      let lane = host.querySelector(`[data-lane="${it.id}"]`)
      if (!lane) {
        lane = document.createElement('div')
        lane.className = 'tm-lane'; lane.dataset.lane = it.id; lane.dataset.act = 'select'; lane.dataset.id = it.id
        lane.innerHTML = '<div class="tm-lhead"><span class="tm-av"></span><div><div class="tm-lname"></div><div class="tm-lsub"></div></div></div><div class="tm-track"><span class="tm-nowline"></span></div>'
        host.appendChild(lane)
      }
      if (host.children[idx] !== lane) host.insertBefore(lane, host.children[idx])
      const r = it.r, o = it.o
      lane.dataset.tone = o ? 'own' : tone(r)
      lane.dataset.sel = String(state.sel === it.id)
      lane.querySelector('.tm-av').textContent = o ? o.ini : whoOf(r).ini
      lane.querySelector('.tm-av').dataset.tone = o ? 'own' : tone(r)
      lane.querySelector('.tm-lname').textContent = o ? o.name : whoOf(r).name
      const sub = o ? `<span>${esc(o.stage)}</span> · yours · ${esc(o.where)}` : `<span class="stg">${esc(stageOf(r))}</span> · ${fmtEl((r.endedAt || t) - r.startedAt)} · ${esc(AGENTS[r.agent].name)} · ${esc(r.model)}`
      setHTML(lane.querySelector('.tm-lsub'), sub)
      const track = lane.querySelector('.tm-track')
      const steps = o ? [{ label: 'watching only — steps unknown', start: o.startedAt, end: null, own: true }] : r.steps
      steps.forEach((s, i) => {
        let blk = track.querySelector(`[data-i="${i}"]`)
        if (!blk) { blk = document.createElement('span'); blk.className = 'tm-blk'; blk.dataset.i = i; track.appendChild(blk) }
        const end = s.end ?? (r && r.endedAt) ?? t
        const l = pct(s.start), wd = Math.max(0.6, pct(end) - l)
        blk.style.left = `${l}%`; blk.style.width = `${wd}%`
        blk.hidden = end < from
        const cur = s.end == null && !(r && r.endedAt)
        blk.classList.toggle('cur', cur && !s.own)
        blk.classList.toggle('wait', !!s.wait)
        blk.classList.toggle('own', !!s.own)
        blk.title = `${s.label} · ${fmtEl(end - s.start)}`
        if (blk.textContent !== s.label) blk.textContent = s.label
      })
      ;[...track.querySelectorAll('.tm-blk')].forEach((b) => { if (+b.dataset.i >= steps.length) b.remove() })
      let endm = track.querySelector('.tm-endm')
      if (r && r.endedAt) {
        if (!endm) { endm = document.createElement('span'); endm.className = 'tm-endm'; track.appendChild(endm) }
        endm.style.left = `${pct(r.endedAt)}%`; endm.dataset.tone = r.status; endm.title = r.outcomeText || ''
      } else if (endm) endm.remove()
      if (r) track.dataset.ping = String(performance.now() - (pingAt[r.id] || 0) < 900)
    })
    ;[...host.children].forEach((c) => { if (!seen.has(c.dataset.lane)) c.remove() })
    $('#lanes-empty').hidden = items.length > 0
  }

  /* Side panel (the real SidePanel markup) */
  function selItem() {
    if (!state.sel) return null
    const r = allRuns.get(state.sel)
    if (r) return { r }
    const o = OWN.find((x) => x.id === state.sel)
    return o && state.own ? { o } : null
  }
  function closeSideIfHidden() { const sp = $('#side'); sp.dataset.open = 'false'; sp.setAttribute('aria-hidden', 'true'); sp.inert = true }
  function renderSide() {
    const it = selItem(), sp = $('#side')
    const open = !!it && state.view === 'team' && state.tab === 'live'
    sp.dataset.open = String(open); sp.setAttribute('aria-hidden', String(!open)); sp.inert = !open
    if (!it) return
    if (it.o) {
      const o = it.o
      $('#sp-badge').textContent = `${AGENTS[o.agent].name} · yours`
      $('#sp-title').textContent = o.name
      $('#sp-sub').textContent = `${o.where} — watched by the notch, not working for Yuri.`
      setHTML($('#sp-actions'), '<button type="button" class="btn">Focus in iTerm</button>')
      setHTML($('#sp-pending'), '')
      setHTML($('#sp-facts'), fact('Status', o.stage) + fact('Running for', fmtEl(now() - o.startedAt)) + fact('Cost', 'Not tracked for your own sessions'))
      setHTML($('#sp-log'), 'Your own session’s transcript lives in the notch.')
      return
    }
    const r = it.r, w = whoOf(r), sp2 = isSpec(r) ? specialists.find((s) => s.id === r.who) : null
    $('#sp-badge').textContent = `${AGENTS[r.agent].name} · ${r.model}${sp2 ? ` · ${sp2.effort}` : ''}`
    $('#sp-title').textContent = w.name
    $('#sp-sub').textContent = r.task
    setHTML($('#sp-actions'), r.endedAt ? `<span class="pill ${r.status === 'done' ? 'good' : r.status === 'failed' ? 'bad' : ''}">${esc(stageOf(r))}</span>` : `<button type="button" class="btn danger" data-act="stop" data-id="${r.id}">Stop</button>${sp2 ? `<button type="button" class="btn" data-act="edit-spec" data-id="${sp2.id}">Edit specialist</button>` : ''}`)
    const p = r.pending
    setHTML($('#sp-pending'), !p ? '' : p.kind === 'approval'
      ? `<div class="tm-ask" data-k="${r.id}-a"><div class="flabel">Needs your OK</div><div class="tm-asktxt">Wants to run this ${esc(p.why)}:</div><pre class="approval-target">${esc(p.cmd)}</pre>
         <div class="frow"><button type="button" class="btn primary" data-act="allow" data-id="${r.id}">Allow once</button><button type="button" class="btn" data-act="reject" data-id="${r.id}">Reject</button></div></div>`
      : `<div class="tm-ask q" data-k="${r.id}-q"><div class="flabel">Asks you</div><div class="tm-asktxt">“${esc(p.text)}”</div>
         <textarea rows="2" id="sp-answer" placeholder="Type an answer — Enter sends"></textarea>
         <div class="frow"><button type="button" class="btn primary" data-act="answer" data-id="${r.id}">Send answer</button></div></div>`)
    setHTML($('#sp-facts'), fact('Stage', stageOf(r)) + fact('Elapsed', fmtEl((r.endedAt || now()) - r.startedAt)) + fact('Cost so far', costText(r)) +
      fact('Permission', sp2 ? PERM[sp2.perm].label : r.who === 'brain' ? 'Read-only (think)' : 'Default job profile') + fact('Picked', sp2 ? (r.who === 'im' ? 'By Yuri, from “Good at”' : 'You named it') : 'Not a specialist'))
    const lg = $('#sp-log')
    if (setHTML(lg, esc(r.log.map((l) => `${new Date(l.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}  ${l.text}`).join('\n')))) lg.scrollTop = lg.scrollHeight
  }
  const fact = (k, v) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`

  function renderSpecs() {
    const card = (s) => {
      const run = runs.find((r) => r.who === s.id && !r.endedAt)
      const st = run ? (run.status === 'waiting' ? '<span class="pill warn">Needs you</span>' : `<span class="pill acc">${esc(stageOf(run))}</span>`) : '<span class="pill">Idle</span>'
      const a = AGENTS[s.agent]
      return `<div class="row tm-spec" data-tone="${run ? (run.status === 'waiting' ? 'warn' : 'acc') : ''}">
        <span class="tm-av" data-tone="${run ? tone(run) : ''}">${esc(s.ini)}</span>
        <div class="row-main">
          <span class="row-title">${esc(s.name)} ${st}</span>
          <span class="tm-good">Good at: ${esc(s.goodAt)}</span>
          <dl class="tm-facts tm-facts-3">
            ${fact('Agent', a.name)}${fact('Model · effort', `${s.model} · ${s.agent === 'agy' ? 'in model id' : s.effort}`)}${fact('Permission', PERM[s.perm].label)}
            ${fact('Folders', s.folders.length ? s.folders.join(', ') : 'None — no file access')}${fact('Connectors', s.connectors.join(', ') || 'None')}${fact('Skills & MCP', s.skills.join(', ') || 'None')}
          </dl>
          <details class="tm-instr"><summary>Instructions</summary><div class="code">${esc(s.instructions)}</div></details>
          ${s.agent === 'agy' && s.perm === 'readonly' ? '<span class="fwarn">Antigravity can’t enforce read-only — Yuri won’t give it read-only work.</span>' : ''}
        </div>
        <div class="row-actions"><button type="button" class="btn" data-act="edit-spec" data-id="${s.id}">Edit</button></div>
      </div>`
    }
    setHTML($('#tab-specs'), `<div class="viewsec"><h3>Specialists <span class="ct">${specialists.length}</span></h3><div class="rule"></div>
      <p>Roles on top of an agent. Yuri picks one herself by its “Good at” line, or you name it — “have the Code reviewer look at this”. One specialist per task; several can work at once.</p>
      <div class="frow tm-newrow"><button type="button" class="btn primary" data-act="new-spec">${PLUS} New specialist</button></div>
      <div class="rows">${specialists.map(card).join('')}</div></div>
      <div class="viewsec"><h3>Also working for Yuri</h3><div class="rule"></div>
      <div class="rows"><div class="row tight"><span class="tm-av sm">Y</span><div class="row-main"><span class="row-title">Her brain</span><span class="row-sub">opencode · thinks, roll-ups, studies — set in Settings → Her brain</span></div></div>
      <div class="row tight"><span class="tm-av sm">CC</span><div class="row-main"><span class="row-title">Plain jobs</span><span class="row-sub">A Claude Code or agy job she starts without a specialist (“run an agent to…”)</span></div></div></div></div>`)
  }
  const PLUS = '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>'

  function renderAgents() {
    const capPill = (ok, yes, no, warnNo = true) => `<span class="pill ${ok ? 'good' : warnNo ? 'warn' : ''}">${ok ? yes : no}</span>`
    const row = (id) => {
      const a = AGENTS[id], st = AGENT_STATUS[a.status]
      const caps = a.status === 'not_installed' ? '<span class="row-sub">Install it to see what it can do.</span>' : `<span class="tm-caps">
        ${a.approvals === 'cards' ? capPill(true, 'Approvals on screen') : capPill(false, '', 'Shell approvals only')}
        ${capPill(a.readonly, 'Read-only enforced', 'Read-only not enforced')}
        ${a.cost === 'cost' ? capPill(true, 'Reports cost') : capPill(false, '', 'Tokens only', false)}</span>`
      const used = specialists.filter((s) => s.agent === id).map((s) => s.name)
      return `<div class="row tm-agent"><span class="intg-logo initial" aria-hidden="true">${a.ini}</span>
        <div class="row-main"><span class="row-title">${esc(a.name)} ${a.ver ? `<span class="tm-ver">${esc(a.ver)}</span>` : ''}</span>${caps}
          <span class="row-sub">${used.length ? `Specialists: ${esc(used.join(', '))}` : 'No specialists use it yet.'}${id === 'opencode' ? ' · also her brain' : ''}</span>
          ${state.hint[id] ? `<div class="code">${esc(a.hint)}</div>` : ''}</div>
        <div class="tm-agside"><span class="intg-state ${st.tone}"><span class="dotmark ${st.tone}"></span>${a.status === 'checking' ? '<span class="spinner"></span>' : ''}${st.label}</span>
          ${a.status === 'not_installed' ? `<button type="button" class="btn" data-act="hint" data-id="${id}">Install hint</button>` : `<button type="button" class="btn" data-act="refresh" data-id="${id}">${REFRESH} Refresh</button>`}</div></div>`
    }
    setHTML($('#tab-agents'), `<div class="viewsec"><h3>Agents on this Mac <span class="ct">${Object.values(AGENTS).filter((a) => a.status === 'ready').length} ready</span></h3><div class="rule"></div>
      <p>The command-line agents a specialist can run on. Yuri checks each one’s version and sign-in; what it can do decides which work it may take.</p>
      <div class="rows">${Object.keys(AGENTS).map(row).join('')}</div></div>`)
  }
  const REFRESH = '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/></svg>'

  function renderHistory() {
    const OUT = { done: ['Done', 'good', 'good'], failed: ['Failed', 'bad', 'bad'], declined: ['Declined', 'warn', 'warn'], cancelled: ['Stopped', '', ''] }
    const whos = [['all', 'All'], ...specialists.map((s) => [s.id, s.name]), ['brain', 'Thinking'], ['job', 'Plain jobs']]
    const list = history.filter((h) => state.filter === 'all' || h.who === state.filter)
    const cost = (h) => h.agent === 'agy' ? `${(h.tokens / 1000).toFixed(1)}k tok` : h.cost ? `$${h.cost.toFixed(2)}` : '$0.00'
    setHTML($('#tab-history'), `<div class="chips tm-hfilter" role="group" aria-label="Filter by specialist">${whos.map(([id, l]) => `<button type="button" class="chip" data-on="${state.filter === id}" data-act="filter" data-id="${id}">${esc(l)} <span class="intg-chip-n">${id === 'all' ? history.length : history.filter((h) => h.who === id).length}</span></button>`).join('')}</div>
      ${list.length ? `<div class="rows">${list.map((h) => { const [lab, pill, t] = OUT[h.outcome]; return `<div class="row tight tm-hrow${h.fresh ? ' fresh' : ''}" data-tone="${t}">
        <div class="row-main"><span class="row-title">${esc(h.task)}</span><span class="row-sub">${esc(h.name)} · ${esc(AGENTS[h.agent].name)} · ${esc(h.model)}</span></div>
        <span class="pill ${pill}">${lab}</span><span class="row-time tm-hnum">${fmtEl(h.dur)}</span><span class="row-time tm-hnum" title="${h.agent === 'agy' ? 'agy reports tokens only' : 'The agent’s own estimate'}">${cost(h)}</span><span class="row-time tm-hwhen">${ago(h.when)}</span></div>` }).join('')}</div>`
        : '<div class="empty"><b>Nothing yet</b>Runs land here when they finish.</div>'}`)
  }

  /* ---------------- specialist form (real forms.css + overlay) ---------------- */
  let draft = null
  function openForm(id) {
    const s = id ? specialists.find((x) => x.id === id) : null
    draft = s ? JSON.parse(JSON.stringify(s)) : { id: null, name: '', ini: '', agent: 'claude', model: 'sonnet', effort: 'default', goodAt: '', instructions: '', perm: 'ask', folders: [], connectors: [], skills: [] }
    const host = document.createElement('div')
    host.id = 'formhost'
    document.body.appendChild(host)
    drawForm()
  }
  function closeForm() { $('#formhost')?.remove(); draft = null }
  function drawForm() {
    const d = draft, a = AGENTS[d.agent], title = d.id ? `Edit ${d.name}` : 'New specialist'
    const opt = (v, l, dis) => `<option value="${v}"${d.agent === v ? ' selected' : ''}${dis ? ' disabled' : ''}>${l}</option>`
    $('#formhost').innerHTML = `<div class="scrim" data-act="scrim"><div class="modal intg-modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head"><div class="intg-modal-title"><h2>${esc(title)}</h2></div><button type="button" class="iconbtn" data-act="close-form" aria-label="Close">${XSVG}</button></div>
      <div class="modal-body scrollarea"><form class="rt-form" id="specform" autocomplete="off">
        <div class="field"><label for="f-name">Name</label><input id="f-name" type="text" value="${esc(d.name)}" placeholder="e.g. Code reviewer"></div>
        <div class="fgrid">
          <div class="field"><label for="f-agent">Agent</label><div class="selwrap"><select id="f-agent">${opt('claude', 'Claude Code')}${opt('opencode', 'opencode')}${opt('agy', 'Antigravity (agy)')}${opt('codex', 'Codex — not installed', true)}</select></div></div>
          <div class="field"><label for="f-model">Model</label><div class="selwrap"><select id="f-model">${a.models.map((m) => `<option${m === d.model ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select></div></div>
        </div>
        <div class="field"><span class="flabel">Effort</span>${d.agent === 'agy' ? '<span class="fhint">Antigravity’s model id carries its effort — pick a -low or -high model above.</span>' : `<div class="seg" role="group" aria-label="Effort">${['default', 'low', 'medium', 'high', 'max'].map((e) => `<button type="button" data-act="f-effort" data-id="${e}" aria-pressed="${d.effort === e}">${e}</button>`).join('')}</div>`}</div>
        <div class="field"><label for="f-good">Good at</label><input id="f-good" type="text" value="${esc(d.goodAt)}" placeholder="One line — Yuri reads this to decide when to pick it"><span class="fhint">Yuri reads this line to pick a specialist when you don’t name one.</span></div>
        <div class="field"><label for="f-instr">Instructions</label><textarea id="f-instr" rows="4" placeholder="How it should work, in your words">${esc(d.instructions)}</textarea></div>
        <div class="field"><span class="flabel">Permission</span><div class="seg" role="radiogroup" aria-label="Permission">${Object.entries(PERM).map(([k, p]) => `<button type="button" role="radio" aria-checked="${d.perm === k}" aria-pressed="${d.perm === k}" data-act="f-perm" data-id="${k}">${p.label}</button>`).join('')}</div>
          <span class="fhint">${esc(PERM[d.perm].hint)}</span>
          ${d.perm === 'edits' ? `<span class="fwarn">${ALERT} Content it reads (a PR, a page) could steer what it changes — keep its folders narrow.</span>` : ''}
          ${d.perm === 'readonly' && d.agent === 'agy' ? `<span class="fwarn">${ALERT} Antigravity can’t enforce read-only, so Yuri won’t give this specialist read-only work.</span>` : ''}</div>
        <div class="field"><span class="flabel">Folders</span>
          ${d.folders.length ? `<div class="rows">${d.folders.map((f, i) => `<div class="row tight"><span class="row-main mono tm-path">${esc(f)}</span><button type="button" class="iconbtn" data-act="f-rmfolder" data-id="${i}" aria-label="Remove ${esc(f)}">${XSVG}</button></div>`).join('')}</div>` : '<span class="fhint">No folders — it can’t read or change your files.</span>'}
          <div><button type="button" class="btn" data-act="f-addfolder">${PLUS} Add folder…</button></div></div>
        <div class="field"><span class="flabel">Connectors</span><div class="chips">${CONNECTORS.map((c) => `<button type="button" class="chip" data-on="${d.connectors.includes(c)}" aria-pressed="${d.connectors.includes(c)}" data-act="f-conn" data-id="${esc(c)}">${esc(c)}</button>`).join('')}</div><span class="fhint">From Integrations. Writes still ask on screen unless the permission allows them.</span></div>
        <div class="field"><span class="flabel">Skills &amp; MCP servers</span><div class="chips">${SKILLS.map((c) => `<button type="button" class="chip" data-on="${d.skills.includes(c)}" aria-pressed="${d.skills.includes(c)}" data-act="f-skill" data-id="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>
        <div id="f-err"></div>
        <div class="frow"><button type="submit" class="btn primary">${d.id ? 'Save changes' : `${PLUS} Create specialist`}</button><button type="button" class="btn" data-act="close-form">Cancel</button>
          ${d.id ? `<button type="button" class="btn danger" data-act="f-delete" style="margin-left:auto">Delete</button>` : ''}</div>
      </form></div></div></div>`
  }
  const XSVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>'
  const ALERT = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/></svg>'
  function readFormText() {
    if (!draft) return
    draft.name = $('#f-name')?.value ?? draft.name
    draft.goodAt = $('#f-good')?.value ?? draft.goodAt
    draft.instructions = $('#f-instr')?.value ?? draft.instructions
  }
  function saveForm() {
    readFormText()
    if (!draft.name.trim() || !draft.goodAt.trim()) { $('#f-err').innerHTML = '<div class="ferror">Give it a name and a “Good at” line — Yuri needs that line to pick it.</div>'; return }
    draft.ini = draft.name.trim().split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase()
    if (draft.id) specialists = specialists.map((s) => s.id === draft.id ? draft : s)
    else { draft.id = `s${Date.now()}`; specialists.push(draft) }
    closeForm(); render()
  }

  /* ---------------- events ---------------- */
  function go(view) {
    state.view = view
    render()
  }
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]')
    if (!t) return
    const id = t.dataset.id, a = t.dataset.act
    switch (a) {
      case 'route': go(state.view === id ? 'home' : id); break
      case 'home': go('home'); break
      case 'tab': state.tab = id; render(); break
      case 'toggle-log': state.open.has(id) ? state.open.delete(id) : state.open.add(id); render(); break
      case 'allow': act.allow(id); break
      case 'reject': act.reject(id); break
      case 'answer': act.answer(id, $('#sp-answer')?.value.trim()); break
      case 'stop': act.stop(id); break
      case 'select': state.sel = state.sel === id ? null : id; render(); break
      case 'open-run': case 'open-item': state.view = 'team'; state.tab = 'live'; state.sel = id; render(); break
      case 'close-side': state.sel = null; render(); break
      case 'filter': state.filter = id; render(); break
      case 'hint': state.hint[id] = !state.hint[id]; render(); break
      case 'refresh': { const ag = AGENTS[id], prev = ag.status; ag.status = 'checking'; render(); setTimeout(() => { ag.status = prev; render() }, 1300); break }
      case 'new-spec': openForm(null); break
      case 'edit-spec': openForm(id); break
      case 'close-form': closeForm(); break
      case 'scrim': if (e.target === t) closeForm(); break
      case 'f-effort': readFormText(); draft.effort = id; drawForm(); break
      case 'f-perm': readFormText(); draft.perm = id; drawForm(); break
      case 'f-conn': readFormText(); draft.connectors = draft.connectors.includes(id) ? draft.connectors.filter((x) => x !== id) : [...draft.connectors, id]; drawForm(); break
      case 'f-skill': readFormText(); draft.skills = draft.skills.includes(id) ? draft.skills.filter((x) => x !== id) : [...draft.skills, id]; drawForm(); break
      case 'f-addfolder': { readFormText(); const f = FOLDERS.find((x) => !draft.folders.includes(x)); if (f) draft.folders.push(f); drawForm(); break }
      case 'f-rmfolder': readFormText(); draft.folders.splice(+id, 1); drawForm(); break
      case 'f-delete': specialists = specialists.filter((s) => s.id !== draft.id); closeForm(); render(); break
      case 'p-live': state.live = id; render(); break
      case 'p-orb': state.orbV = id; render(); break
      case 'p-own': state.own = !state.own; render(); break
      case 'p-sim': simulate(); break
      case 'p-reset': reset(); break
    }
  })
  // SVG nodes: delegate separately (an SVG <g> carries data-id, not data-act).
  document.addEventListener('click', (e) => {
    const g = e.target.closest?.('.tm-node')
    if (g) { state.sel = state.sel === g.dataset.id ? null : g.dataset.id; render() }
  })
  document.addEventListener('change', (e) => {
    if (!draft) return
    if (e.target.id === 'f-agent') { readFormText(); draft.agent = e.target.value; draft.model = AGENTS[draft.agent].models[draft.agent === 'claude' ? 1 : 0]; drawForm() }
    if (e.target.id === 'f-model') draft.model = e.target.value
  })
  document.addEventListener('submit', (e) => { if (e.target.id === 'specform') { e.preventDefault(); saveForm() } })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (draft) closeForm(); else if (state.sel) { state.sel = null; render() } }
    if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'sp-answer') { e.preventDefault(); act.answer(state.sel, e.target.value.trim()) }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('tm-node')) { e.preventDefault(); e.target.dispatchEvent(new MouseEvent('click', { bubbles: true })) }
  })

  /* ---------------- around the orb ---------------- */
  const sats = new Map()
  const halo = { arcs: new Map() }
  let tip = null
  function orbAround(pos, w, h, engaged, t) {
    const items = orbitItems()
    const svg = $('#orbsvg')
    const pnow = performance.now()
    const A = state.orbV === 'A'
    // Satellites
    const seen = new Set()
    const n = items.length
    const R = pos.r + Math.max(22, pos.r * 0.2)
    items.forEach((it, i) => {
      if (!A) return
      seen.add(it.id)
      let s = sats.get(it.id)
      if (!s) {
        const el = document.createElement('button')
        el.type = 'button'; el.className = 'tm-sat'; el.dataset.act = 'open-item'; el.dataset.id = it.id
        el.addEventListener('mouseenter', () => { tip = it.id }); el.addEventListener('mouseleave', () => { if (tip === it.id) tip = null })
        $('#sats').appendChild(el)
        const line = mk('line', { class: 'tm-steth' }, $('#orb-teth'))
        s = { el, line, base: i / Math.max(1, n) * Math.PI * 2 }
        sats.set(it.id, s)
      }
      const targetBase = i / Math.max(1, n) * Math.PI * 2 - Math.PI / 2
      let d = targetBase - s.base; d = Math.atan2(Math.sin(d), Math.cos(d)); s.base += d * 0.06
      const ang = s.base + (reduced ? 0 : t * 0.0016)
      const x = pos.x + Math.cos(ang) * R, y = pos.y + Math.sin(ang) * R
      s.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`
      s.el.textContent = it.ini
      s.el.dataset.tone = it.tone
      s.el.setAttribute('aria-label', `${it.name} · ${it.stage}`)
      const ping = it.run && pnow - (pingAt[it.id] || 0) < 700
      s.el.dataset.ping = String(!!ping)
      const ex = pos.x + Math.cos(ang) * pos.r * 0.98, ey = pos.y + Math.sin(ang) * pos.r * 0.98
      const sx = x - Math.cos(ang) * 13, sy = y - Math.sin(ang) * 13
      s.line.setAttribute('x1', ex.toFixed(1)); s.line.setAttribute('y1', ey.toFixed(1)); s.line.setAttribute('x2', sx.toFixed(1)); s.line.setAttribute('y2', sy.toFixed(1))
      s.line.dataset.tone = it.tone; s.line.dataset.ping = String(!!ping)
      if (tip === it.id) {
        const tp = $('#sattip'); tp.hidden = false
        tp.textContent = `${it.name} · ${it.stage.toLowerCase()}`
        const right = x > w - 200
        tp.style.transform = `translate(${right ? x - 16 : x + 18}px, ${y - 11}px) translateX(${right ? '-100%' : '0'})`
      }
    })
    for (const [id, s] of sats) if (!seen.has(id)) { s.el.remove(); s.line.remove(); sats.delete(id); if (tip === id) tip = null }
    if (!tip || !A) $('#sattip').hidden = true

    // Halo arcs
    const seenA = new Set()
    if (!A && n) {
      const gap = n > 1 ? 0.22 : 0
      const span = Math.min(1.25, (Math.PI * 2) / n - gap)
      const rr = pos.r * 1.1 + 6
      items.forEach((it, i) => {
        seenA.add(it.id)
        let p = halo.arcs.get(it.id)
        if (!p) { p = mk('path', { class: 'tm-arc' }, $('#orb-halo')); halo.arcs.set(it.id, p) }
        const mid = -Math.PI / 2 + i * (Math.PI * 2 / n) + (reduced ? 0 : t * 0.0009)
        const a0 = mid - span / 2, a1 = mid + span / 2
        const x0 = pos.x + Math.cos(a0) * rr, y0 = pos.y + Math.sin(a0) * rr, x1 = pos.x + Math.cos(a1) * rr, y1 = pos.y + Math.sin(a1) * rr
        p.setAttribute('d', `M${x0.toFixed(1)} ${y0.toFixed(1)} A${rr.toFixed(1)} ${rr.toFixed(1)} 0 ${span > Math.PI ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`)
        p.dataset.tone = it.tone
        p.dataset.ping = String(!!(it.run && pnow - (pingAt[it.id] || 0) < 700))
        p.style.strokeWidth = `${Math.max(2, pos.r * 0.035)}px`
      })
    }
    for (const [id, p] of halo.arcs) if (!seenA.has(id)) { p.remove(); halo.arcs.delete(id) }
    // Corner chips beside the orb
    const cc = $('#cornerchips')
    cc.dataset.shown = String(!A && engaged && n > 0)
    cc.style.right = `${Math.round(w - (pos.x - pos.r - 20))}px`
    cc.style.top = `${Math.round(Math.max(92, pos.y - cc.offsetHeight / 2))}px`
    void svg
  }

  /* ---------------- layout (homeLayout from lib/home/layout.ts) ---------------- */
  function layout() {
    const stage = $('#stage'), w = stage.clientWidth, h = stage.clientHeight
    const compact = w < 1180
    const inset = 26 + (compact ? 272 : 304) + 24
    const free = Math.max(0, w - 468 - inset)
    const dockH = $('#dock').offsetHeight
    const room = h - 72 - dockH - 18 - 12
    $('#glance-left').dataset.compact = String(compact)
    $('#naming').style.setProperty('--home-span', `${Math.min(520, free + 40)}px`)
    const right = $('#glance-right')
    if (compact || room < 140) right.style.display = 'none'
    else { right.style.display = ''; right.style.maxHeight = `${room}px` }
  }

  /* ---------------- render + loops ---------------- */
  function render() {
    renderRail(); renderNeeds(); renderMotion(); renderDoing(); renderDock(); renderHaloChips(); renderView()
    document.querySelectorAll('[data-act="p-live"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === state.live)))
    document.querySelectorAll('[data-act="p-orb"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === state.orbV)))
    $('[data-act="p-own"]').dataset.on = String(state.own)
    $('[data-act="p-own"]').setAttribute('aria-pressed', String(state.own))
  }

  function reset() {
    sats.forEach((s) => { s.el.remove(); s.line.remove() }); sats.clear()
    halo.arcs.forEach((p) => p.remove()); halo.arcs.clear()
    cons.nodes.forEach((n) => { n.g.remove(); n.teth.remove(); n.flow.remove() }); cons.nodes.clear()
    $('#lanes-rows').innerHTML = ''
    Object.assign(state, { view: 'home', tab: 'live', sel: null, filter: 'all', flash: null })
    state.open = new Set(); state.hint = {}
    dockTurns.splice(4)
    AGENTS.agy.status = 'ready'
    simIdx = 0
    seed(); render()
  }

  function start() {
    seed()
    layout()
    render()
    renderClock()
    new ResizeObserver(layout).observe($('#stage'))
    setInterval(engineTick, 400)
    setInterval(() => { renderClock(); render() }, 1000)
    const stageStyle = $('#stage').style
    if (!window.YuriOrb) {
      $('#orbfail').hidden = false
      return
    }
    window.YuriOrb.mountOrb($('#orb'), {
      inputs: () => ({ engaged: state.view !== 'home', busy: busyCount() }),
      onFrame: (pos, w, h, engaged, t) => {
        // publishPresence(): live position always, home position only while home.
        stageStyle.setProperty('--orb-live-x', `${Math.round(pos.x)}px`)
        stageStyle.setProperty('--orb-live-y', `${Math.round(pos.y)}px`)
        stageStyle.setProperty('--orb-live-r', `${Math.round(pos.r)}px`)
        if (!engaged) {
          const hm = window.YuriOrb.target(w, h, false, true)
          stageStyle.setProperty('--orb-x', `${Math.round(hm.x)}px`)
          stageStyle.setProperty('--orb-y', `${Math.round(hm.y)}px`)
          stageStyle.setProperty('--orb-r', `${Math.round(hm.r)}px`)
          stageStyle.setProperty('--orb-bottom', `${Math.round(hm.y + hm.r)}px`)
        }
        orbAround(pos, w, h, engaged, t)
        consFrame()
      },
    })
  }
  start()
})()
