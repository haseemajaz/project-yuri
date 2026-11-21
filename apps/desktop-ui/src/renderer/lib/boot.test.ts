import { describe, expect, it } from 'vitest'
import { BOOT_STALL_MS, BOOT_STEPS, bootView, showsBootScreen } from './boot'

const base = { dashboardMounted: false, link: 'connecting' as const, daemonReported: false, elapsedMs: 0 }

describe('bootView', () => {
  it('walks the steps as the dashboard loads and the daemon answers', () => {
    expect(bootView(base)).toMatchObject({ step: 0, done: false, detail: 'Waking up…' })
    expect(bootView({ ...base, dashboardMounted: true })).toMatchObject({ step: 1, done: false })
    expect(bootView({ ...base, dashboardMounted: true, link: 'up' })).toMatchObject({ step: 2, done: false })
    expect(bootView({ ...base, dashboardMounted: true, link: 'up', daemonReported: true }))
      .toMatchObject({ step: BOOT_STEPS.length, done: true, stalled: false })
  })

  it('is not done before the dashboard mounts, whatever the link says', () => {
    expect(bootView({ ...base, link: 'up', daemonReported: true }).done).toBe(false)
  })

  it('waits for the join snapshot, not just an open socket', () => {
    expect(bootView({ ...base, dashboardMounted: true, link: 'up' }).done).toBe(false)
  })

  it('says so when the daemon is unreachable', () => {
    const v = bootView({ ...base, dashboardMounted: true, link: 'down' })
    expect(v).toMatchObject({ done: false, stalled: true })
    expect(v.detail).toMatch(/isn't answering/)
  })

  // A down daemon makes the link cycle down → connecting on every retry.
  it('stays stalled while the link retries, until the boot finishes', () => {
    const retrying = { ...base, dashboardMounted: true, link: 'connecting' as const, stalledBefore: true }
    expect(bootView(retrying)).toMatchObject({ stalled: true, done: false })
    expect(bootView(retrying).detail).toMatch(/isn't answering/)
    expect(bootView({ ...retrying, link: 'up', daemonReported: true })).toMatchObject({ done: true, stalled: false })
  })

  it('says so when it takes too long', () => {
    expect(bootView({ ...base, elapsedMs: BOOT_STALL_MS - 1 }).stalled).toBe(false)
    expect(bootView({ ...base, elapsedMs: BOOT_STALL_MS }).stalled).toBe(true)
  })

  it('a late-but-finished boot is done, not stalled', () => {
    expect(bootView({ dashboardMounted: true, link: 'up', daemonReported: true, elapsedMs: BOOT_STALL_MS * 2 }))
      .toMatchObject({ done: true, stalled: false })
  })
})

describe('showsBootScreen', () => {
  it('only for the dashboard', () => {
    expect(showsBootScreen('')).toBe(true)
    expect(showsBootScreen('#/')).toBe(true)
    expect(showsBootScreen('#/notch')).toBe(false)
    expect(showsBootScreen('#/mini')).toBe(false)
  })
})
