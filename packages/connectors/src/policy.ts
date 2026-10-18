import type { ConnectorManifest, ToolMode } from './types.js'

/** Glob match where `*` is the only wildcard (matches any run of characters). */
export function globMatch(pattern: string, name: string): boolean {
  const re = pattern
    .split('*')
    .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${re}$`).test(name)
}

export interface ClassifyInput {
  tool: string
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
  manifestPolicy?: ConnectorManifest['toolPolicy']
  override?: ToolMode
}

/**
 * override -> manifest ask -> manifest free -> readOnlyHint === true -> free;
 * everything else (including unknown tools) is `ask`, so nothing unknown runs silently.
 */
export function classifyTool(i: ClassifyInput): ToolMode {
  if (i.override) return i.override
  if (i.manifestPolicy?.ask?.some((g) => globMatch(g, i.tool))) return 'ask'
  if (i.manifestPolicy?.free?.some((g) => globMatch(g, i.tool))) return 'free'
  if (i.annotations?.readOnlyHint === true) return 'free'
  return 'ask'
}
