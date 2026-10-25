import { describe, expect, it, beforeEach } from 'vitest'
import { useShowcaseStore } from './showcase'

describe('showcase store', () => {
  beforeEach(() => {
    useShowcaseStore.getState().closeShowcase()
  })

  it('starts closed with default modal mode', () => {
    const state = useShowcaseStore.getState()
    expect(state.isOpen).toBe(false)
    expect(state.displayMode).toBe('modal')
  })

  it('opens with classified type and title', () => {
    useShowcaseStore.getState().openShowcase('Financial PDF', '/docs/q3.pdf')
    const state = useShowcaseStore.getState()
    expect(state.isOpen).toBe(true)
    expect(state.title).toBe('Financial PDF')
    expect(state.type).toBe('pdf')
    expect(state.displayMode).toBe('modal')
  })

  it('switches between modal, docked, and minimized modes', () => {
    useShowcaseStore.getState().openShowcase('Sales Chart', '~/sales.png')
    expect(useShowcaseStore.getState().displayMode).toBe('modal')

    useShowcaseStore.getState().dock()
    expect(useShowcaseStore.getState().displayMode).toBe('docked')

    useShowcaseStore.getState().minimize()
    expect(useShowcaseStore.getState().displayMode).toBe('minimized')

    useShowcaseStore.getState().undock()
    expect(useShowcaseStore.getState().displayMode).toBe('modal')
  })

  it('closes cleanly', () => {
    useShowcaseStore.getState().openShowcase('Doc', '# Heading')
    useShowcaseStore.getState().closeShowcase()
    expect(useShowcaseStore.getState().isOpen).toBe(false)
  })
})
