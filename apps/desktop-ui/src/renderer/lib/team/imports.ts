import type { SpecialistImportUI, SpecialistPermissionUI } from '../../stores/specialists'

export interface SpecialistPrefillUI {
  name: string
  goodAt: string
  instructions: string
  agent: 'claude' | 'opencode'
  model?: string
  permission: SpecialistPermissionUI
}

export interface SpecialistImportSourceUI {
  kind: SpecialistImportUI['kind']
  path: string
  sha256: string
}

export function offerToPrefill(
  offer: SpecialistImportUI,
  supportsReadonly = true
): SpecialistPrefillUI & { source: SpecialistImportSourceUI } {
  return {
    name: offer.name,
    goodAt: offer.description.slice(0, 160),
    instructions: offer.body,
    agent: offer.kind === 'claude-agent' ? 'claude' : 'opencode',
    ...(offer.model ? { model: offer.model } : {}),
    permission: supportsReadonly ? 'readonly' : 'ask',
    source: { kind: offer.kind, path: offer.path, sha256: offer.sha256 },
  }
}
