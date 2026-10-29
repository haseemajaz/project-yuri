import { create } from 'zustand'
import type {
  AutomationTargets,
  MacPermissionKind,
  MacPermissionNeed,
  MacPermissionStatuses,
} from '../lib/mac-permissions'

interface MacPermissionsState {
  statuses: MacPermissionStatuses | null
  automation: AutomationTargets | null
  needs: MacPermissionNeed[]
  setRead: (r: { statuses: MacPermissionStatuses; automation: AutomationTargets }) => void
  open: (need: MacPermissionNeed) => void
  close: (kind: MacPermissionKind) => void
}

export const useMacPermissionsStore = create<MacPermissionsState>((set) => ({
  statuses: null,
  automation: null,
  needs: [],

  setRead: (r) => set({ statuses: r.statuses, automation: r.automation }),

  open: (need) =>
    set((state) => {
      const filtered = state.needs.filter((n) => n.kind !== need.kind)
      return { needs: [...filtered, need] }
    }),

  close: (kind) =>
    set((state) => ({
      needs: state.needs.filter((n) => n.kind !== kind),
    })),
}))
