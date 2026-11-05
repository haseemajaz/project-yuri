import { beforeEach, describe, expect, it } from 'vitest'
import { useRunDrawerStore } from './runDrawer'

describe('run drawer store', () => {
  beforeEach(() => useRunDrawerStore.getState().close())

  it('opens, swaps to another run, and closes', () => {
    useRunDrawerStore.getState().open('first')
    expect(useRunDrawerStore.getState().taskId).toBe('first')
    useRunDrawerStore.getState().open('second')
    expect(useRunDrawerStore.getState().taskId).toBe('second')
    useRunDrawerStore.getState().close()
    expect(useRunDrawerStore.getState().taskId).toBeNull()
  })
})
