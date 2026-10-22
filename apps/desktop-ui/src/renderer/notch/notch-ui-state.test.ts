import { describe, expect, it } from 'vitest'
import { causeAfter, bannerReducer, defaultSelection, EMPTY_BANNER, enterAnswers, focusEffect, INITIAL_NOTCH_UI, notchUiReducer, type NotchUiEvent, type NotchUiState } from './notch-ui-state'

const run = (s: NotchUiState, ...events: NotchUiEvent[]) => events.reduce(notchUiReducer, s)
const open: NotchUiState = { ...INITIAL_NOTCH_UI, view: 'open', pointerInside: true }

describe('notchUiReducer', () => {
  it('does not open on hover: only a click or a command opens it', () => {
    const hovered = run(INITIAL_NOTCH_UI, { type: 'pointer', inside: true })
    expect(hovered).toMatchObject({ view: 'folded', pending: null })
    expect(run(hovered, { type: 'timer' }).view).toBe('folded')
    expect(run(hovered, { type: 'command', command: 'open' }).view).toBe('open')
  })

  it('stays open when the pointer comes back before the fold delay', () => {
    const s = run(open, { type: 'pointer', inside: false })
    expect(s.pending).toBe('fold')
    const back = run(s, { type: 'pointer', inside: true })
    expect(back.pending).toBe(null)
    expect(run(back, { type: 'timer' }).view).toBe('open')
  })

  it('folds after the pointer has been away for the delay', () => {
    expect(run(open, { type: 'pointer', inside: false }, { type: 'timer' })).toMatchObject({ view: 'folded', pending: null })
  })

  it('toggles at once on a command', () => {
    expect(run(INITIAL_NOTCH_UI, { type: 'command', command: 'toggle' })).toMatchObject({ view: 'open', pending: null })
    expect(run(open, { type: 'command', command: 'toggle' })).toMatchObject({ view: 'folded', pending: null })
    expect(run(open, { type: 'command', command: 'open' }).view).toBe('open')
  })

  it('folds on Escape', () => {
    expect(run(open, { type: 'escape' }).view).toBe('folded')
  })

  it('switches tabs and goes back to sessions when it folds', () => {
    const s = run(open, { type: 'tab', tab: 'settings' })
    expect(s.tab).toBe('settings')
    expect(run(s, { type: 'escape' }).tab).toBe('sessions')
  })
})

describe('enterAnswers (review #1)', () => {
  it('answers from the list itself, never from a focused control', () => {
    expect(enterAnswers(null)).toBe(true)
    expect(enterAnswers({ tag: 'BODY' })).toBe(true)
    expect(enterAnswers({ tag: 'DIV', role: 'option' })).toBe(true)
    expect(enterAnswers({ tag: 'BUTTON' })).toBe(false)
    expect(enterAnswers({ tag: 'INPUT' })).toBe(false)
    expect(enterAnswers({ tag: 'A' })).toBe(false)
    expect(enterAnswers({ tag: 'DIV', role: 'button' })).toBe(false)
  })
})

describe('defaultSelection (review #1)', () => {
  const s = (id: string, asks = false) => ({ id, pending: asks ? [{ id: 'r' }] : [] })
  it('selects the first session that asks, else the first, else nothing', () => {
    expect(defaultSelection([s('a'), s('b', true)])).toBe('b')
    expect(defaultSelection([s('a'), s('b')])).toBe('a')
    expect(defaultSelection([])).toBe(null)
  })
})

describe('focusEffect (review #4)', () => {
  it('focuses only when a command opens it, and gives focus back whenever it folds', () => {
    expect(focusEffect('folded', 'open', 'command')).toBe('focus')
    expect(focusEffect('folded', 'open', 'pointer')).toBe(null)
    expect(focusEffect('open', 'folded', 'command')).toBe('blur')
    expect(focusEffect('open', 'folded', 'pointer')).toBe('blur')
    expect(focusEffect('open', 'open', 'command')).toBe(null)
  })
})

describe('bannerReducer (review #6)', () => {
  const item = { key: 'r1', sessionId: 's', kind: 'asks' as const, title: 't', line: 'l' }
  it('forgets the pointer when the banner goes or changes, so later banners still time out', () => {
    const hovered = bannerReducer(bannerReducer(EMPTY_BANNER, { type: 'show', item }), { type: 'hover', inside: true })
    expect(hovered.hover).toBe(true)
    expect(bannerReducer(hovered, { type: 'clear' })).toEqual({ item: null, hover: false })
    expect(bannerReducer(hovered, { type: 'show', item: { ...item, key: 'r2' } }).hover).toBe(false)
  })
})

describe('notch.css class names', () => {
  // The notch shares one stylesheet bundle with the dashboard; a class it borrows by
  // accident (".pill", ".mochi") pulls in borders, padding and sizes it never asked for.
  it('uses no class that another stylesheet already defines, except the shared form controls', async () => {
    const { readFileSync, readdirSync } = await import('node:fs')
    const { join } = await import('node:path')
    const dir = join(__dirname, '..', 'styles')
    const classes = (css: string) => new Set([...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]))
    const notch = classes(readFileSync(join(dir, 'notch.css'), 'utf8'))
    const others = new Set<string>()
    for (const f of readdirSync(dir)) {
      if (f.endsWith('.css') && f !== 'notch.css') for (const c of classes(readFileSync(join(dir, f), 'utf8'))) others.add(c)
    }
    const shared = new Set(['finput', 'seg'])
    expect([...notch].filter((c) => others.has(c) && !shared.has(c))).toEqual([])
  })
})

describe('foldedSize', () => {
  it('hangs a notch-sized shape from the top edge on every screen', async () => {
    const { foldedSize, VIRTUAL_NOTCH_WIDTH } = await import('./NotchViews')
    expect(foldedSize({ hasNotch: true, notchWidth: 200, notchHeight: 38 })).toEqual({ width: 340, height: 38, top: 0 })
    expect(foldedSize({ hasNotch: false, notchWidth: 0, notchHeight: 30 })).toEqual({ width: VIRTUAL_NOTCH_WIDTH, height: 30, top: 0 })
    expect(VIRTUAL_NOTCH_WIDTH).toBe(200)
  })
})

describe('shapeSize (open animation)', () => {
  it('grows the one notch shape into the panel, as tall as its content, never past the cap', async () => {
    const { shapeSize, OPEN_WIDTH, OPEN_MAX_HEIGHT } = await import('./NotchViews')
    const folded = { width: 200, height: 30, top: 0 }
    expect(shapeSize(false, folded, 420)).toEqual({ width: 200, height: 30 })
    expect(shapeSize(true, folded, 420)).toEqual({ width: OPEN_WIDTH, height: 420 })
    expect(shapeSize(true, folded, 5000)).toEqual({ width: OPEN_WIDTH, height: OPEN_MAX_HEIGHT })
    // Not measured yet: start from the folded height rather than jumping to zero.
    expect(shapeSize(true, folded, 0)).toEqual({ width: OPEN_WIDTH, height: 30 })
    expect([OPEN_WIDTH, OPEN_MAX_HEIGHT]).toEqual([880, 640])
  })
})

describe('companion view', () => {
  const companion: NotchUiState = { ...INITIAL_NOTCH_UI, view: 'companion' }
  it('folded -> companion -> folded as the companion appears and goes', () => {
    expect(run(INITIAL_NOTCH_UI, { type: 'companion', show: true }).view).toBe('companion')
    expect(run(companion, { type: 'companion', show: false }).view).toBe('folded')
    expect(run(INITIAL_NOTCH_UI, { type: 'companion', show: false }).view).toBe('folded')
  })
  it('a tap opens the panel from the bubble', () => {
    expect(run(companion, { type: 'command', command: 'open' })).toMatchObject({ view: 'open', pending: null })
    expect(run(companion, { type: 'command', command: 'toggle' }).view).toBe('open')
  })
  it('never replaces the open panel, and hover does not fold or arm a timer', () => {
    expect(run(open, { type: 'companion', show: true }).view).toBe('open')
    expect(run(open, { type: 'companion', show: false }).view).toBe('open')
    expect(run(companion, { type: 'pointer', inside: false })).toMatchObject({ view: 'companion', pending: null })
    expect(run(companion, { type: 'timer' }).view).toBe('companion')
  })
  it('Escape and a fold command fold it', () => {
    expect(run(companion, { type: 'escape' }).view).toBe('folded')
    expect(run(companion, { type: 'command', command: 'fold' }).view).toBe('folded')
  })
  it('the bubble never takes or gives keyboard focus', () => {
    expect(focusEffect('folded', 'companion', 'command')).toBeNull()
    expect(focusEffect('folded', 'companion', 'other')).toBeNull()
    expect(focusEffect('companion', 'folded', 'other')).toBeNull()
    expect(focusEffect('companion', 'open', 'command')).toBe('focus')
    expect(focusEffect('open', 'folded', 'other')).toBe('blur')
  })
})

describe('causeAfter (a companion sync never clobbers why the view last changed)', () => {
  it('keeps a pending command cause through a companion event, so a shortcut open still focuses', () => {
    const cause = causeAfter('command', { type: 'companion', show: false }, 'other')
    expect(cause).toBe('command')
    expect(focusEffect('folded', 'open', cause)).toBe('focus')
  })
  it('every other event sets its own cause', () => {
    expect(causeAfter('other', { type: 'command', command: 'open' }, 'command')).toBe('command')
    expect(causeAfter('command', { type: 'pointer', inside: true }, 'pointer')).toBe('pointer')
  })
})
