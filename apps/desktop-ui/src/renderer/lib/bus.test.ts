import { afterEach, describe, expect, it, vi } from 'vitest'
import { bus, post, subscribe } from './bus'

/** A separate channel instance stands in for "the other window": a
 *  BroadcastChannel never delivers a message to the instance that sent it, and
 *  bus() hands both callers the same singleton within one process. */
function otherWindow(name: string) {
  const ch = new BroadcastChannel(name)
  return { send: (data: unknown) => ch.postMessage(data), close: () => ch.close() }
}

const settle = () => new Promise((r) => setTimeout(r, 20))

describe('bus', () => {
  const open: Array<{ close: () => void }> = []
  afterEach(() => { open.splice(0).forEach((o) => o.close()) })

  it('hands back the same channel for a name', () => {
    expect(bus('yuri-mute')).toBe(bus('yuri-mute'))
  })

  it('keeps channels for different names apart', () => {
    expect(bus('yuri-mute')).not.toBe(bus('yuri-session'))
  })

  it('delivers what another window posts', async () => {
    const seen: unknown[] = []
    const off = subscribe('yuri-mute', (d) => seen.push(d))
    const other = otherWindow('yuri-mute')
    open.push(other)

    other.send({ muted: true })
    await settle()
    off()

    expect(seen).toEqual([{ muted: true }])
  })

  it('stops delivering after unsubscribe', async () => {
    const seen: unknown[] = []
    const off = subscribe('yuri-mute', (d) => seen.push(d))
    off()
    const other = otherWindow('yuri-mute')
    open.push(other)

    other.send({ muted: true })
    await settle()

    expect(seen).toEqual([])
  })

  it('still works after a subscribe/unsubscribe cycle', async () => {
    // The regression this module exists for. The old shape created a channel
    // during render and CLOSED it in a `[]`-deps cleanup, so React StrictMode's
    // mount → unmount → mount left it closed and never rebuilt: every
    // cross-window feature silently died on mount, in dev only.
    subscribe('yuri-session', () => {})()   // a full StrictMode cycle
    const seen: unknown[] = []
    const off = subscribe('yuri-session', (d) => seen.push(d))
    const other = otherWindow('yuri-session')
    open.push(other)

    other.send({ type: 'hello' })
    await settle()
    off()

    expect(seen).toEqual([{ type: 'hello' }])
  })

  it('reaches every listener in this window', async () => {
    const a = vi.fn()
    const b = vi.fn()
    const offA = subscribe('yuri-wakeword', a)
    const offB = subscribe('yuri-wakeword', b)
    const other = otherWindow('yuri-wakeword')
    open.push(other)

    other.send({ type: 'config', enabled: true })
    await settle()
    offA(); offB()

    expect(a).toHaveBeenCalledOnce()
    expect(b).toHaveBeenCalledOnce()
  })

  it('never echoes a post back to its own window', async () => {
    // Why subscribeMicMuted can set the store directly without looping: if the
    // sender heard itself, mute would ping-pong between the two windows.
    const seen: unknown[] = []
    const off = subscribe('yuri-mute', (d) => seen.push(d))
    post('yuri-mute', { muted: true })
    await settle()
    off()

    expect(seen).toEqual([])
  })
})
