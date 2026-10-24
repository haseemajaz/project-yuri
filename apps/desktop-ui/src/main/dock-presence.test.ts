import { describe, expect, it } from 'vitest'
import { createDockSync, dockShouldShow, type DashboardState } from './dock-presence'

const open = { exists: true, visible: true, minimized: false }

describe('dockShouldShow', () => {
  it('keeps Yuri in the Dock and ⌘-Tab while the dashboard is on screen', () => {
    expect(dockShouldShow(open)).toBe(true)
  })

  it('leaves the Dock when the dashboard was sent away (hidden: closed or minimized to the notch / tray)', () => {
    expect(dockShouldShow({ ...open, visible: false })).toBe(false)
    expect(dockShouldShow({ ...open, minimized: true })).toBe(false)
  })

  it('leaves the Dock when there is no dashboard — the notch or tray alone is not an app to switch to', () => {
    expect(dockShouldShow({ exists: false, visible: false, minimized: false })).toBe(false)
    // A destroyed window can still answer isVisible(); existence wins.
    expect(dockShouldShow({ ...open, exists: false })).toBe(false)
  })
})

/** A fake Dock whose show() stays pending until the test settles it, like Electron's. */
function fakeDock(visible = false) {
  const settle: Array<() => void> = []
  const dock = {
    visible,
    shows: 0,
    hides: 0,
    isVisible: () => dock.visible,
    show: () => {
      dock.shows++
      return new Promise<void>((res) => settle.push(() => { dock.visible = true; res() }))
    },
    hide: () => { dock.hides++; dock.visible = false },
  }
  return { dock, settleShow: async () => { settle.shift()?.(); await new Promise((r) => setTimeout(r, 0)) } }
}

describe('createDockSync', () => {
  const setup = (visible = false) => {
    const { dock, settleShow } = fakeDock(visible)
    let state: DashboardState = { exists: false, visible: false, minimized: false }
    let paused = false
    const sync = createDockSync({ dock, state: () => state, paused: () => paused })
    return {
      dock, settleShow, sync,
      set: (s: DashboardState) => { state = s },
      pause: (p: boolean) => { paused = p },
    }
  }

  it('issues one show while it is pending, and applies a hide requested meanwhile once it settles', async () => {
    const t = setup()
    t.set(open)
    t.sync()
    t.sync()
    expect(t.dock.shows).toBe(1)
    t.set({ ...open, visible: false })
    t.sync()
    expect(t.dock.hides).toBe(0)
    await t.settleShow()
    expect(t.dock.visible).toBe(false)
    expect(t.dock.hides).toBe(1)
  })

  it('does nothing while paused (the unfreeze cycle), and the sync after it lands', () => {
    const t = setup(true)
    t.pause(true)
    t.set({ ...open, visible: false })
    t.sync()
    expect(t.dock.visible).toBe(true)
    t.pause(false)
    t.sync()
    expect(t.dock.visible).toBe(false)
  })

  it('ready-to-show then closed in quick succession ends hidden', async () => {
    const t = setup()
    t.set(open)
    t.sync() // ready-to-show
    t.set({ exists: false, visible: false, minimized: false })
    t.sync() // closed, while the show is still pending
    await t.settleShow()
    expect(t.dock.visible).toBe(false)
  })

  it('does not retry forever when a show settles without the Dock coming back', async () => {
    const t = setup()
    t.dock.show = () => { t.dock.shows++; return Promise.resolve() }
    t.set(open)
    t.sync()
    await new Promise((r) => setTimeout(r, 0))
    expect(t.dock.shows).toBe(1)
  })

  it('touches nothing when the Dock is already as it should be', () => {
    const t = setup(false)
    t.sync()
    expect(t.dock.hides + t.dock.shows).toBe(0)
  })
})
