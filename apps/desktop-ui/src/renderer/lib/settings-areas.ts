export type SettingsArea = 'voice' | 'brain' | 'permissions' | 'appearance'

export interface SettingsSectionItem {
  id: string
  title: string
}

export interface SettingsAreaDef {
  id: SettingsArea
  title: string
  sections: SettingsSectionItem[]
}

export const SETTINGS_AREAS: readonly SettingsAreaDef[] = [
  {
    id: 'voice',
    title: 'Voice & listening',
    sections: [
      { id: 'settings-voice', title: 'Her voice' },
      { id: 'settings-wake-word', title: 'Wake word' },
      { id: 'settings-engagement', title: "How she knows you're talking to her" },
      { id: 'settings-voices', title: 'Known voices' },
      { id: 'settings-mic-pipeline', title: 'Microphone pipeline' },
    ],
  },
  {
    id: 'brain',
    title: 'Brain & memory',
    sections: [
      { id: 'settings-brain', title: 'Her brain' },
      { id: 'settings-project-dirs', title: 'Project directories' },
      { id: 'settings-memory-vault', title: 'Memory vault' },
    ],
  },
  {
    id: 'permissions',
    title: 'Permissions',
    sections: [
      { id: 'settings-perm-needed', title: 'Needed' },
      { id: 'settings-perm-control', title: 'For controlling your Mac' },
      { id: 'settings-perm-optional', title: 'Optional' },
    ],
  },
  {
    id: 'appearance',
    title: 'Appearance & advanced',
    sections: [
      { id: 'settings-appearance', title: 'Appearance' },
      { id: 'settings-notch', title: 'Notch' },
      { id: 'settings-advanced', title: 'Advanced' },
    ],
  },
]

const STORAGE_KEY = 'yuri_settings_area'

const VALID_AREAS: readonly SettingsArea[] = ['voice', 'brain', 'permissions', 'appearance']

function isValidArea(val: unknown): val is SettingsArea {
  return typeof val === 'string' && (VALID_AREAS as readonly string[]).includes(val)
}

function getSafeStorage(storage?: Pick<Storage, 'getItem' | 'setItem'>): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (storage) return storage
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage
  }
  return null
}

export function loadArea(storage?: Pick<Storage, 'getItem'>): SettingsArea {
  try {
    const s = getSafeStorage(storage as Pick<Storage, 'getItem' | 'setItem'>)
    if (!s) return 'voice'
    const raw = s.getItem(STORAGE_KEY)
    if (isValidArea(raw)) {
      return raw
    }
  } catch {
    // Broken or restricted storage falls back safely
  }
  return 'voice'
}

export function saveArea(area: SettingsArea, storage?: Pick<Storage, 'setItem'>): void {
  try {
    const s = getSafeStorage(storage as Pick<Storage, 'getItem' | 'setItem'>)
    if (!s) return
    s.setItem(STORAGE_KEY, area)
  } catch {
    // Broken or restricted storage silently ignored
  }
}
