import { describe, expect, it } from 'vitest'
import { applyShortcut, SHORTCUT_TAKEN, type ShortcutApi } from './notch-shortcut'

function fakeApi(taken: string[] = []) {
  const calls: string[] = []
  const api: ShortcutApi = {
    register: (acc) => { calls.push(`register ${acc}`); return !taken.includes(acc) },
    unregister: (acc) => { calls.push(`unregister ${acc}`) },
  }
  return { api, calls }
}
const noop = () => {}

describe('applyShortcut', () => {
  it('moves to a free shortcut', () => {
    const { api, calls } = fakeApi()
    expect(applyShortcut(api, 'Alt+Space', 'Cmd+Shift+Y', noop)).toEqual({ active: 'Cmd+Shift+Y' })
    expect(calls).toEqual(['unregister Alt+Space', 'register Cmd+Shift+Y'])
  })

  it('keeps the old shortcut working when another app owns the new one', () => {
    const { api, calls } = fakeApi(['Cmd+Space'])
    expect(applyShortcut(api, 'Alt+Space', 'Cmd+Space', noop)).toEqual({ active: 'Alt+Space', error: SHORTCUT_TAKEN })
    expect(calls).toEqual(['unregister Alt+Space', 'register Cmd+Space', 'register Alt+Space'])
    expect(SHORTCUT_TAKEN).toBe('That shortcut is already used by another app.')
  })

  it('does nothing when the shortcut is unchanged', () => {
    const { api, calls } = fakeApi()
    expect(applyShortcut(api, 'Alt+Space', 'Alt+Space', noop)).toEqual({ active: 'Alt+Space' })
    expect(calls).toEqual([])
  })

  it('registers the first shortcut when there was none', () => {
    const { api, calls } = fakeApi()
    expect(applyShortcut(api, null, 'Alt+Space', noop)).toEqual({ active: 'Alt+Space' })
    expect(calls).toEqual(['register Alt+Space'])
  })

  it('treats an accelerator Electron rejects as taken', () => {
    const api: ShortcutApi = { register: () => { throw new Error('bad accelerator') }, unregister: () => {} }
    expect(applyShortcut(api, null, 'Nope+', noop)).toEqual({ active: null, error: SHORTCUT_TAKEN })
  })
})
