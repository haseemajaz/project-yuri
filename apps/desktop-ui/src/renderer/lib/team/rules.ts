export type RuleKind = 'shell' | 'edit' | 'read' | 'connector' | 'other' | 'guidance'

export const KIND_LABELS: Record<RuleKind, string> = {
  shell: 'Command',
  edit: 'Edit folder',
  read: 'Read folder',
  connector: 'Connector tool',
  other: 'Other tool',
  guidance: 'Guidance',
}

export const KIND_INPUT_LABELS: Record<RuleKind, string> = {
  shell: 'Command',
  edit: 'Edit folder',
  read: 'Read folder',
  connector: 'Connector or MCP tool',
  other: 'Other tool',
  guidance: 'Guidance',
}

export const KIND_PLACEHOLDERS: Record<RuleKind, string> = {
  shell: 'pnpm test:e2e',
  edit: '/Users/you/project/docs',
  read: '/Users/you/project/docs',
  connector: 'mcp__github__get_issue or mcp__github__*',
  other: 'TodoWrite',
  guidance: 'Never touch the payments code',
}

export function kindLabel(kind: string): string {
  if (kind in KIND_LABELS) {
    return KIND_LABELS[kind as RuleKind]
  }
  return kind
}

export function scopeLabel(
  specialistId: string | null | undefined,
  specialists: Array<{ id: string; name: string }>,
): string {
  if (!specialistId) {
    return 'All specialists'
  }
  const match = specialists.find((s) => s.id === specialistId)
  return match ? match.name : 'a removed specialist'
}
