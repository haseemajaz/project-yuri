import { describe, expect, it } from 'vitest'
import { loadArea, saveArea, SETTINGS_AREAS, type SettingsArea } from './settings-areas'

describe('settings-areas lib', () => {
  it('SETTINGS_AREAS has 4 areas and no section titled "MCP servers"', () => {
    expect(SETTINGS_AREAS).toHaveLength(4)
    expect(SETTINGS_AREAS.map((a) => a.id)).toEqual(['voice', 'brain', 'permissions', 'appearance'])
    expect(SETTINGS_AREAS.map((a) => a.title)).toEqual([
      'Voice & listening',
      'Brain & memory',
      'Permissions',
      'Appearance & advanced',
    ])

    const allSectionTitles = SETTINGS_AREAS.flatMap((a) => a.sections.map((s) => s.title))
    expect(allSectionTitles).not.toContain('MCP servers')
    expect(allSectionTitles).toContain('Her voice')
    expect(allSectionTitles).toContain('Her brain')
    expect(allSectionTitles).toContain('Needed')
    expect(allSectionTitles).toContain('Appearance')
  })

  describe('loadArea', () => {
    it('returns "voice" when storage getItem throws', () => {
      const brokenStorage = {
        getItem: () => {
          throw new Error('Access denied')
        },
      }
      expect(loadArea(brokenStorage)).toBe('voice')
    })

    it('returns "voice" for unknown or bogus area key', () => {
      const storage = {
        getItem: () => 'bogus',
      }
      expect(loadArea(storage)).toBe('voice')
    })

    it('returns the valid stored area', () => {
      const storage = {
        getItem: (key: string) => (key === 'yuri_settings_area' ? 'permissions' : null),
      }
      expect(loadArea(storage)).toBe('permissions')
    })

    it('returns "voice" when stored value is null', () => {
      const storage = {
        getItem: () => null,
      }
      expect(loadArea(storage)).toBe('voice')
    })
  })

  describe('saveArea', () => {
    it('does not throw when storage setItem throws', () => {
      const brokenStorage = {
        setItem: () => {
          throw new Error('Quota exceeded')
        },
      }
      expect(() => saveArea('brain', brokenStorage)).not.toThrow()
    })

    it('saves the area to storage', () => {
      let savedKey = ''
      let savedVal = ''
      const storage = {
        setItem: (k: string, v: string) => {
          savedKey = k
          savedVal = v
        },
      }
      saveArea('appearance', storage)
      expect(savedKey).toBe('yuri_settings_area')
      expect(savedVal).toBe('appearance')
    })
  })
})
