import { create } from 'zustand'

/** Mirrors the daemon's `vault_settings` message (server.ts vaultSettingsMessage). */
export interface VaultSettings {
  current: { kind: 'app' } | { kind: 'obsidian'; vaultPath: string; subfolder: string }
  roots: { readRoot: string; writeRoot: string; mode: 'app' | 'obsidian' }
  writeAvailable: boolean
  detectedVaults: Array<{ path: string; name: string; open: boolean }>
}

interface VaultState {
  /** null until the daemon has sent them. */
  settings: VaultSettings | null
  set: (s: VaultSettings) => void
}

export const useVaultStore = create<VaultState>((set) => ({
  settings: null,
  set: (settings) => set({ settings }),
}))
